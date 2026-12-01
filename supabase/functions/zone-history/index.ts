// zone-history v1 (Oct 30): a year of each person's practice values, compacted into their Settings "History" row for the app's practice history.
// One line per day (oldest first): date|water|meds|supps|sit minutes|hands night|taper took (1/0)|rituals done|routines done|practice log JSON.
// pg_cron runs it nightly for both people (2:30am CT); POST (x-zone-key) { person } runs one by hand.
import { createClient } from "npm:@supabase/supabase-js@2";
const LOGS: Record<string, string> = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699" };
const ROWS: Record<string, string> = { claire: "409ef44532cf81ee9130f19adbce0087", victoria: "409ef44532cf81299523c42a542faeab" };
const TZ = "America/Chicago";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("");
const num = (p: any) => (typeof p?.number === "number" ? p.number : "");
const clean = (s: string) => String(s || "").replace(/[|\n]/g, " ").trim();
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim(); const H = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
    const people = body.person ? [String(body.person).toLowerCase()] : Object.keys(LOGS); const out: any = {};
    const since = new Date(Date.now() - 366 * 86400e3).toLocaleDateString("en-CA", { timeZone: TZ });
    for (const person of people) {
      const db = LOGS[person], row = ROWS[person]; if (!db || !row) { out[person] = "unknown"; continue; }
      const days: Record<string, string> = {}; let cursor: string | undefined;
      for (let page = 0; page < 6; page++) {
        const r = await fetch(`https://api.notion.com/v1/databases/${db}/query`, { method: "POST", headers: H, body: JSON.stringify({ filter: { property: "Date", date: { on_or_after: since } }, sorts: [{ property: "Date", direction: "ascending" }], page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) });
        const j = await r.json(); if (!r.ok) throw new Error(`notion ${r.status}: ${j?.message || ""}`);
        for (const p of j.results || []) { const pr = p.properties || {}; const d = String(pr.Date?.date?.start || "").slice(0, 10); if (!d) continue;
          const hands = (txt(pr.Hands).split(/\n+/).find((l: string) => l.startsWith("night|")) || "").split("|")[1] || "";
          const took = /(^|\n)took\|/.test(txt(pr.Taper)) ? 1 : (/(^|\n)skipped\|/.test(txt(pr.Taper)) ? 0 : "");
          let pl = txt(pr["Practice Log"]).trim(); try { pl = pl ? JSON.stringify(JSON.parse(pl)) : ""; } catch { pl = ""; }
          days[d] = [d, num(pr.Water), num(pr.Meds), num(pr.Supplements), num(pr.Meditated), clean(hands), took, clean(txt(pr["Rituals Done"])), clean(txt(pr["Routines Done"])), pl.replace(/\|/g, "/")].join("|"); }
        if (!j.has_more) break; cursor = j.next_cursor;
      }
      const lines = Object.keys(days).sort().map((d) => days[d]).join("\n");
      const rt: any[] = []; for (let i = 0; i < lines.length && rt.length < 100; i += 1900) rt.push({ text: { content: lines.slice(i, i + 1900) } });
      const w = await fetch(`https://api.notion.com/v1/pages/${row}`, { method: "PATCH", headers: H, body: JSON.stringify({ properties: { Value: { rich_text: rt.length ? rt : [{ text: { content: "" } }] } } }) });
      out[person] = { days: Object.keys(days).length, chars: lines.length, notion: w.status };
    }
    return json({ ok: true, out });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
