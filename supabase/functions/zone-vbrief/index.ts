// zone-vbrief (Oct 16; v2: overlapping meetings counted once in work hours, up to 20 teams): Victoria's morning brief, v1. Two parts, both need header x-zone-key = zone_config.zone_job_key.
// v4 (Oct 28, parity pass): her teams come from her own V · Settings · Teams row (League · Team lines; the app's Settings sheet edits it), falling
// back to the built-in list only if the row is empty or unreadable; and her Zone Index now carries books: [...] from the shared Zone Books
// (same shape zone-index v15 builds for Claire), so her shelf shows her own and the household's books.
//   POST ?part=facts   { personal: [Google Calendar events], fam: [Fam calendar events] }
//     -> her day, laid out without AI: timeline (her calendar + Fam + work meetings by name from zone-ics), all-day items,
//        today's top 3 (yesterday's "Tomorrow" lines, then carried Focus items from V · List), the week ahead, weather,
//        ESPN-verified results and next games for her teams. Nothing here is guessed.
//   POST ?part=publish { facts, writer }  (writer = the writing step's text, which holds one JSON object)
//     -> creates or updates today's V · Daily Log row in the same field formats as Claire's (so the shared dashboard reads it),
//        then rebuilds her Zone Index (V · Settings row) so her dashboard shows it right away.
// Only Victoria's databases are touched (plus a read of the shared Zone Books). Her work calendar feed is read through zone-ics, never stored here.
import { createClient } from "npm:@supabase/supabase-js@2";
import { sportsFacts } from "./sports.ts";
const TZ = "America/Chicago";
const V = { log: "527e1637bdc64a7f9c905713893ea699", list: "96aded526f124090be036f2c40f48c75", index: "3fbef44532cf81a88fdff0739517ddb6", teams: "407ef44532cf81e5a8a2fdb526f5869e", books: "36d3ae2751bb463cada25796aa5416fd" };
const TEAMS = [["NWSL", "Houston Dash"], ["NWSL", "Washington Spirit"], ["NWSL", "Gotham FC"], ["NWSL", "Portland Thorns"], ["NWSL", "Angel City"], ["NWSL", "Seattle Reign"],
  ["WSL", "Arsenal"], ["WSL", "Chelsea"], ["College football", "Texas Longhorns"], ["College football", "Texas A&M Aggies"], ["Women's college basketball", "Texas Longhorns"],
  ["NFL", "New Orleans Saints"], ["NFL", "Buffalo Bills"], ["WNBA", "Dallas Wings"], ["WNBA", "Toronto Tempo"], ["WNBA", "Washington Mystics"]].map(([league, name]) => ({ league, name }));
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const sb = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const notionKey = () => Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "";
async function notion(path: string, init: RequestInit = {}) {
  const r = await fetch(`https://api.notion.com/v1${path}`, { ...init, headers: { Authorization: `Bearer ${notionKey()}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" } });
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`notion ${r.status}: ${d?.message || ""}`); return d;
}
const parts = (d: Date) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }; };
const hm = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; const h12 = ((h + 11) % 12) + 1; return mm ? `${h12}:${String(mm).padStart(2, "0")}` : `${h12}`; };
const ap = (m: number) => (Math.floor(m / 60) % 24 < 12 ? "am" : "pm");
const range = (s: number, e: number) => (ap(s) === ap(e) ? `${hm(s)}-${hm(e)}${ap(e)}` : `${hm(s)}${ap(s)}-${hm(e)}${ap(e)}`);
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const dayLabel = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "numeric", day: "numeric" }).replace(",", "");
const safe = (v: string) => String(v || "").replace(/\\/g, "/").replace(/"([^"]*)"/g, "\u201c$1\u201d").replace(/"/g, "\u201d").replace(/[\r\n\t]+/g, " ").trim();
const text = (p: any) => (p?.title || p?.rich_text || []).map((t: any) => t?.plain_text || "").join("");
const rich = (s: string, bold = false) => { const out: any[] = []; for (let i = 0; i < s.length; i += 1900) out.push({ text: { content: s.slice(i, i + 1900) }, ...(bold && i === 0 ? { annotations: { bold: true } } : {}) }); return out; };
// v4: her teams, from her own Teams row ("League · Team" per line)
async function teamsFromSettings() {
  const pg = await notion(`/pages/${V.teams}`); const lines = text(pg.properties?.Value).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const t = lines.map((l) => { const p = l.split(/\s*·\s*/); return p.length > 1 ? { league: p[0], name: p.slice(1).join(" · ") } : { league: "", name: l }; }).filter((x) => x.name);
  return t.length ? t.slice(0, 20) : TEAMS;
}

type Ev = { s: number; e: number; title: string; src: string; date: string; allDay: boolean };
function events(list: any[], src: string, from: string, to: string): Ev[] {
  const out: Ev[] = [];
  for (const ev of Array.isArray(list) ? list : []) {
    const title = String(ev?.summary ?? ev?.title ?? "").trim(); if (!title || ev?.status === "cancelled") continue;
    const sd = ev?.start?.dateTime || (typeof ev?.start === "string" && ev.start.includes("T") ? ev.start : ""), ed = ev?.end?.dateTime || (typeof ev?.end === "string" && ev.end.includes("T") ? ev.end : "");
    if (sd) { const s = parts(new Date(sd)), e = parts(new Date(ed || sd)); if (s.date < from || s.date > to) continue; out.push({ s: s.min, e: e.date === s.date ? e.min : 24 * 60 - 1, title, src, date: s.date, allDay: false }); }
    else { const d = String(ev?.start?.date || ev?.start || "").slice(0, 10), end = String(ev?.end?.date || ev?.end || "").slice(0, 10) || addDays(d, 1);
      for (let x = d; x && x < end && x <= to; x = addDays(x, 1)) if (x >= from) out.push({ s: 0, e: 0, title, src, date: x, allDay: true }); }
  }
  return out;
}
async function facts(body: any, key: string) {
  const date = parts(new Date()).date, dow = new Date(date + "T12:00:00Z").getUTCDay(), weekend = dow === 0 || dow === 6;
  const base = Deno.env.get("SUPABASE_URL")!;
  const teams = await teamsFromSettings().catch(() => TEAMS);
  const [work, weather, sports, yday, carried] = await Promise.all([
    fetch(`${base}/functions/v1/zone-ics`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": key }, body: JSON.stringify({ person: "victoria", from: date, days: 7 }) }).then((r) => r.json()).catch((e) => ({ error: String(e) })),
    fetch(`${base}/functions/v1/zone-weather?part=forecast&days=1`).then((r) => r.json()).catch(() => null),
    sportsFacts(teams).catch(() => null),
    notion(`/databases/${V.log}/query`, { method: "POST", body: JSON.stringify({ filter: { property: "Date", date: { equals: addDays(date, -1) } }, page_size: 1 }) }).catch(() => null),
    notion(`/databases/${V.list}/query`, { method: "POST", body: JSON.stringify({ filter: { and: [{ property: "Status", select: { equals: "Open" } }, { property: "Focus", date: { on_or_before: date } }] }, page_size: 20 }) }).catch(() => null),
  ]);
  const to = addDays(date, 6);
  const all = [...events(body?.personal, "personal", date, to), ...events(body?.fam, "fam", date, to),
    ...events((work?.events || []).filter((m: any) => m.busy !== "FREE").map((m: any) => ({ title: m.title, start: m.allDay ? { date: m.start } : { dateTime: m.start }, end: m.allDay ? { date: m.end } : { dateTime: m.end } })), "work", date, to)];
  // same event on two calendars: keep one
  const seen = new Set<string>(); const uniq = all.filter((e) => { const k = `${e.date}|${e.s}|${e.e}|${e.title.toLowerCase()}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const today = uniq.filter((e) => e.date === date);
  const timeline = today.filter((e) => !e.allDay).sort((a, b) => a.s - b.s || a.e - b.e).map((e) => `${range(e.s, e.e)} · ${e.title}`);
  const allDay = today.filter((e) => e.allDay).map((e) => e.title);
  const workToday = today.filter((e) => e.src === "work" && !e.allDay);
  // top 3: what she wrote last night, then unfinished focus items from her list
  const lines = text(yday?.results?.[0]?.properties?.Tomorrow).split(/\n+/).map((l) => l.replace(/^\s*(\d+[.)]|[-•*])\s*/, "").trim()).filter((l) => l && !/^none$/i.test(l));
  for (const r of carried?.results || []) { const n = text(r.properties?.Name).trim(); if (lines.length >= 3) break; if (n && !lines.some((l) => l.toLowerCase().includes(n.toLowerCase()))) lines.push(n); }
  const week = uniq.filter((e) => e.date > date).sort((a, b) => (a.date + String(a.s).padStart(4, "0")).localeCompare(b.date + String(b.s).padStart(4, "0")));
  const weekLines: string[] = []; const workDays: Record<string, { n: number; m: number; iv: number[][] }> = {};
  for (const e of week) { if (e.src === "work" && !e.allDay) { const w = workDays[e.date] ||= { n: 0, m: 0, iv: [] }; w.n++; w.iv.push([e.s, e.e]); continue; }
    weekLines.push(`${e.date}|${e.allDay ? "all day" : range(e.s, e.e)}|${e.title}|event`); }
  // overlapping meetings count once (v2): hours = the union of meeting times
  for (const w of Object.values(workDays)) { let end = -1; for (const [s0, e0] of w.iv.sort((a, b) => a[0] - b[0])) { const s1 = Math.max(s0, end); if (e0 > s1) w.m += e0 - s1; end = Math.max(end, e0); } }
  for (const [d, w] of Object.entries(workDays)) weekLines.push(`${d}|work|💼 ${w.n} meeting${w.n === 1 ? "" : "s"} · ${Math.round(w.m / 30) / 2} hrs|work`);
  weekLines.sort();
  const D = weather?.daily || {}, H = weather?.hourly || {};
  const t = (s?: string) => { if (!s) return ""; const m = Number(s.slice(11, 13)) * 60 + Number(s.slice(14, 16)); return `${hm(m)}${ap(m)}`; };
  return { date, weekday: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][dow], weekend, label: dayLabel(date),
    timeline, all_day: allDay, work_meetings_today: workToday.length, work_first: workToday.length ? `${hm(Math.min(...workToday.map((e) => e.s)))}${ap(Math.min(...workToday.map((e) => e.s)))}` : "",
    work_last_end: workToday.length ? `${hm(Math.max(...workToday.map((e) => e.e)))}${ap(Math.max(...workToday.map((e) => e.e)))}` : "", work_error: work?.error || null,
    top3: lines.slice(0, 3), week_events: weekLines,
    weather: D.temperature_2m_max ? { high: Math.round(D.temperature_2m_max[0]), low: Math.round(D.temperature_2m_min[0]), feels_high: Math.round(D.apparent_temperature_max?.[0] ?? D.temperature_2m_max[0]), rain: D.precipitation_probability_max?.[0] ?? null, uv: D.uv_index_max?.[0] ?? null, sunrise: t(D.sunrise?.[0]), sunset: t(D.sunset?.[0]),
      hourly: (H.time || []).map((x: string, i: number) => ({ x, t: H.temperature_2m?.[i] })).filter((h: any) => h.x.startsWith(date) && [7, 9, 12, 15, 18].includes(Number(h.x.slice(11, 13)))).map((h: any) => `${hm(Number(h.x.slice(11, 13)) * 60)}${ap(Number(h.x.slice(11, 13)) * 60)} ${Math.round(h.t)}°`) } : null,
    sports_verified: sports, teams_to_search: ["USWNT (international friendlies, Women's World Cup qualifying)", "Texas Longhorns softball", "SEC football", "WNBA league news", "FIFA Women's World Cup", "UEFA Women's Champions League"] };
}

function writerJson(raw: string) { const s = String(raw || ""); const a = s.indexOf("{"), b = s.lastIndexOf("}"); if (a < 0 || b <= a) return null; try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; } }
async function publish(body: any) {
  const F = body?.facts || {}; const W = writerJson(body?.writer) || {};
  const date = F.date || parts(new Date()).date;
  const forecast = [W.headline || `${F.label}: here's the day`, ...(F.all_day || []).map((a: string) => `all day · ${a}`), ...(F.timeline || []), "",
    ...(F.top3 || []).map((t: string, i: number) => `🎯 ${t} · no set time · ${(W.top3_notes || [])[i] || "pick your moment"}`)].join("\n").trim();
  const wx = F.weather ? [W.weather || `High ${F.weather.high}° · low ${F.weather.low}°`, `🌅 Sunrise ${F.weather.sunrise} · sunset ${F.weather.sunset}`, F.weather.uv != null ? `☀️ UV ${F.weather.uv}${F.weather.rain != null ? ` · ${F.weather.rain}% rain` : ""}` : ""].filter(Boolean).join("\n") : (W.weather || "");
  const woo = W.mindful ? `Mindful moment\n📜 “${String(W.mindful.quote || "").replace(/^["“]|["”]$/g, "")}” · ${W.mindful.source || ""}\n✍️ ${W.mindful.reflection || ""}` : "";
  const props: any = {
    Name: { title: [{ text: { content: new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }) } }] },
    Date: { date: { start: date } },
    Vibe: { rich_text: rich(String(W.vibe || "")) },
    Forecast: { rich_text: [...rich(forecast.split("\n")[0], true), ...rich("\n" + forecast.split("\n").slice(1).join("\n"))] },
    Weather: { rich_text: rich(wx) }, Sports: { rich_text: rich(String(W.sports || "")) }, World: { rich_text: rich([W.world, W.buzz ? `\n🍿 ${W.buzz}` : ""].filter(Boolean).join("\n")) },
    Woo: { rich_text: rich(woo) }, Mantra: { rich_text: rich(String(W.mindful?.word || "")) },
    "Top 3": { rich_text: rich((F.top3 || []).map((t: string, i: number) => `${i + 1}. ${t}`).join("\n") || "none") },
    "Week Events": { rich_text: rich((F.week_events || []).join("\n")) }, High: { number: F.weather?.high ?? null }, Low: { number: F.weather?.low ?? null },
    Debug: { rich_text: rich(`vbrief v4 · work ${F.work_meetings_today ?? "?"}${F.work_error ? " (work calendar error)" : ""} · writer ${W.vibe ? "ok" : "missing"}`) },
  };
  const existing = await notion(`/databases/${V.log}/query`, { method: "POST", body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, page_size: 1 }) });
  const row = existing.results?.[0];
  if (row) await notion(`/pages/${row.id}`, { method: "PATCH", body: JSON.stringify({ properties: props }) });
  else await notion(`/pages`, { method: "POST", body: JSON.stringify({ parent: { database_id: V.log }, properties: props }) });
  return { ok: true, date, row: row ? "updated" : "created", index: await rebuildIndex(), writer: W.vibe ? "ok" : "missing" };
}
// v4: the shelf, same shape as zone-index v15's books: [...]
const lines = (raw: string) => raw.split(/\r?\n+/).map((x) => x.trim()).filter(Boolean);
async function books(): Promise<any[]> {
  const out: any[] = []; let cursor: string | undefined;
  try {
    for (let page = 0; page < 3; page++) {
      const j = await notion(`/databases/${V.books}/query`, { method: "POST", body: JSON.stringify({ sorts: [{ timestamp: "last_edited_time", direction: "descending" }], page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) });
      for (const p of j.results || []) { const pr = p.properties || {}; const t = safe(text(pr.Title).trim().slice(0, 120)); if (!t) continue;
        const x: any = { i: String(p.id || "").replace(/-/g, ""), t, s: pr.Status?.select?.name || "Next" };
        const a = safe(text(pr.Author).trim().slice(0, 80)); if (a) x.a = a;
        const who = pr.Who?.select?.name || ""; if (who) x.who = who; const fmt = pr.Format?.select?.name || ""; if (fmt) x.fmt = fmt;
        if (typeof pr.Progress?.number === "number") x.p = pr.Progress.number; if (typeof pr.Rating?.number === "number") x.r = pr.Rating.number;
        const st = (pr.Started?.date?.start || "").slice(0, 10); if (st) x.st = st; const fn = (pr.Finished?.date?.start || "").slice(0, 10); if (fn) x.fn = fn; const lr = (pr["Last Read"]?.date?.start || "").slice(0, 10); if (lr) x.lr = lr;
        const n = lines(text(pr.Nights)).slice(-21).map((o) => safe(o.slice(0, 60))); if (n.length) x.n = n;
        const nt = lines(text(pr.Notes)).slice(-12).map((o) => safe(o.slice(0, 240))); if (nt.length) x.nt = nt;
        const cv = String(pr.Cover?.url || "").trim(); if (cv) x.cv = cv; const ol = text(pr.OLID).trim(); if (ol) x.ol = safe(ol.slice(0, 40));
        if (pr.Household?.checkbox) x.hh = 1; if (pr.Club?.checkbox) x.cb = 1; const v = safe(text(pr.Votes).trim().slice(0, 80)); if (v) x.v = v;
        out.push(x); }
      if (!j.has_more) break; cursor = j.next_cursor;
    }
  } catch { /* the index is built without books */ }
  return out;
}
// her Zone Index: the same shape zone-index builds for Claire ({ at, rows: [{ d, id }], list: [...], books: [...] })
async function rebuildIndex() {
  const log = await notion(`/databases/${V.log}/query`, { method: "POST", body: JSON.stringify({ sorts: [{ property: "Date", direction: "descending" }], page_size: 21 }) });
  const since = addDays(parts(new Date()).date, -14);
  const list = await notion(`/databases/${V.list}/query`, { method: "POST", body: JSON.stringify({ filter: { or: [{ property: "Status", select: { equals: "Open" } }, { property: "Status", select: { equals: "Someday" } }, { property: "Done On", date: { on_or_after: since } }] }, page_size: 100 }) });
  const rows = (log.results || []).map((r: any) => ({ d: String(r.properties?.Date?.date?.start || "").slice(0, 10), id: r.id.replace(/-/g, "") })).filter((r: any) => r.d);
  const items = (list.results || []).map((r: any) => { const p = r.properties || {}; const x: any = { id: r.id.replace(/-/g, ""), n: safe(text(p.Name)), k: p.Kind?.select?.name || "To-do", a: p.Area?.select?.name || "", s: p.Status?.select?.name || "Open",
    due: String(p.Due?.date?.start || "").slice(0, 10), star: !!p.Star?.checkbox, c: r.created_time || "", done: String(p["Done On"]?.date?.start || "").slice(0, 10), src: p.Source?.select?.name || "" };
    const f = String(p.Focus?.date?.start || "").slice(0, 10); if (f) x.f = f; return x; }).filter((x: any) => x.n);
  const bks = await books();
  const payload: any = { at: new Date().toISOString(), rows, list: items }; if (bks.length) payload.books = bks;
  const value = JSON.stringify(payload); // names are quote-safe, so no backslashes (the dashboard strips them)
  await notion(`/pages/${V.index}`, { method: "PATCH", body: JSON.stringify({ properties: { Value: { rich_text: rich(value) } } }) });
  return { rows: rows.length, items: items.length, books: bks.length };
}

if (import.meta.main) Deno.serve(async (req) => {
  try {
    const { data } = await sb().from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!data?.value || req.headers.get("x-zone-key") !== data.value) return json({ error: "not allowed" }, 401);
    const part = new URL(req.url).searchParams.get("part");
    const body: any = await req.json().catch(() => ({}));
    if (part === "facts") return json(await facts(body, data.value));
    if (part === "publish") return json(await publish(body));
    if (part === "index") return json(await rebuildIndex());
    return json({ error: "part must be facts, publish or index" }, 400);
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
