// zone-settings: reads Claire's Zone Settings rows (from Notion) and turns them into what the morning run needs.
//   POST ?part=parse {rows}       -> teams, podcasts, news interests, habits, the Mindful Moment pathway, and the Notion page id of each row
//                                    (Oct 15: also syncs the "Time Off" row into the zone_time_off table that zone-facts reads)
//   POST ?part=pods  {settings}   -> new episodes from the last 48 hours (computed here, not by the writer), duplicate shows removed, plus a check note
//   POST ?part=feedback {rows}    -> the last week of section thumbs, summarized for the writers
//   POST ?part=watchdog           -> did this morning's runs finish? problems + a title and text for an alert
//   POST ?part=camp {personal,fam} -> the next 5 weekends rated light / busy / packed / away, for Birdie's camp planning
//   POST ?part=dateslots {personal,fam} -> the next Date Night plus open weekend evenings, with each night's forecast
//   POST ?part=dayoff {time_off_text, personal, fam, date?} -> is today / tomorrow a day off? (Oct 16, for the 4pm Day Wrap)
//                                    Reads the Time Off setting as it is right now, so a day off added on the dashboard today counts
//                                    (zone_time_off is only synced in the morning). Today also counts an all-day personal or Fam
//                                    event named like Vacation / PTO / OOO / Day off / Holiday / Sick day / Rest day / Time off.
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const lines = (t: string) => str(t).split(/\n+/).map((x) => x.trim()).filter(Boolean);

export const LEAGUES: Record<string, { sport: string; league: string }> = {
  "wnba": { sport: "basketball", league: "wnba" }, "nba": { sport: "basketball", league: "nba" },
  "nfl": { sport: "football", league: "nfl" }, "college football": { sport: "football", league: "college-football" },
  "men's college basketball": { sport: "basketball", league: "mens-college-basketball" }, "women's college basketball": { sport: "basketball", league: "womens-college-basketball" },
  "mlb": { sport: "baseball", league: "mlb" }, "nhl": { sport: "hockey", league: "nhl" },
  "nwsl": { sport: "soccer", league: "usa.nwsl" }, "mls": { sport: "soccer", league: "usa.1" }, "premier league": { sport: "soccer", league: "eng.1" },
};
const ALIAS: Record<string, string> = { "ncaaf": "college football", "sec": "college football", "cfb": "college football", "epl": "premier league", "ncaab": "men's college basketball", "ncaaw": "women's college basketball" };
const DEFAULTS = {
  Teams: "WNBA · Dallas Wings\nWNBA · Washington Mystics\nNWSL · Houston Dash\nInternational · USWNT\nNFL · New Orleans Saints\nCollege football · Texas Longhorns",
  Podcasts: "My Favorite Murder · 1074507850\nHard Fork · 1528594034\nThe Daily · 1200361736\nThe Headlines · 1758855019\nRadio Rental · 1483289230\nHidden Brain · 1028908750\nLife Kit · 1461493560\nMorbid · 1379959217\nUncanny · 1589938734",
  News: "More: AI and tech\nMore: Austin and Texas", Habits: "", Pathway: "Four traditions",
};
const textOf = (p: any) => (p?.title || p?.rich_text || []).map((t: any) => str(t?.plain_text ?? t?.text?.content)).join("");

