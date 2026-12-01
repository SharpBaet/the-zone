// zone-skip v1 (Nov 20 2026, "Not attending" chat): a person marks a meeting "not attending" so the Zone leaves it out of her day.
// The mark lives in the table zone_skips. No calendar is read or written here, and the work calendar is never changed.
// Built for any person in zone_people: nothing is keyed to one person or to one calendar provider.
//   POST (Authorization: Bearer <user session>; the person comes from zone_people by the signed-in email, never from the body.
//         Or x-zone-key with { person } for jobs and tests.)
//     ?part=set   { scope: "event"|"series", title, date?: "YYYY-MM-DD", start?: ISO time, event_id?, series_id?, source?: "app"|"ring" }
//                 scope event = this one occurrence (date required); scope series = every occurrence until cleared.
//                 Marking the same thing twice returns the existing mark (already: true).
//     ?part=clear { id }            -> the mark is switched off (active false), not deleted
//     ?part=list  { from?: date }   -> { ok, today, skips: [...] }: every active series mark, and active event marks dated from (default yesterday) onward
// HOW A READER MATCHES A MEETING TO A MARK (use this order everywhere, see norm() for title_norm):
//   1. event_id equal (when both have one)   2. series_id equal (when both have one)
//   3. title_norm equal, and for scope event also the same date and a start within 5 minutes.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, x-zone-key, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...CORS } });
const norm = (t: string) => String(t || "").replace(/^\s*\u{1F4BC}\s*/u, "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 120);
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const addD = (d: string, n: number) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const isDate = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const COLS = "id,person,scope,event_id,series_id,title,title_norm,date,start_at,source,at";
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const part = new URL(req.url).searchParams.get("part") || "list"; const b: any = await req.json().catch(() => ({}));
    // who is asking
    let person = "";
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    if (KEY && req.headers.get("x-zone-key") === KEY) { const want = String(b.person || "").toLowerCase(); const { data: p } = await sb.from("zone_people").select("person").eq("person", want).limit(1); person = p?.[0]?.person || ""; if (!person) return json({ ok: false, error: "unknown person" }, 400); }
    else { const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (!jwt) return json({ error: "not allowed" }, 401); const { data: u } = await sb.auth.getUser(jwt); const email = String(u?.user?.email || "").toLowerCase(); if (!email) return json({ error: "not allowed" }, 401); const { data: p } = await sb.from("zone_people").select("person").eq("email", email).maybeSingle(); person = p?.person || ""; if (!person) return json({ error: "not allowed" }, 401); }
    if (part === "list") { const from = isDate(b.from) ? String(b.from) : addD(today(), -1);
      const { data, error } = await sb.from("zone_skips").select(COLS).eq("person", person).eq("active", true).or(`scope.eq.series,date.gte.${from}`).order("at", { ascending: true }).limit(500);
      if (error) return json({ ok: false, error: error.message }, 500); return json({ ok: true, person, today: today(), skips: data || [] }); }
    if (part === "clear") { const id = String(b.id || ""); if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: false, error: "id?" }, 400);
      const { data, error } = await sb.from("zone_skips").update({ active: false, cleared_at: new Date().toISOString() }).eq("person", person).eq("id", id).eq("active", true).select("id");
      if (error) return json({ ok: false, error: error.message }, 500); return json({ ok: true, cleared: (data || []).length }); }
    if (part === "set") { const scope = b.scope === "series" ? "series" : b.scope === "event" ? "event" : ""; if (!scope) return json({ ok: false, error: "scope must be event or series" }, 400);
      const title = String(b.title || "").replace(/\s+/g, " ").trim().slice(0, 200); const tn = norm(title); if (!tn) return json({ ok: false, error: "title?" }, 400);
      const event_id = String(b.event_id || "").slice(0, 200) || null, series_id = String(b.series_id || "").slice(0, 200) || null;
      let date: string | null = null, start_at: string | null = null;
      if (b.start) { const t = Date.parse(String(b.start)); if (Number.isNaN(t)) return json({ ok: false, error: "start is not a time" }, 400); start_at = new Date(t).toISOString(); }
      if (scope === "event") { date = isDate(b.date) ? String(b.date) : start_at ? new Date(start_at).toLocaleDateString("en-CA", { timeZone: TZ }) : null; if (!date) return json({ ok: false, error: "date? (an event mark needs its day)" }, 400); }
      const source = b.source === "ring" ? "ring" : "app";
      // already marked?
      const { data: act } = await sb.from("zone_skips").select(COLS).eq("person", person).eq("active", true).eq("scope", scope).limit(1000);
      const near = (a: string | null, c: string | null) => !a || !c || Math.abs(Date.parse(a) - Date.parse(c)) <= 5 * 60e3;
      const same = (r: any) => (event_id && r.event_id === event_id) || (scope === "series" && series_id && r.series_id === series_id) || (r.title_norm === tn && (scope === "series" || (r.date === date && near(r.start_at, start_at))));
      const ex = (act || []).find(same); if (ex) return json({ ok: true, already: true, skip: ex });
      const { data, error } = await sb.from("zone_skips").insert({ person, scope, event_id, series_id, title, title_norm: tn, date, start_at: scope === "event" ? start_at : null, source }).select(COLS).single();
      if (error) return json({ ok: false, error: error.message }, 500); return json({ ok: true, already: false, skip: data }); }
    return json({ error: "unknown part" }, 400);
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
