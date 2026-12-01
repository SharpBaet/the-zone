// zone-brief v13 (Oct 29): the 4pm refresh for Claire. Make re-reads her three calendars for the week ahead and posts them here;
// today's Daily Log row gets Work Week (her Procore meetings by name, date|HH:MM|HH:MM|title) and Week Events (date|range|title|event,
// plus one 💼 line per workday) rewritten from the fresh data, so the night view and the Tomorrow card reflect the day's changes.
//   POST ?part=refresh { person: "claire", personal: [events], fam: [events], work: [events] }
// v24 (Nov 19): the owners call gets 30 seconds and the read of today's row 15, so a stalled call ends this refresh with an error
// instead of holding the worker to its limit.
// v17 (Nov 12): a work event of four hours or more (all-day office hours, a hold) is a backdrop; it stays in Work Week (the app flags it
// by its length) but is not counted in the per-day "N work blocks · X hrs" line.
const TZ = "America/Chicago";
const LOG = "0d6ef44532cf82be900981656f36aaa5";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const parts = (d: Date) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }; };
const hm = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; const h12 = ((h + 11) % 12) + 1; return mm ? `${h12}:${String(mm).padStart(2, "0")}` : `${h12}`; };
const ap = (m: number) => (Math.floor(m / 60) % 24 < 12 ? "am" : "pm");
const range = (s: number, e: number) => (ap(s) === ap(e) ? `${hm(s)}-${hm(e)}${ap(e)}` : `${hm(s)}${ap(s)}-${hm(e)}${ap(e)}`);
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const clean = (s: string) => String(s || "").replace(/[|\n\\]/g, " ").replace(/\s+/g, " ").trim();
type Ev = { s: number; e: number; title: string; date: string; allDay: boolean };
function events(list: any[], from: string, to: string): Ev[] {
  const out: Ev[] = [];
  for (const ev of Array.isArray(list) ? list : []) {
    const title = String(ev?.summary ?? ev?.title ?? "").trim(); if (!title || ev?.status === "cancelled") continue;
    const sd = ev?.start?.dateTime || (typeof ev?.start === "string" && ev.start.includes("T") ? ev.start : ""), ed = ev?.end?.dateTime || (typeof ev?.end === "string" && ev.end.includes("T") ? ev.end : "");
    if (sd) { const s = parts(new Date(sd)), e = parts(new Date(ed || sd)); if (s.date < from || s.date > to) continue; out.push({ s: s.min, e: e.date === s.date ? e.min : 24 * 60 - 1, title, date: s.date, allDay: false }); }
    else { const d = String(ev?.start?.date || ev?.start || "").slice(0, 10), end = String(ev?.end?.date || ev?.end || "").slice(0, 10) || addDays(d, 1);
      for (let x = d; x && x < end && x <= to; x = addDays(x, 1)) if (x >= from) out.push({ s: 0, e: 0, title, date: x, allDay: true }); }
  }
  return out;
}
const live = (ev: any) => ev && ev.status !== "cancelled" && ev.transparency !== "transparent" && !["outOfOffice", "workingLocation", "focusTime"].includes(ev.eventType) && ev.start?.dateTime && !(Array.isArray(ev.attendees) && ev.attendees.some((a: any) => a?.self && a.responseStatus === "declined"));
const rich = (s: string) => { const out: any[] = []; for (let i = 0; i < s.length && out.length < 20; i += 1900) out.push({ text: { content: s.slice(i, i + 1900) } }); return out.length ? out : [{ text: { content: "" } }]; };
export async function refresh(body: any, KEY: string, NK: string, log: string[]) {
  const date = parts(new Date()).date, to = addDays(date, 6);
  const NH = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
  // whose Fam events (the same owners call the morning uses)
  let fam = Array.isArray(body.fam) ? body.fam : [];
  try { const r = await fetch(`${BASE}/zone-owners`, { method: "POST", signal: AbortSignal.timeout(30000), headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ person: "claire", fam }) }); const d = await r.json(); if (r.ok && Array.isArray(d?.fam)) fam = d.fam; log.push(`owners ${r.ok ? "ok" : "fallback"}`); } catch { log.push("owners fallback"); }
  const personal = Array.isArray(body.personal) ? body.personal : [], work = (Array.isArray(body.work) ? body.work : []).filter(live);
  // Work Week: date|HH:MM|HH:MM|title
  const ww = work.map((ev: any) => { const s = parts(new Date(ev.start.dateTime)), e = parts(new Date(ev.end?.dateTime || ev.start.dateTime)); return s.date >= date && s.date <= to ? `${s.date}|${hhmm(s.min)}|${hhmm(e.min)}|${clean(ev.summary || "busy").slice(0, 60)}` : ""; }).filter(Boolean).sort().join("\n");
  // Week Events: personal + Fam by name, plus one 💼 line per workday (overlaps counted once)
  const all = [...events(personal, date, to), ...events(fam, date, to)]; const seen = new Set<string>();
  const lines = all.filter((e) => { const k = `${e.date}|${e.s}|${e.e}|${e.title.toLowerCase()}`; if (seen.has(k)) return false; seen.add(k); return true; }).map((e) => `${e.date}|${e.allDay ? "all day" : range(e.s, e.e)}|${clean(e.title)}|event`);
  const days: Record<string, number[][]> = {}; for (const ev of work) { const s = parts(new Date(ev.start.dateTime)), e = parts(new Date(ev.end?.dateTime || ev.start.dateTime)); if (s.date < date || s.date > to) continue; const e1 = e.date === s.date ? e.min : 24 * 60 - 1; if (e1 - s.min >= 240) continue; /* v17: a backdrop is not a work block */ (days[s.date] ||= []).push([s.min, e1]); }
  for (const [d, iv] of Object.entries(days)) { let end = -1, m = 0; for (const [s0, e0] of iv.sort((a, b) => a[0] - b[0])) { const s1 = Math.max(s0, end); if (e0 > s1) m += e0 - s1; end = Math.max(end, e0); } lines.push(`${d}|work|💼 ${iv.length} work block${iv.length === 1 ? "" : "s"} · ${Math.round(m / 30) / 2} hrs|work`); }
  lines.sort();
  // today's row
  const q = await fetch(`https://api.notion.com/v1/databases/${LOG}/query`, { method: "POST", signal: AbortSignal.timeout(15000), headers: NH, body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) });
  const row = (await q.json()).results?.[0]; if (!row) return { ok: false, error: "no Daily Log row for today", date };
  const r = await fetch(`https://api.notion.com/v1/pages/${row.id}`, { method: "PATCH", headers: NH, body: JSON.stringify({ properties: { "Work Week": { rich_text: rich(ww) }, "Week Events": { rich_text: rich(lines.join("\n")) } } }) });
  log.push(`work week ${ww ? ww.split("\n").length : 0} · week events ${lines.length} · notion ${r.status}`);
  return { ok: r.ok, date, work_week: ww ? ww.split("\n").length : 0, week_events: lines.length, log };
}