export function parseSettings(rows: any[]) {
  const got: Record<string, { value: string; id: string }> = {};
  for (const r of Array.isArray(rows) ? rows : []) { const k = textOf(r?.properties?.Setting).trim(); if (k) got[k] = { value: textOf(r?.properties?.Value), id: str(r?.id) }; }
  const val = (k: keyof typeof DEFAULTS) => (got[k] ? got[k].value : DEFAULTS[k]);
  const teams = lines(val("Teams")).map((l) => { const [a, ...b] = l.split(/\s*·\s*/); const name = b.join(" · ").trim(); const league = (name ? a : "").trim(); const key = ALIAS[league.toLowerCase()] || league.toLowerCase(); return { league, name: name || a.trim(), verified: !!LEAGUES[key], key }; });
  const podcasts = lines(val("Podcasts")).map((l) => { const m = l.match(/^(.*?)(?:\s*·\s*(\d{6,}))?$/); return { name: (m?.[1] || l).trim(), id: m?.[2] || "" }; });
  const news = lines(val("News")); const more = news.filter((l) => /^more:/i.test(l)).map((l) => l.replace(/^more:\s*/i, "")); const less = news.filter((l) => /^less:/i.test(l)).map((l) => l.replace(/^less:\s*/i, ""));
  const habits = lines(val("Habits"));
  const pw = str(val("Pathway")).trim(); const pm = pw.match(/^(Letting Go)\s*·\s*(\d{4}-\d{2}-\d{2})/i);
  const pathway = pm ? { name: "Letting Go", start: pm[2] } : { name: "Four traditions", start: "" };
  // a show listed twice by the same name only needs one lookup
  const seenNames = new Set<string>(); const uniquePods = podcasts.filter((p) => { const k = (p.id || p.name).toLowerCase(); if (seenNames.has(k)) return false; seenNames.add(k); return true; });
  return {
    teams, podcasts: uniquePods, habits, pathway, news_more: more, news_less: less,
    teams_text: teams.map((t) => `${t.name} (${t.league || "team"})${t.verified ? "" : " · research its schedule and results yourself"}`).join("\n") || "none",
    podcast_names: [...new Set(uniquePods.map((p) => p.name))].join(", ") || "none",
    news_text: [more.length ? `Lean into: ${more.join("; ")}.` : "", less.length ? `Skip or keep very light: ${less.join("; ")}.` : ""].filter(Boolean).join(" ") || "No special preferences.",
    rows: Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.id])),
    time_off_text: got["Time Off"] ? got["Time Off"].value : null,
  };
}

// Time Off lines (written by the dashboard):
//   "2026-10-16 · Rest day · rest"   or   "2026-10-23 to 2026-10-27 · Vacation · vacation · New Orleans, LA"
// kind is off, rest, or vacation; the place is optional (for travel weather later)
export function parseTimeOff(text: string) {
  const out: { start_date: string; end_date: string; label: string; kind: string; place: string | null }[] = [];
  for (const l of lines(text)) {
    const m = l.match(/^(\d{4}-\d{2}-\d{2})(?:\s*(?:to|–|—)\s*(\d{4}-\d{2}-\d{2}))?\s*(?:·\s*(.*))?$/i);
    if (!m) continue;
    let [a, b] = [m[1], m[2] || m[1]]; if (b < a) [a, b] = [b, a];
    const bits = str(m[3]).split(/\s*·\s*/).map((x) => x.trim()).filter(Boolean);
    const label = bits[0] || "Day off";
    const k = (bits[1] || "").toLowerCase();
    const kind = ["off", "rest", "vacation"].includes(k) ? k : /rest|sick|recover/i.test(label) ? "rest" : /vacation|trip|travel/i.test(label) ? "vacation" : "off";
    out.push({ start_date: a, end_date: b, label: label.slice(0, 80), kind, place: bits.slice(2).join(", ").slice(0, 120) || null });
  }
  return out.slice(0, 60);
}
// replace every Notion-sourced row with what the Time Off setting says now (rows added by hand are left alone)
async function syncTimeOff(text: string | null) {
  if (text === null) return { synced: false, reason: "no Time Off row in Zone Settings" };
  const { createClient } = await import("npm:@supabase/supabase-js@2");
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const rows = parseTimeOff(text).map((r) => ({ ...r, source: "notion" }));
  const del = await sb.from("zone_time_off").delete().eq("source", "notion");
  if (del.error) return { synced: false, reason: del.error.message };
  if (rows.length) { const ins = await sb.from("zone_time_off").insert(rows); if (ins.error) return { synced: false, reason: ins.error.message }; }
  return { synced: true, entries: rows.length };
}

