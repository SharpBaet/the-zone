// zone-hourly: the two hourly jobs that used to run in Make, now run by pg_cron (no Make operations).
// v1 (Nov 15): replaces Make 6570186 (Dashboard index, hourly) and Make 6490217 (Weather Now, hourly). Claire's Zone only:
// Victoria's Weather Now is zone-weather ?part=push on its own cron job, and her index is built by her brief.
//   POST ?part=index    (x-zone-key)  -> reads the Daily Log (newest 31) and the Zone List from Notion, hands them to zone-index
//                                        (unchanged), and writes its rt and check to the index page (Value, Check).
//   POST ?part=weather  (x-zone-key)  -> takes zone-weather's snapshot (unchanged) and writes it to today's Daily Log row (Weather Now).
//   &dry=1                             -> does everything except the Notion write.
// One difference from Make, on purpose: if either Notion read fails, nothing is written and the old index stays
// (Make wrote an index with an empty list when the list read failed).
// Every run is recorded in zone_config hourly_last: { index: {...}, weather: {...} }.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const LOG_DB = "0d6ef44532cf82be900981656f36aaa5"; // Claire's Daily Log
const LIST_DB = "5cb2de36bcc44b5c805e17857a584a26"; // Zone List
const INDEX_PAGE = "3f4ef445-32cf-81e8-81d7-f26e66698eb6"; // Zone Settings · the index row (Value, Check)
const BASE = Deno.env.get("SUPABASE_URL")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const sb = createClient(BASE, SRK);
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const nkey = () => (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
const dayCT = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
async function notion(path: string, method: string, body: unknown, ms = 25000): Promise<{ ok: boolean; status: number; j: any }> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`https://api.notion.com${path}`, { method, signal: ctl.signal, headers: { Authorization: `Bearer ${nkey()}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    let j: any = null; try { j = await r.json(); } catch { /* not json */ }
    return { ok: r.ok, status: r.status, j };
  } catch (e) { return { ok: false, status: 0, j: { message: String((e as Error).message || e) } }; } finally { clearTimeout(t); }
}
async function record(part: string, entry: Record<string, unknown>) {
  try {
    const { data } = await sb.from("zone_config").select("value").eq("key", "hourly_last").maybeSingle();
    let cur: any = {}; try { cur = JSON.parse(data?.value || "{}") || {}; } catch { cur = {}; }
    cur[part] = { at: new Date().toISOString(), ...entry };
    await sb.from("zone_config").upsert({ key: "hourly_last", value: JSON.stringify(cur), updated_at: new Date().toISOString() }, { onConflict: "key" });
  } catch { /* the record is best effort */ }
}
async function index(dry: boolean) {
  const log = await notion(`/v1/databases/${LOG_DB}/query`, "POST", { sorts: [{ property: "Date", direction: "descending" }], page_size: 31 });
  if (!log.ok || !Array.isArray(log.j?.results) || !log.j.results.length) return { ok: false, step: "daily log read", status: log.status, error: String(log.j?.message || "no rows").slice(0, 200) };
  const since = dayCT(new Date(Date.now() - 14 * 86400000));
  const list: any[] = []; let cursor: string | undefined;
  for (let page = 0; page < 3; page++) {
    const r = await notion(`/v1/databases/${LIST_DB}/query`, "POST", { filter: { or: [{ property: "Status", select: { equals: "Open" } }, { property: "Status", select: { equals: "Someday" } }, { property: "Done On", date: { on_or_after: since } }] },
      sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    if (!r.ok || !Array.isArray(r.j?.results)) return { ok: false, step: "list read", status: r.status, error: String(r.j?.message || "").slice(0, 200) };
    list.push(...r.j.results); if (!r.j.has_more) break; cursor = r.j.next_cursor;
  }
  const zi = await fetch(`${BASE}/functions/v1/zone-index`, { method: "POST", headers: { Authorization: `Bearer ${SRK}`, apikey: SRK, "Content-Type": "application/json" }, body: JSON.stringify({ log: log.j.results, list }) });
  let out: any = null; try { out = await zi.json(); } catch { /* not json */ }
  if (!zi.ok || !Array.isArray(out?.rt) || !out.rt.length || !out?.check) return { ok: false, step: "zone-index", status: zi.status, error: String(out?.error || out?.message || "no index").slice(0, 200) };
  const chars = out.rt.reduce((n: number, x: any) => n + String(x?.text?.content || "").length, 0);
  if (dry) return { ok: true, dry: true, check: out.check, pieces: out.rt.length, chars, rows: out.rows, items: out.items };
  const w = await notion(`/v1/pages/${INDEX_PAGE}`, "PATCH", { properties: { Value: { rich_text: out.rt }, Check: { rich_text: [{ text: { content: out.check } }] } } });
  if (!w.ok) return { ok: false, step: "index write", status: w.status, error: String(w.j?.message || "").slice(0, 200) };
  return { ok: true, check: out.check, pieces: out.rt.length, chars, rows: out.rows, items: out.items };
}
async function weather(dry: boolean) {
  const r = await fetch(`${BASE}/functions/v1/zone-weather`, { method: "POST", headers: { Authorization: `Bearer ${SRK}`, apikey: SRK, "Content-Type": "application/json" }, body: "{}" });
  let snap: any = null; try { snap = await r.json(); } catch { /* not json */ }
  if (!r.ok || !snap || snap.error || typeof snap.t !== "number") return { ok: false, step: "zone-weather", status: r.status, error: String(snap?.error || "no snapshot").slice(0, 200) };
  const q = await notion(`/v1/databases/${LOG_DB}/query`, "POST", { filter: { property: "Date", date: { equals: dayCT(new Date()) } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 });
  if (!q.ok) return { ok: false, step: "today's row read", status: q.status, error: String(q.j?.message || "").slice(0, 200) };
  const row = q.j?.results?.[0]; if (!row) return { ok: true, wrote: false, reason: `no row for ${dayCT(new Date())} yet` };
  if (dry) return { ok: true, dry: true, t: snap.t, updated: snap.updated, chars: JSON.stringify(snap).length };
  const w = await notion(`/v1/pages/${row.id}`, "PATCH", { properties: { "Weather Now": { rich_text: [{ text: { content: JSON.stringify(snap) } }] } } });
  if (!w.ok) return { ok: false, step: "weather write", status: w.status, error: String(w.j?.message || "").slice(0, 200) };
  return { ok: true, wrote: true, t: snap.t, updated: snap.updated };
}
Deno.serve(async (req) => {
  try {
    const { data } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!data?.value || req.headers.get("x-zone-key") !== data.value) return json({ error: "not allowed" }, 401);
    if (!nkey()) return json({ error: "no Notion key" }, 500);
    const url = new URL(req.url); const part = url.searchParams.get("part") || ""; const dry = url.searchParams.get("dry") === "1";
    if (part !== "index" && part !== "weather") return json({ error: "part must be index or weather" }, 400);
    const out = part === "index" ? await index(dry) : await weather(dry);
    if (!dry) await record(part, out);
    return json({ part, ...out }, out.ok ? 200 : 502);
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
