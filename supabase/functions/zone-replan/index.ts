// zone-replan v2 (Nov 2: the push now opens the app at #place, which opens the placement sheet for the next open stretch; v1 Nov 2):
// the midday re-plan nudge. At 12:30 on weekdays (pg_cron zone-replan-noon), it reads today's Daily Log row:
// the Top 3 as the morning placed them (🎯 lines in Forecast with a time), what's done or moved (Top 3 Done / Top 3 Moved), and the
// afternoon's open time between her work meetings (Work Week lines, 9–5). If a placed Top 3 block has already passed with the task still
// open, Claire gets one notification naming it and how much open time is left, with a tap into Today. Once per day (zone_notify_log key replan).
//   POST (x-zone-key) {}  -> { ok, slipped: [...], open_min, sent }
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago"; const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1"; const LOG = "0d6ef44532cf82be900981656f36aaa5";
const APP = "https://sharpbaet.github.io/the-zone/index.html#place";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("").trim();
const nowParts = () => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, h: Number(p.hour) + Number(p.minute) / 60 }; };
function range(s: string): [number, number] | null { const m = s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*[-–]\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i); if (!m) return null;
  const ap2 = m[6].toLowerCase(), ap1 = (m[3] || ap2).toLowerCase(); const h = (hh: string, mm: string | undefined, ap: string) => { let x = Number(hh) % 12 + (ap === "pm" ? 12 : 0); return x + (Number(mm || 0)) / 60; };
  return [h(m[1], m[2], ap1), h(m[4], m[5], ap2)]; }
const dur = (min: number) => min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? " " + (min % 60) + "m" : ""}` : `${min}m`;
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    if (!KEY || req.headers.get("x-zone-key") !== KEY) return json({ error: "not allowed" }, 401);
    const { date, h: now } = nowParts(); const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    const NH = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
    const { data: done } = await sb.from("zone_notify_log").select("key").eq("person", "claire").eq("date", date).eq("key", "replan").maybeSingle(); if (done) return json({ ok: true, sent: false, why: "already today" });
    const q = await fetch(`https://api.notion.com/v1/databases/${LOG}/query`, { method: "POST", headers: NH, body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) });
    const row = (await q.json()).results?.[0]; if (!row) return json({ ok: true, sent: false, why: "no row" }); const p = row.properties || {};
    const low = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
    const doneSet = new Set(txt(p["Top 3 Done"]).split(/\n+/).map(low).filter(Boolean)), movedSet = new Set(txt(p["Top 3 Moved"]).split(/\n+/).map(low).filter(Boolean));
    const slipped: string[] = []; let total = 0;
    for (const raw of txt(p.Forecast).split(/\n+/)) { const l = raw.replace(/<[^>]+>/g, "").trim(); if (!/🎯/.test(l)) continue; const parts = l.replace(/^.*?🎯\s*/, "").split(/\s·\s/).map((x) => x.trim()); const title = parts[0] || ""; const r = parts.slice(1).map(range).find(Boolean); total++;
      if (!title || !r) continue; const t = low(title); const isDone = [...doneSet].some((d) => d === t || d.includes(t) || t.includes(d)), isMoved = [...movedSet].some((d) => d === t || d.includes(t) || t.includes(d));
      if (r[1] <= now && !isDone && !isMoved) slipped.push(title); }
    const busy = txt(p["Work Week"]).split(/\n+/).map((l) => l.split("|")).filter((f) => f.length >= 4 && f[0] === date).map((f) => { const hh = (x: string) => { const [a, b] = x.split(":").map(Number); return a + (b || 0) / 60; }; return [hh(f[1]), hh(f[2])]; }).sort((a, b) => a[0] - b[0]);
    let cur = Math.max(now, 9), open = 0; for (const [s, e] of busy) { if (s > cur) open += Math.min(s, 17) - cur; cur = Math.max(cur, e); } if (cur < 17) open += 17 - cur; const openMin = Math.max(0, Math.round(open * 60));
    if (!slipped.length) return json({ ok: true, sent: false, slipped, open_min: openMin, placed: total });
    const body = `${slipped.length === 1 ? `“${slipped[0]}”` : `${slipped.length} of your Top 3`} didn't get ${slipped.length === 1 ? "its" : "their"} morning block. ${openMin >= 15 ? `${dur(openMin)} open this afternoon — tap to place it.` : "The afternoon is full; tomorrow or back to the List."}`;
    const r = await fetch(`${BASE}/zone-notify?part=send`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ person: "claire", title: "Morning shifted", body: body.slice(0, 220), tag: "replan", url: openMin >= 15 ? APP : undefined }) });
    await sb.from("zone_notify_log").insert({ person: "claire", date, key: "replan", at: new Date().toISOString() });
    return json({ ok: true, sent: r.ok, slipped, open_min: openMin, placed: total });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