async function get(url: string) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
  try { const r = await fetch(url, { signal: ctl.signal }); return r.ok ? await r.json() : null; } catch { return null; } finally { clearTimeout(t); }
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const flat = (s: unknown) => str(s).replace(/\s+/g, " ").trim();
const whenCT = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }).replace(",", "");
// The writer used to judge "released in the last 2 days" from raw timestamps and sometimes got it wrong.
// Now code decides: one entry per show (matched by Apple's show id), and a ready-made list of episodes from the last 48 hours.
async function pods(list: { name: string; id: string }[], nowMs = Date.now()) {
  const missing: string[] = []; const found: string[] = [];
  const res = await Promise.all(list.slice(0, 20).map(async (p) => {
    let id = p.id, title = p.name;
    if (!id) {
      const s = await get(`https://itunes.apple.com/search?media=podcast&entity=podcast&limit=5&term=${encodeURIComponent(p.name)}`);
      const rs = (s?.results || []) as any[];
      const best = rs.find((r) => norm(r.collectionName) === norm(p.name)) || rs.find((r) => norm(r.collectionName).includes(norm(p.name)));
      if (!best) { missing.push(p.name); return null; }
      id = String(best.collectionId); title = best.collectionName; found.push(`${p.name} → ${best.collectionName} (${best.artistName})`);
    }
    return { id, title, name: p.name };
  }));
  const seen = new Set<string>(); const shows = res.filter((x): x is { id: string; title: string; name: string } => !!x && !seen.has(x.id) && !!seen.add(x.id));
  const dupes = res.filter(Boolean).length - shows.length;
  const fresh: { t: number; line: string }[] = []; const latest: string[] = [];
  await Promise.all(shows.map(async (s) => {
    let d = await get(`https://itunes.apple.com/lookup?id=${s.id}&media=podcast&entity=podcastEpisode&limit=3`);
    if (!d) d = await get(`https://itunes.apple.com/lookup?id=${s.id}&media=podcast&entity=podcastEpisode&limit=3`);
    const eps = ((d?.results || []) as any[]).filter((r) => r.wrapperType === "podcastEpisode");
    if (!eps.length) { missing.push(s.name); return; }
    const show = ((d?.results || []).find((r: any) => r.wrapperType === "track")?.collectionName) || s.title;
    for (const e of eps) { const t = Date.parse(e.releaseDate); if (t <= nowMs && nowMs - t <= 48 * 3600e3) fresh.push({ t, line: `${show} · ${flat(e.trackName)} · ${Math.round((e.trackTimeMillis || 0) / 60000)}m · released ${whenCT(e.releaseDate)} · ${flat(e.description).slice(0, 220)}` }); }
    latest.push(`${show}: latest is ${flat(eps[0].trackName)} (${whenCT(eps[0].releaseDate)})`);
  }));
  fresh.sort((a, b) => b.t - a.t);
  const text = [fresh.length ? `NEW IN THE LAST 48 HOURS (computed by code from Apple Podcasts, newest first; these are the episodes to list as new):\n${fresh.map((f) => f.line).join("\n")}` : "NEW IN THE LAST 48 HOURS: none (computed by code)", "", `LATEST PER SHOW, for context only (not new unless listed above):\n${latest.join("\n")}`].join("\n");
  const check = [missing.length ? `Couldn't find: ${missing.join(", ")}` : "All shows found", found.length ? `Found by name: ${found.join("; ")}` : "", dupes ? `${dupes} duplicate${dupes === 1 ? "" : "s"} skipped` : "", `${fresh.length} new in the last 48h`].filter(Boolean).join(" · ");
  return { text, check, fresh: fresh.length };
}

const SECTION_NAMES: Record<string, string> = { sports: "Sports", world: "The world", episodes: "Episodes", mindful: "Mindful Moment", inbox: "Inbox rundown" };
export function feedbackSummary(rows: any[]) {
  const by: Record<string, { up: number; down: number; notes: string[] }> = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    const d = str(r?.properties?.Date?.date?.start || "");
    const day = d ? new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }) : "";
    for (const l of lines(textOf(r?.properties?.Feedback))) {
      const [k, v, ...n] = l.split("|").map((x) => x.trim()); if (!k || !v) continue;
      const s = by[k] || (by[k] = { up: 0, down: 0, notes: [] });
      if (v === "up") s.up++; else if (v === "down") { s.down++; const note = n.join(" ").trim(); if (note) s.notes.push(`${day}: ${note.slice(0, 160)}`); }
    }
  }
  const out = Object.entries(by).map(([k, s]) => `${SECTION_NAMES[k] || k}: ${s.up} liked, ${s.down} missed${s.notes.length ? ` (${s.notes.join("; ")})` : ""}`);
  return { text: out.length ? out.join("\n") : "No feedback this week." };
}

