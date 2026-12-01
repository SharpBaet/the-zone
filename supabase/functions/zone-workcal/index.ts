// zone-workcal v3 (Oct 23; v3: keeps each meeting's title, up to 48 characters, now that the Day Wrap reads her Procore
// calendar through her own account; still no attendees or descriptions) — (Oct 16): reads Claire's work-calendar events for one day and turns them into clean work blocks.
//   POST { date: "YYYY-MM-DD", items: [Google Calendar events], write?: true }
//   - Out of office blocks (eventType outOfOffice) are removed, and so is every meeting inside one.
//   - Working-location markers are removed, and so are meetings she has declined.
//   - If out of office covers 6+ hours of 8am-5pm, the day counts as a day off: with write=true it's added to the Zone
//     Settings "Time Off" row ("YYYY-MM-DD · Out of office · off") unless that day is already on the list.
// Returns { ok, blocks, ooo_minutes, off: "yes"/"no", added, covered }. blocks keep the old Work Blocks shape (+ summary).
const TZ = "America/Chicago";
const TIME_OFF_PAGE = "3faef445-32cf-8178-9d09-fe58b4f4f226";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const ctParts = (iso: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
};
function spanOn(ev: any, date: string): [number, number] | null {
  const sd = ev?.start?.dateTime, ed = ev?.end?.dateTime;
  if (sd && ed) {
    const s = ctParts(sd), e = ctParts(ed);
    if (s.date > date || e.date < date) return null;
    const from = s.date < date ? 0 : s.min, to = e.date > date ? 24 * 60 : e.min;
    return to > from ? [from, to] : null;
  }
  const sD = ev?.start?.date, eD = ev?.end?.date;
  if (sD && sD <= date && (!eD || eD > date)) return [0, 24 * 60];
  return null;
}
const declined = (ev: any) => Array.isArray(ev?.attendees) && ev.attendees.some((a: any) => a?.self && a.responseStatus === "declined");
const slim = (ev: any) => ({ status: ev.status || "confirmed", ...(ev.transparency ? { transparency: ev.transparency } : {}), ...(ev.summary ? { summary: String(ev.summary).replace(/\s+/g, " ").trim().slice(0, 48) } : {}), start: { dateTime: ev.start.dateTime }, end: { dateTime: ev.end.dateTime } });

export function clean(items: any[], date: string) {
  const list = Array.isArray(items) ? items.filter((e) => e && e.status !== "cancelled") : [];
  const ooo = list.filter((e) => e.eventType === "outOfOffice").map((e) => spanOn(e, date)).filter(Boolean) as [number, number][];
  const inOoo = (sp: [number, number] | null) => !!sp && ooo.some(([a, b]) => sp[0] < b && sp[1] > a);
  const blocks = list.filter((e) => e.start?.dateTime && e.end?.dateTime && e.eventType !== "outOfOffice" && e.eventType !== "workingLocation" && e.eventType !== "focusTime" && e.transparency !== "transparent" && !declined(e) && !inOoo(spanOn(e, date))).map(slim);
  let m = 0, cs = -1, ce = -1;
  for (const [a0, b0] of ooo.map(([a, b]) => [Math.max(a, 480), Math.min(b, 1020)] as [number, number]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    if (a0 > ce) { if (ce > cs) m += ce - cs; cs = a0; ce = b0; } else ce = Math.max(ce, b0);
  }
  if (ce > cs) m += ce - cs;
  return { blocks, ooo_minutes: m, off: m >= 360 };
}

async function notion(path: string, init: RequestInit = {}) {
  const key = Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN");
  if (!key) throw new Error("no Notion key");
  const r = await fetch(`https://api.notion.com/v1/${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" } });
  if (!r.ok) throw new Error(`notion ${r.status}`);
  return r.json();
}
async function addTimeOff(date: string) {
  const page = await notion(`pages/${TIME_OFF_PAGE}`);
  const text = (page?.properties?.Value?.rich_text || []).map((t: any) => t?.plain_text || "").join("");
  const lines = text.split(/\n+/).map((l: string) => l.trim()).filter(Boolean);
  const covered = lines.some((l: string) => {
    const m = l.match(/^(\d{4}-\d{2}-\d{2})(?:\s*(?:to|–|—)\s*(\d{4}-\d{2}-\d{2}))?/i); if (!m) return false;
    let s = m[1], e = m[2] || m[1]; if (e < s) [s, e] = [e, s]; return s <= date && e >= date;
  });
  if (covered) return { added: false, covered: true };
  const next = [...lines, `${date} · Out of office · off`].sort().join("\n");
  const chunks: string[] = []; for (let i = 0; i < next.length; i += 1900) chunks.push(next.slice(i, i + 1900));
  await notion(`pages/${TIME_OFF_PAGE}`, { method: "PATCH", body: JSON.stringify({ properties: { Value: { rich_text: chunks.map((c) => ({ text: { content: c } })) } } }) });
  return { added: true, covered: false };
}

if (import.meta.main) Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    const body: any = await req.json().catch(() => ({}));
    const date = String(body?.date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: "bad date" }, 400);
    let items = body?.items; if (typeof items === "string") { try { items = JSON.parse(items); } catch { items = []; } }
    const r = clean(items, date);
    let added = false, covered = false, note = "";
    if (r.off && body?.write) { try { ({ added, covered } = await addTimeOff(date)); } catch (e) { note = `time off not written: ${String((e as Error).message || e)}`; } }
    return json({ ok: true, date, blocks: r.blocks, ooo_minutes: r.ooo_minutes, off: r.off ? "yes" : "no", added, covered, ...(note ? { note } : {}) });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message || e) }, 500);
  }
});
