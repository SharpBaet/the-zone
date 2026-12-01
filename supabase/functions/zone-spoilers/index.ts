// zone-spoilers v1 (Oct 25): scores quiet by default for the writers. Claire wants no scores anywhere unless she asks, and the brief, radio
// and fact-check already obey the Zone Settings row "Spoilers" (lines YYYY-MM-DD|game or YYYY-MM-DD|all; zone-brief v8 reads the last 3 days).
// This adds "<date>|all" for today (and tomorrow, so an early writer run is covered) when it is missing, keeps the last 7 days of lines,
// and leaves everything else as the app wrote it. The app's Show scores switch removes today's line for that day only.
//   POST (x-zone-key = zone_config.zone_job_key) { date? } -> { ok, added: [...], lines: n }
//   pg_cron zone-spoilers-daily: 8:50 UTC (3:50am CDT / 2:50am CST), before the 4:00 Gita, 4:15 recovery and 4:30 brief.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago"; const PAGE = "403ef44532cf817dbb73e0e0dd899c4f"; // Zone Settings · Spoilers
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const today = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? body.date : new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim(); if (!NK) throw new Error("no Notion key");
    const H = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
    const r = await fetch(`https://api.notion.com/v1/pages/${PAGE}`, { headers: H }); const page = await r.json(); if (!r.ok) throw new Error(`notion ${r.status}`);
    const cur = (page.properties?.Value?.rich_text || []).map((t: any) => t.plain_text || "").join("");
    const lines = cur.split(/\n+/).map((x: string) => x.trim()).filter((l: string) => l && l.slice(0, 10) >= addDays(today, -7));
    const added: string[] = [];
    for (const d of [today, addDays(today, 1)]) { const want = `${d}|all`; if (!lines.includes(want)) { lines.push(want); added.push(want); } }
    if (added.length || lines.join("\n") !== cur.trim()) {
      const v = lines.join("\n"); const chunks: any[] = []; for (let i = 0; i < v.length; i += 1900) chunks.push({ text: { content: v.slice(i, i + 1900) } });
      const w = await fetch(`https://api.notion.com/v1/pages/${PAGE}`, { method: "PATCH", headers: H, body: JSON.stringify({ properties: { Value: { rich_text: chunks.length ? chunks : [{ text: { content: "" } }] } } }) });
      if (!w.ok) throw new Error(`notion write ${w.status}`);
    }
    return json({ ok: true, date: today, added, lines: lines.length });
  } catch (e) { const msg = String((e as Error).message || e); try { await sb.rpc("zone_push", { p_title: "The Zone: spoilers default failed", p_message: msg, p_priority: 2, p_tags: "warning" }); } catch { /* */ } return json({ ok: false, error: msg }, 500); }
});