const FEED = "REDACTED_FEED_FOLDER";
export async function watchdog(force = false) {
  const { createClient } = await import("npm:@supabase/supabase-js@2");
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const problems: string[] = []; const short: string[] = [];
  const { data: runs } = await sb.from("zone_v2_runs").select("notes").eq("run_date", today).order("id", { ascending: false }).limit(1);
  const notes = str(runs?.[0]?.notes);
  if (!runs?.length) { problems.push("The 4:30am brief didn't finish (no run was logged), so the dashboard is probably showing yesterday."); short.push("brief didn't run"); }
  else {
    const code = (k: string) => (notes.match(new RegExp(`${k} (\\d{3})`)) || [])[1];
    if (code("facts") && code("facts") !== "200") { problems.push(`The schedule step failed (status ${code("facts")}), so Your Day may be off.`); short.push("schedule step failed"); }
    if (code("publish") && code("publish") !== "200") { problems.push(`Publishing to Notion failed (status ${code("publish")}).`); short.push("Notion publish failed"); }
    if (code("radio") && !/^20[02]$/.test(code("radio")!)) { problems.push(`Zone Radio didn't start (status ${code("radio")}).`); short.push("Zone Radio didn't start"); }
  }
  try {
    const { data: idx } = await sb.storage.from("zone-radio").download(`${FEED}/episodes.json`);
    const eps = idx ? JSON.parse(await idx.text()) : [];
    if (!eps.some((e: any) => e.date === today) && !short.includes("Zone Radio didn't start")) { problems.push("Today's Zone Radio episode isn't in the podcast feed yet. You can rerun it from the Zone Radio remake scenario in Make."); short.push("no Zone Radio episode"); }
  } catch { problems.push("Couldn't check the Zone Radio feed."); short.push("Radio feed unchecked"); }
  const { data: inbox } = await sb.from("zone_inbox").select("id").eq("run_date", today).eq("account", "_triage").limit(1);
  if (!inbox?.length) { problems.push("The 4:20am Inbox Rundown didn't run."); short.push("no Inbox Rundown"); }
  const test = force && !problems.length;
  const title = test ? "✅ The Zone: test alert (all clear, you can delete this)" : problems.length ? `⚠️ The Zone: ${short.join(", ")}` : "";
  const text = test ? "This is a test of The Zone's morning check. Everything ran fine today." : problems.length ? ["The Zone's 5:25am check found:", ...problems.map((p) => `• ${p}`), "", "Everything else ran as usual. Say \"check\" to Claude to dig in."].join("\n") : "";
  return { date: today, ok: problems.length === 0, count: test ? 1 : problems.length, problems, title, text };
}

