// zone-ics (Oct 16; v2 Oct 19: the feed gets up to 100 seconds, since Outlook's published calendar is 2.5 MB and sometimes slow; a browser User-Agent): reads a person's published work calendar (an Outlook ICS feed) and returns the meetings in a window,
// with recurring series expanded, skipped weeks (EXDATE) dropped, moved occurrences (RECURRENCE-ID) applied, cancelled
// meetings removed, and Outlook's Windows time-zone names honored through the feed's own VTIMEZONE blocks.
//   POST { person: "victoria", from: "YYYY-MM-DD" (Central; default today), days: 1-14 (default 1) }
//   header x-zone-key: the private job key (zone_config.zone_job_key). Without it: 401. Meeting names are private.
// -> { ok, person, from, days, count, events: [{ title, start, end, allDay, location, busy }] }
//    start/end are ISO times, or plain YYYY-MM-DD dates for all-day events. busy is BUSY, FREE, TENTATIVE or OOF.
// The feed's address lives only in zone_config (key <person>_work_ics), never in code or Notion.
import ICAL from "npm:ical.js@2.1.0";
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const sb = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ctToday = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
// midnight Central on a date, as an instant (handles the DST offset of that day)
function ctMidnight(date: string) {
  const guess = new Date(`${date}T12:00:00Z`);
  const off = (new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "shortOffset" }).formatToParts(guess).find((p) => p.type === "timeZoneName")?.value || "GMT-5").replace("GMT", "");
  const m = off.match(/^([+-])(\d{1,2})/); const h = m ? Number(m[2]) * (m[1] === "-" ? 1 : -1) : 5;
  return Date.parse(`${date}T00:00:00Z`) + h * 3600e3;
}

export function meetingsIn(icsText: string, from: number, to: number) {
  const comp = new ICAL.Component(ICAL.parse(icsText));
  for (const vtz of comp.getAllSubcomponents("vtimezone")) { try { ICAL.TimezoneService.register(vtz); } catch (_) { /* already known */ } }
  const byUid = new Map<string, any[]>();
  for (const v of comp.getAllSubcomponents("vevent")) { const uid = String(v.getFirstPropertyValue("uid") || crypto.randomUUID()); if (!byUid.has(uid)) byUid.set(uid, []); byUid.get(uid)!.push(v); }
  const out: any[] = [];
  const shape = (ev: any, start: any, end: any) => {
    const allDay = !!start.isDate;
    const busy = String(ev.component.getFirstPropertyValue("x-microsoft-cdo-busystatus") || "").toUpperCase();
    const status = String(ev.component.getFirstPropertyValue("status") || "").toUpperCase();
    const iso = (t: any) => (allDay ? t.toString().slice(0, 10) : t.toJSDate().toISOString()); // all-day stays a plain date
    return { title: String(ev.summary || "").trim(), start: iso(start), end: iso(end), allDay, location: String(ev.location || "").trim().slice(0, 120),
      busy: busy || (ev.component.getFirstPropertyValue("transp") === "TRANSPARENT" ? "FREE" : "BUSY"), cancelled: status === "CANCELLED" || /^cancel+ed:/i.test(String(ev.summary || "")) };
  };
  for (const [, comps] of byUid) {
    const master = comps.find((c) => !c.hasProperty("recurrence-id")) || comps[0];
    const ev = new ICAL.Event(master);
    for (const c of comps) if (c !== master && c.hasProperty("recurrence-id")) { try { ev.relateException(c); } catch (_) { /* orphan override */ } }
    if (!ev.isRecurring()) {
      const s = ev.startDate, e = ev.endDate || ev.startDate; if (!s) continue;
      if (e.toJSDate().getTime() > from && s.toJSDate().getTime() < to) out.push(shape(ev, s, e));
      continue;
    }
    const it = ev.iterator(); let next: any, guard = 0;
    while ((next = it.next()) && guard++ < 5000) {
      const occ = ev.getOccurrenceDetails(next);
      if (occ.startDate.toJSDate().getTime() >= to) break;
      if (occ.endDate.toJSDate().getTime() <= from) continue;
      out.push(shape(occ.item, occ.startDate, occ.endDate));
    }
  }
  return out.filter((m) => !m.cancelled).map(({ cancelled, ...m }) => m).sort((a, b) => String(a.start).localeCompare(String(b.start)));
}

if (import.meta.main) Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    const { data: cfg } = await sb().from("zone_config").select("key,value").in("key", ["zone_job_key", "victoria_work_ics"]);
    const conf = Object.fromEntries((cfg || []).map((r: any) => [r.key, r.value]));
    if (!conf.zone_job_key || req.headers.get("x-zone-key") !== conf.zone_job_key) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const person = String(body?.person || "victoria").toLowerCase().replace(/[^a-z]/g, "");
    const url = conf[`${person}_work_ics`]; if (!url) return json({ error: `no work calendar for ${person}` }, 404);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.from || "")) ? String(body.from) : ctToday();
    const days = Math.min(14, Math.max(1, Number(body?.days) || 1));
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 100000); // v2: Outlook can take 20-60s to serve the feed
    let text = ""; try { const r = await fetch(url, { signal: ctl.signal, headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15" } }); if (!r.ok) return json({ error: `calendar feed answered ${r.status}` }, 502); text = await r.text(); } finally { clearTimeout(timer); }
    const start = ctMidnight(from), end = start + days * 86400e3 + 3600e3; // +1h covers a DST-length day
    const events = meetingsIn(text, start, end).filter((m) => m.allDay ? (m.start < new Date(end).toLocaleDateString("en-CA", { timeZone: TZ }) && m.end > from) : true);
    return json({ ok: true, person, from, days, count: events.length, events });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
