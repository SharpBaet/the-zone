// zone-gitawrite v4 (Oct 29: honors each person's Readings row — "gita|off" skips the write; v3 Oct 25; v2 Oct 23: escapes raw line breaks in the writer's JSON, the cause of the 4:10 failure): writes a person's daily Gita devotional without Make, and retries.
// v3: Sundays. zone-gita ?part=today returns the weekly review ({ review: true, done, week, next }) with no reading number, and v2 treated a
// missing n as a failure ("today 200"), so the first Sunday after the start (Oct 25) wrote nothing for either person. A review is now accepted.
//   POST (x-zone-key) { person: "claire" | "victoria", date?: "YYYY-MM-DD", force?: true }
//   -> zone-gita ?part=today (the day's verses, or the Sunday review) -> zone-ai "gita.writer" -> zone-gita ?part=publish; up to 3 attempts, each with a
//      fresh write. Skips when today's reading is already stored (unless force). Run by pg_cron for both people, and by zone-brief
//      as a self-heal when the brief finds no reading. Replaces Make 6680050 (Claire) and 6685032 (Victoria).
import { createClient } from "npm:@supabase/supabase-js@2";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const TZ = "America/Chicago";
// v4: each person's Readings row in her Settings database; "gita|off" means no reading is written (the app hides the plan too)
const READINGS: Record<string, string> = { claire: "408ef44532cf8125898bf5cbdb916013", victoria: "408ef44532cf81798862cf7ce428fabb" };
async function gitaOn(person: string): Promise<boolean> {
  const id = READINGS[person]; const key = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim(); if (!id || !key) return true;
  try { const r = await fetch(`https://api.notion.com/v1/pages/${id}`, { headers: { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28" } }); if (!r.ok) return true; const j = await r.json();
    const v = (j.properties?.Value?.rich_text || []).map((t: any) => t.plain_text || "").join(""); const line = v.split(/\n+/).map((l: string) => l.trim().split("|")).find((p: string[]) => p[0] === "gita"); return !line || (line[1] || "on").trim() !== "off"; } catch { return true; }
}
// the writer sometimes puts raw line breaks inside JSON strings ("Bad control character"), which made zone-gita fail: escape them
function tidyJson(t: string) {
  const s0 = t.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  try { JSON.parse(s0); return s0; } catch { /* fix below */ }
  let out = "", inStr = false, esc = false;
  for (const ch of s0) {
    if (inStr) {
      if (esc) { esc = false; out += ch; continue; }
      if (ch === "\\") { esc = true; out += ch; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === "\n") { out += "\\n"; continue; }
      if (ch === "\r") continue;
      if (ch === "\t") { out += "\\t"; continue; }
      out += ch; continue;
    }
    if (ch === '"') inStr = true;
    out += ch;
  }
  return out;
}
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const log: string[] = [];
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    const KEY = k?.value || ""; if (!KEY || req.headers.get("x-zone-key") !== KEY) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const person = String(body.person || "claire").toLowerCase(); if (!["claire", "victoria"].includes(person)) return json({ error: "unknown person" }, 400);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? body.date : new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    if (!(await gitaOn(person))) return json({ ok: true, person, date, skipped: "plan is off" }); // v4
    const post = async (path: string, b: unknown) => { const r = await fetch(`${BASE}/${path}`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify(b) }); const t = await r.text(); let d: any = t; try { d = JSON.parse(t); } catch { /* text */ } return { ok: r.ok, status: r.status, data: d }; };
    if (!body.force) { const { data: have } = await sb.from("zone_gita_days").select("date").eq("person", person).eq("date", date).maybeSingle(); if (have) return json({ ok: true, person, date, skipped: "already written" }); }
    const today = await post("zone-gita?part=today", { person, date });
    const isReview = !!today.data?.review; // v3: the Sunday review has no n
    if (!today.ok || !(today.data?.n || isReview)) throw new Error(`today ${today.status}`);
    log.push(isReview ? `review (done ${today.data.done}, next ${today.data.next?.n})` : `day ${today.data.n}`);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const ai = await post("zone-ai", { key: "gita.writer", person, messages: [`READING:\n${JSON.stringify(today.data)}`], thinking: false });
      if (!ai.ok || !ai.data?.ok) { log.push(`write ${attempt} failed: ${String(ai.data?.error || ai.status).slice(0, 80)}`); continue; }
      const pub = await post("zone-gita?part=publish", { person, date: today.data.date || date, writer: tidyJson(ai.data.text) });
      if (pub.ok) { log.push(`published on try ${attempt}${pub.data?.wrote ? "" : " (stored; row not there yet)"}`); return json({ ok: true, person, date, n: today.data.n ?? null, review: isReview, log }); }
      log.push(`publish ${attempt}: ${pub.status} ${String(typeof pub.data === "string" ? pub.data : JSON.stringify(pub.data)).slice(0, 120)}`);
    }
    throw new Error("three tries, no reading");
  } catch (e) {
    const msg = String((e as Error).message || e); log.push(`ERROR ${msg}`);
    try { await sb.rpc("zone_push", { p_title: "The Zone: Gita reading failed", p_message: log.join(" · "), p_priority: 3, p_tags: "warning" }); } catch { /* */ }
    return json({ ok: false, error: msg, log }, 500);
  }
});