const TZ = "America/Chicago";
const ctParts = (d: Date) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }; };
const addD = (iso: string, n: number) => { const t = new Date(iso + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const ROUTINE = /birdie|walk|trash|skincare|labubu|weekly check-?in|prep block|\$\$|payday/i;
const AWAY = /\b(flight|fly|flying|airport|hotel|trip|travel|vacation|out of town|wedding|camping|getaway|airbnb|road trip|retreat|lake house|beach)\b/i;
const GAME = /[🏈🤘🏀⚽⚾🏒]|\b(vs\.?|@)\s/u; const IN_PERSON = /\b(tickets?|stadium|tailgate|tailgating|at the game|section \d+)\b/i;
const ckey = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
export function campOutlook(personal: any[], fam: any[], today: string) {
  const dow = new Date(today + "T12:00:00Z").getUTCDay(); const firstSat = addD(today, (6 - dow + 7) % 7);
  const evs: any[] = []; const seen = new Set<string>();
  for (const list of [personal, fam]) for (const ev of (Array.isArray(list) ? list : [])) {
    const name = str(ev?.summary).trim(); if (!name || ROUTINE.test(name)) continue;
    if (GAME.test(name) && !IN_PERSON.test(name)) continue;
    if (ev?.start?.date && !ev?.start?.dateTime) { const k = `${ev.start.date}|ad|${name}`; if (seen.has(k)) continue; seen.add(k); evs.push({ s: ev.start.date, sm: 0, e: addD(str(ev.end?.date || ev.start.date), -1), em: 1439, allDay: true, name }); continue; }
    const a = ctParts(new Date(ev.start.dateTime)), b = ctParts(new Date(ev.end?.dateTime || ev.start.dateTime)); const k = `${a.date}|${a.min}|${name}`; if (seen.has(k)) continue; seen.add(k);
    evs.push({ s: a.date, sm: a.min, e: b.date, em: b.min, allDay: false, name });
  }
  const weekends = Array.from({ length: 5 }, (_, w) => { const sat = addD(firstSat, w * 7); return { sat, fri: addD(sat, -1), sun: addD(sat, 1) }; });
  const inWin = (x: any, W: any) => (x.allDay ? x.s <= W.sun && x.e >= W.fri : ((x.s === W.fri && x.em > 17 * 60) || x.s === W.sat || x.s === W.sun));
  const freq: Record<string, number> = {}; for (const W of weekends) { const names = new Set(evs.filter((x) => inWin(x, W)).map((x) => ckey(x.name))); names.forEach((n) => freq[n] = (freq[n] || 0) + 1); }
  const routine = new Set(Object.keys(freq).filter((n) => freq[n] >= 3));
  const out: string[] = [];
  for (const W of weekends) {
    const list = evs.filter((x) => inWin(x, W) && !routine.has(ckey(x.name)));
    const hours = list.filter((x) => !x.allDay).reduce((n, x) => n + Math.max(0.5, ((x.e === x.s ? x.em : 1440) - x.sm) / 60), 0);
    const away = list.some((x) => AWAY.test(x.name)) || list.some((x) => x.allDay && x.s <= W.sat && x.e >= W.sun);
    const level = away ? "away" : hours >= 5 || list.length >= 3 ? "packed" : list.length >= 2 ? "busy" : "light";
    out.push(`${W.sat}|${level}|${[...new Set(list.map((x) => x.name))].slice(0, 4).join("; ").replace(/\|/g, "/")}`);
  }
  const updated = new Date().toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
  return { text: out.join("\n"), updated, routine: [...routine] };
}

const hmF = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; const h12 = ((h + 11) % 12) + 1; return mm ? `${h12}:${String(mm).padStart(2, "0")}` : `${h12}`; };
const apF = (m: number) => (Math.floor(m / 60) % 24 < 12 ? "am" : "pm");
const rangeF = (s: number, e: number) => (apF(s) === apF(e) ? `${hmF(s)}-${hmF(e)}${apF(e)}` : `${hmF(s)}${apF(s)}-${hmF(e)}${apF(e)}`);
const DOWN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export async function dateSlots(personal: any[], fam: any[], today: string) {
  const w = await get("https://api.open-meteo.com/v1/forecast?latitude=30.22&longitude=-97.78&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=fahrenheit&timezone=America%2FChicago&forecast_days=16");
  const daily = w?.daily || {};
  const evs: any[] = [];
  for (const list of [personal, fam]) for (const ev of (Array.isArray(list) ? list : [])) {
    const name = str(ev?.summary).trim(); if (!name) continue;
    if (ev?.start?.date && !ev?.start?.dateTime) { evs.push({ s: ev.start.date, sm: 0, e: addD(str(ev.end?.date || ev.start.date), -1), em: 1439, allDay: true, name }); continue; }
    const a = ctParts(new Date(ev.start.dateTime)), b = ctParts(new Date(ev.end?.dateTime || ev.start.dateTime));
    evs.push({ s: a.date, sm: a.min, e: b.date, em: b.date === a.date ? b.min : 1439, allDay: false, name });
  }
  const wx = (d: string) => { const i = (daily.time || []).indexOf(d); if (i < 0) return "forecast not out yet"; return `high ${Math.round(daily.temperature_2m_max[i])}°, low ${Math.round(daily.temperature_2m_min[i])}°, ${daily.precipitation_probability_max?.[i] ?? 0}% rain`; };
  const slots: string[] = [];
  const dn = evs.filter((x) => /date night/i.test(x.name) && !x.allDay && x.s >= today).sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : a.sm - b.sm))[0];
  if (dn) slots.push(`${dn.s} · ${DOWN[new Date(dn.s + "T12:00:00Z").getUTCDay()]} · ${rangeF(dn.sm, dn.em)} · Date Night (on the calendar) · ${wx(dn.s)}`);
  for (let i = 0; i <= 9 && slots.length < 3; i++) {
    const d = addD(today, i); const dow = new Date(d + "T12:00:00Z").getUTCDay(); if (dow !== 0 && dow !== 6) continue; if (dn && d === dn.s) continue;
    const busy = evs.some((x) => !ROUTINE.test(x.name) && (x.allDay ? x.s <= d && x.e >= d : x.s === d && x.em > 17 * 60));
    if (!busy) slots.push(`${d} · ${DOWN[dow]} · evening · open evening · ${wx(d)}`);
  }
  return { slots_text: slots.join("\n") || "none", count: slots.length };
}

