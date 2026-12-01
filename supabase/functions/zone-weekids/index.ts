// zone-weekids v1 (Nov 13, 2026): stamps calendar ids onto Week Events, so the planning board can move or remove any personal or Fam event.
// Make calls this right after a step that writes Week Events on today's Daily Log row (the morning briefs for both people, and Claire's
// 4pm refresh), with the same calendar reads it just handed to zone-brief:
//   POST (x-zone-key) { person: "claire" | "victoria", personal: [Google events], fam: [Google events], dry?: true }
// Every event line becomes  date|when|title|event|cal|id  where cal is "me" (her own calendar) or "fam", and id is the Google event id
// (for a repeating event, that occurrence's own id, which is what singleEvents=true returns). cal and id are both empty when the Zone
// should leave the event alone: no id came with it, or it is an invitation someone else organizes (moving her copy would fail quietly).
// Game and work lines are untouched. The morning text starts tomorrow, so today's own personal and Fam events are added as lines too
// (the 4pm refresh already writes today's). The app reads fields 0-3 by position, so older builds ignore the two new fields.
// zone-calmove (event_move / event_remove) takes cal + id exactly as written here. Nothing but Week Events on today's row is written.
// dry: true returns the text it would write and writes nothing.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const LOGS: Record<string, string> = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const parts = (d: Date) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }; };
const hm = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; const h12 = ((h + 11) % 12) + 1; return mm ? `${h12}:${String(mm).padStart(2, "0")}` : `${h12}`; };
const ap = (m: number) => (Math.floor(m / 60) % 24 < 12 ? "am" : "pm");
const range = (s: number, e: number) => (ap(s) === ap(e) ? `${hm(s)}-${hm(e)}${ap(e)}` : `${hm(s)}${ap(s)}-${hm(e)}${ap(e)}`);
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const clean = (s: string) => String(s || "").replace(/[|\n\\]/g, " ").replace(/\s+/g, " ").trim();
const norm = (s: string) => String(s || "").replace(/[|\\/]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
// the id to hand the app, or "" when the Zone should leave this event alone
export function movableId(ev: any): string {
  const id = typeof ev?.id === "string" ? ev.id : "";
  if (!/^[A-Za-z0-9_]{5,200}$/.test(id)) return "";
  if (ev?.organizer && ev.organizer.self !== true) return ""; // an invitation: someone else's event
  return id;
}
// one entry per personal or Fam event from today on, keyed the way the writers of Week Events spell a line: date|when|title
export function evIndex(personal: any[], fam: any[], today: string) {
  const map: Record<string, string> = {}; const todayLines: string[] = []; const seen = new Set<string>();
  const put = (k: string, cal: string, id: string) => { if (id && !(k in map)) map[k] = `${cal}|${id}`; };
  for (const [cal, list] of [["me", personal], ["fam", fam]] as const) for (const ev of (Array.isArray(list) ? list : [])) {
    const name = String(ev?.summary || "").trim(); if (!name || ev?.status === "cancelled" || /skincare|labubu/i.test(name)) continue;
    const id = movableId(ev);
    if (ev?.start?.date && !ev?.start?.dateTime) {
      const d0 = String(ev.start.date).slice(0, 10), d1 = String(ev?.end?.date || "").slice(0, 10) || addDays(d0, 1);
      for (let x = d0 < today ? today : d0, i = 0; x < d1 && i < 10; x = addDays(x, 1), i++) put(`${x}|all day|${norm(name)}`, cal, id);
      if (d0 <= today && d1 > today) { const k = `${today}|all day|${norm(name)}`; if (!seen.has(k)) { seen.add(k); todayLines.push(`${today}|all day|${clean(name)}|event|${id ? cal : ""}|${id}`); } }
      continue;
    }
    if (!ev?.start?.dateTime) continue;
    const s = parts(new Date(ev.start.dateTime)), e = parts(new Date(ev.end?.dateTime || ev.start.dateTime));
    if (s.date < today) continue;
    const whens = [range(s.min, e.min), range(s.min, e.date === s.date ? e.min : 24 * 60 - 1)]; // the two writers differ only past midnight
    for (const w of whens) put(`${s.date}|${w}|${norm(name)}`, cal, id);
    if (s.date === today) { const k = `${today}|${whens[1]}|${norm(name)}`; if (!seen.has(k)) { seen.add(k); todayLines.push(`${today}|${whens[1]}|${clean(name)}|event|${id ? cal : ""}|${id}`); } }
  }
  return { map, today: todayLines };
}
export function stamp(text: string, idx: { map: Record<string, string>; today: string[] }, today: string) {
  let matched = 0, events = 0;
  const lines = String(text || "").split(/\n+/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const f = l.split("|"); if (f.length < 4 || f[3] !== "event" || !/^\d{4}-\d{2}-\d{2}$/.test(f[0])) return l;
    events++; const hit = idx.map[`${f[0]}|${f[1]}|${norm(f[2])}`]; if (hit) matched++;
    return `${f.slice(0, 4).join("|")}|${hit || "|"}`;
  });
  const have = new Set(lines.map((l) => { const f = l.split("|"); return `${f[0]}|${f[1]}|${norm(f[2] || "")}`; })); let added = 0;
  for (const l of idx.today) { const f = l.split("|"); const k = `${f[0]}|${f[1]}|${norm(f[2] || "")}`; if (f[0] === today && !have.has(k)) { have.add(k); lines.push(l); added++; if (f[5]) matched++; events++; } }
  return { text: lines.sort().join("\n"), events, matched, added };
}
if (import.meta.main) Deno.serve(async (req) => {
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!data?.value || req.headers.get("x-zone-key") !== data.value) return json({ ok: false, error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const person = String(body.person || "").toLowerCase(); const db = LOGS[person]; if (!db) return json({ ok: false, error: "person?" }, 400);
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    const NH = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
    const date = parts(new Date()).date; const personal = Array.isArray(body.personal) ? body.personal : []; let fam = Array.isArray(body.fam) ? body.fam : []; let owners = "fallback";
    // whose Fam events: the same call the briefs make, so a line is only added for an event that is hers or shared
    try { const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/zone-owners`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": data.value }, body: JSON.stringify({ person, fam }) }); const d = await r.json(); if (r.ok && Array.isArray(d?.fam)) { fam = d.fam; owners = "ok"; } } catch { /* keep them all */ }
    const idx = evIndex(personal, fam, date);
    const q = await fetch(`https://api.notion.com/v1/databases/${db}/query`, { method: "POST", headers: NH, body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) });
    const row = (await q.json()).results?.[0]; if (!row) return json({ ok: false, error: "no Daily Log row for today", person, date }, 409);
    const cur = (row.properties?.["Week Events"]?.rich_text || []).map((t: any) => t?.plain_text ?? t?.text?.content ?? "").join("");
    const out = stamp(cur, idx, date); const changed = out.text !== cur.trim();
    const res: any = { ok: true, person, date, owners, events: out.events, with_id: out.matched, today_added: out.added, changed };
    if (body.dry) return json({ ...res, dry: true, text: out.text });
    if (changed && out.text) { const ch: any[] = []; for (let i = 0; i < out.text.length && ch.length < 90; i += 1900) ch.push({ text: { content: out.text.slice(i, i + 1900) } });
      const r = await fetch(`https://api.notion.com/v1/pages/${row.id}`, { method: "PATCH", headers: NH, body: JSON.stringify({ properties: { "Week Events": { rich_text: ch } } }) }); res.notion = r.status; if (!r.ok) return json({ ...res, ok: false, error: "notion write failed" }, 502); }
    return json(res);
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
