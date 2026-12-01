// zone-birdie v1 (Oct 31): Birdie's "at camp" status, shared by both people's apps and read by the engine (zone-brief, zone-usradio, zone-notify).
// Stored in zone_config "birdie_away" as JSON { from, until, by, set_at } (dates inclusive, Central), or "" when she's home. Past stays expire on read.
//   POST (Bearer = a signed-in person in zone_people) { action: "get" }                         -> { ok, away: {from, until, by} | null }
//   POST (Bearer) { action: "set", from: "YYYY-MM-DD", until: "YYYY-MM-DD" }                    -> { ok, away }
//   POST (Bearer) { action: "clear" }                                                           -> { ok, away: null }   (she's home)
import { createClient } from "npm:@supabase/supabase-js@2";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const todayCT = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const iso = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) ? String(s) : "";
async function read() { const { data } = await sb.from("zone_config").select("value").eq("key", "birdie_away").maybeSingle(); try { const a = JSON.parse(data?.value || "null"); if (a?.from && a?.until && a.until >= todayCT()) return a; } catch { /* home */ } return null; }
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (!token) return json({ error: "not signed in" }, 401);
    const { data } = await sb.auth.getUser(token); const email = String(data?.user?.email || "").toLowerCase(); if (!email) return json({ error: "not signed in" }, 401);
    const { data: p } = await sb.from("zone_people").select("person").eq("email", email).maybeSingle(); const who = p?.person || (email === "REDACTED_CLAIRE_EMAIL" ? "claire" : ""); if (!who) return json({ error: "not allowed" }, 403);
    const body: any = await req.json().catch(() => ({})); const action = String(body.action || "get");
    if (action === "set") { const from = iso(body.from) || todayCT(), until = iso(body.until); if (!until || until < from) return json({ error: "until must be a date on or after from" }, 400);
      const away = { from, until, by: who, set_at: new Date().toISOString() }; await sb.from("zone_config").upsert({ key: "birdie_away", value: JSON.stringify(away) }, { onConflict: "key" }); return json({ ok: true, away }); }
    if (action === "clear") { await sb.from("zone_config").upsert({ key: "birdie_away", value: "" }, { onConflict: "key" }); return json({ ok: true, away: null }); }
    return json({ ok: true, away: await read() });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