// is today / tomorrow a day off? Same rules as zone-facts: the Time Off list, or (today only) an all-day personal/Fam event
const OFF_EVENT = /\b(vacation|pto|ooo|out of office|day off|holiday|sick day|rest day|time off)\b/i;
const kindWord = (k: string | null) => (k === "rest" ? "rest day" : k === "vacation" ? "vacation day" : "day off");
export function dayOff(text: string | null, today: string, events: any[]) {
  const list = parseTimeOff(text || "");
  const onList = (d: string) => list.find((r) => r.start_date <= d && r.end_date >= d) || null;
  const tomorrow = addD(today, 1);
  const t = onList(today), m = onList(tomorrow);
  let cal = "";
  if (!t) for (const ev of (Array.isArray(events) ? events : [])) {
    const name = str(ev?.summary).trim(), s = str(ev?.start?.date), e = str(ev?.end?.date);
    if (!s || ev?.start?.dateTime || !OFF_EVENT.test(name)) continue;
    if (s <= today && (e ? addD(e, -1) >= today : s === today)) { cal = name; break; }
  }
  const todayKind = t ? t.kind : cal ? (/sick|rest/i.test(cal) ? "rest" : /vacation/i.test(cal) ? "vacation" : "off") : null;
  const todayLabel = t ? t.label : cal || null;
  return {
    date: today, today_off: t || cal ? "yes" : "no", today_kind: todayKind, today_label: todayLabel, today_place: t?.place ?? null, today_source: t ? "time off list" : cal ? "calendar" : null,
    today_text: t || cal ? `a ${kindWord(todayKind)} for her (${todayLabel}${t?.place ? `, in ${t.place}` : ""}), not a workday` : "a normal workday",
    tomorrow, tomorrow_off: m ? "yes" : "no", tomorrow_kind: m?.kind ?? null, tomorrow_label: m?.label ?? null,
    entries: list.length,
  };
}

Deno.serve(async (req) => {
  try {
    const url = new URL(req.url); const part = url.searchParams.get("part") || "parse";
    const body: any = await req.json().catch(() => ({}));
    const todayCT = str(body.date) || new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    if (part === "parse") {
      const s = parseSettings(body.rows);
      let time_off: unknown = null;
      try { time_off = await syncTimeOff(s.time_off_text); } catch (e) { time_off = { synced: false, reason: String((e as Error).message || e) }; }
      return json({ ...s, time_off });
    }
    if (part === "pods") { const s = body.settings?.podcasts ? body.settings : parseSettings(body.rows); const at = Number(url.searchParams.get("at")) || Date.now(); return json(await pods(s.podcasts, at)); }
    if (part === "feedback") return json(feedbackSummary(body.rows));
    if (part === "watchdog") return json(await watchdog(url.searchParams.get("test") === "1"));
    if (part === "camp") return json(campOutlook(body.personal, body.fam, todayCT));
    if (part === "dateslots") return json(await dateSlots(body.personal, body.fam, todayCT));
    if (part === "dayoff") return json(dayOff(typeof body.time_off_text === "string" ? body.time_off_text : null, todayCT, [...(Array.isArray(body.personal) ? body.personal : []), ...(Array.isArray(body.fam) ? body.fam : [])]));
    return json({ error: "unknown part" }, 400);
  } catch (e) {
    console.error(`zone-settings error: ${String((e as Error).message || e)}`);
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
