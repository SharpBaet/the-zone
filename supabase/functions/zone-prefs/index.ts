// zone-prefs v1 (Nov 11): preferences that follow a person across their devices. One row per person in zone_prefs (person, prefs jsonb, at).
// The app keeps a copy on the device and syncs through here; server jobs can read the table directly.
//   POST ?part=get  (Bearer = the person's Supabase session, or x-zone-key with { person })            -> { ok, person, prefs, at }
//   POST ?part=set  (same) { patch: { key: value, ... } }  merges known keys; a null value removes a key  -> { ok, person, prefs, at, ignored: [...] }
// With a session the person comes from the signed-in email (zone_people), never from the body.
// Known keys: workFrom, workTo (hours, 0-24, to > from) · windDown (hour, 17-24) · headsUp { leave, nobreak, fit, sunset, rain, evening: boolean }
import { createClient } from "npm:@supabase/supabase-js@2";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-zone-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const PEOPLE = ["claire", "victoria"]; const HU = ["leave", "nobreak", "fit", "sunset", "rain", "evening"];
const num = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
function clean(patch: any) { const out: any = {}; const ignored: string[] = []; for (const [k, v] of Object.entries(patch || {})) {
    if (v === null) { if (["workFrom", "workTo", "windDown", "headsUp"].includes(k)) out[k] = null; else ignored.push(k); continue; }
    if (k === "workFrom" && num(v, 0, 23.5)) out[k] = v; else if (k === "workTo" && num(v, 0.5, 24)) out[k] = v; else if (k === "windDown" && num(v, 17, 23.99)) out[k] = v;
    else if (k === "headsUp" && v && typeof v === "object" && !Array.isArray(v)) { const h: any = {}; for (const kk of HU) if (typeof (v as any)[kk] === "boolean") h[kk] = (v as any)[kk]; out[k] = h; }
    else ignored.push(k); }
  return { out, ignored }; }
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const part = new URL(req.url).searchParams.get("part") || "get"; const b: any = await req.json().catch(() => ({}));
    let person = "";
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (k?.value && req.headers.get("x-zone-key") === k.value) person = String(b.person || "").toLowerCase();
    else { const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (token) { const { data } = await sb.auth.getUser(token); const email = String(data?.user?.email || "").toLowerCase(); if (email) { const { data: p } = await sb.from("zone_people").select("person").eq("email", email).maybeSingle(); person = p?.person || (email === "REDACTED_CLAIRE_EMAIL" ? "claire" : ""); } } }
    if (!PEOPLE.includes(person)) return json({ ok: false, error: "not signed in" }, 401);
    const { data: row } = await sb.from("zone_prefs").select("prefs,at").eq("person", person).maybeSingle(); const cur: any = row?.prefs || {};
    if (part === "get") return json({ ok: true, person, prefs: cur, at: row?.at || null });
    if (part === "set") { const { out, ignored } = clean(b.patch); const next: any = { ...cur }; for (const [kk, v] of Object.entries(out)) { if (v === null) delete next[kk]; else if (kk === "headsUp") next.headsUp = { ...(cur.headsUp || {}), ...(v as any) }; else next[kk] = v; }
      if (typeof next.workFrom === "number" && typeof next.workTo === "number" && !(next.workTo > next.workFrom)) return json({ ok: false, error: "work hours: the end must be after the start" }, 400);
      const at = new Date().toISOString(); const { error } = await sb.from("zone_prefs").upsert({ person, prefs: next, at }, { onConflict: "person" }); if (error) return json({ ok: false, error: error.message }, 500);
      return json({ ok: true, person, prefs: next, at, ignored }); }
    return json({ ok: false, error: "unknown part" }, 400);
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
