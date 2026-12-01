// zone-brief v26 (Nov 21, long runs rebuild, Phase 2): Claire's research can run as zone-ai background jobs, behind a switch that is OFF
// by default (zone_config research_jobs = on, or jobs: true in the body). The jobs path lives in jobs.ts (?part=research in jobs mode,
// and the new ?part=research-finish that zone-ai calls back). With the switch off, research below runs exactly as v25 did. Deep mode
// (research_deep = on, or deep: true) and pinned prompt versions (research_versions JSON, or versions: {...}) are read here and passed on.
// zone-brief v25 (Nov 20): time marks run from the start of the request, not the worker's boot (Pro reuses old workers); see until() below and index.ts.
// zone-brief v24 (Nov 19): every call to another Zone function has a time limit (see call()); a researcher still running when the worker is
// 112s old is left behind so research can save what it has (see cut()). v23 (Nov 19): Notion reads get a 12s limit and one retry (see notion()); research stores its calendar input as stage "input" and
// accepts { resume: true } so zone-watchdog can rerun it. v21 (Nov 16): research.watch (one show or movie pick, never repeated) goes to the writer; the radio gets Look ahead lists and that pick.
// zone-brief v18 (Nov 13: ai() sends budget_ms and leaves retrying to zone-ai 3 when it answers final: true; research holds its answer until the worker is 80s old so write gets a fresh one, see index.ts; v17 Nov 12: a work-calendar event of four hours or more is a backdrop, not a meeting, see research; v16 Nov 2: ai() retries once after 4s when zone-ai fails; v15 Nov 2: the planner gets SIZE AND ENERGY for the picked tasks from zone-list 11, so Deep work lands in a clear block before 2pm when the day allows; v10 Oct 27: splitScript — the radio title and description are the first two non-empty lines, see the bottom; v9: the radio stage also passes today's recovery reading, GITA/RECOVERY ALREADY AIRED flags and her project why-lines, see part radio; v8: the Spoilers setting — games she marked Watching later / No spoilers in the app — goes to the writer, the radio and the
// fact-check as SCORES TO KEEP QUIET; v7: Gita self-heal, Work Week field; v6: not-attending slots skip named meetings, safe radio titles; v5: named work meetings from her Procore calendar; v4: Gita day number set by code): Claire's morning on the engine. Stages (each its own call from Make, each stored in zone_brief_runs):
// v14 (Oct 31): BIRDIE (at camp or none, from zone_config birdie_away) goes to the writer and the radio; while she's away the write stage returns move: null so Make leaves her walk alone.
//   ?part=research {person:"claire", personal, fam, busy, dry?}  -> yesterday's row, list, settings, feedback, planner, the four researchers
//                                                                   (in parallel), sky, weather, podcasts, owners, facts, gita, recs
//   ?part=write    {person, dry?}  -> the writer (publish_brief tool) -> zone-publish page -> Notion row (create/patch) -> gita attach
//                                     returns { row_id, move, actions_text } so Make can move the walk and patch Zone Actions
//   ?part=radio    {person, dry?}  -> radio script -> fact-check -> zone-radio
//   ?part=finish   {person, moved?: bool, radio_status?, dry?} -> zone_v2_runs, Teams/Podcasts checks, index rebuild, returns events to import
export const TZ = "America/Chicago";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im16b2ZtcGJrbXducGFidHdoeXRrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA0NDIyMjAsImV4cCI6MjEwNjAxODIyMH0.7Kw-nrbDeOAfII9AfqDuaeLeLAaj39OGOBmnAfj0538";
export const C = { log: "0d6ef44532cf82be900981656f36aaa5", list: "5cb2de36bcc44b5c805e17857a584a26", settings: "0dedda3c14784c82a33fe1c886e10acc", index: "3f4ef445-32cf-81e8-81d7-f26e66698eb6", inbox: "3e6ef445-32cf-8133-807b-f41f4f0cf851", teams: "3ecef445-32cf-814f-ba26-ca32c2753c83", pods: "3ecef445-32cf-8141-8a0a-ca49032829fb" };
export const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
export const addD = (d: string, n: number) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const longDate = () => new Date().toLocaleDateString("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric", year: "numeric" });
const stamp = () => new Date().toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }).replace(",", "");
export const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));
export const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("").trim();
let KEY = "", NK = "";
const BOOT = Date.now(); // v18: worker start (see index.ts)
const AI_UNTIL_MS = 135000, HOLD_UNTIL_MS = 80000; // v18: zone-ai may retry until the worker is 135s old; research answers no earlier than 80s
const NH = () => ({ Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" });
// v23 (Nov 19): a read (GET, or a database query) gets 12 seconds and one more try. On Nov 19 one Notion read at the top of research took
// about 131 seconds with no limit and the worker was killed at 150s with nothing saved. Writes (PATCH a page, create a page) are left
// alone: no time limit, never sent twice, so a slow create can't become two rows.
const NOTION_READ_MS = 12000;
export async function notion(path: string, init: RequestInit = {}) {
  const read = !init.method || init.method === "GET" || /\/query$/.test(path); let last: unknown;
  for (let i = 0; i < (read ? 2 : 1); i++) {
    try { const r = await fetch(`https://api.notion.com/v1${path}`, { ...init, headers: NH(), ...(read ? { signal: AbortSignal.timeout(NOTION_READ_MS) } : {}) }); const d = await r.json().catch(() => ({})); if (!r.ok) { const err: any = new Error(`notion ${path} ${r.status}: ${d?.message || ""}`); err.status = r.status; throw err; } return d; }
    catch (e: any) { last = e; const slow = e?.name === "TimeoutError" || e?.name === "AbortError"; if (slow) last = new Error(`notion ${path}: no answer in ${NOTION_READ_MS / 1000}s (try ${i + 1})`); if (!read || i === 1 || (!slow && e?.status && e.status < 500 && e.status !== 429)) break; await new Promise((r) => setTimeout(r, 1500)); }
  }
  throw last;
}
// v24 (Nov 19): no call to another Zone function waits forever. Each gets 60 seconds unless it asks for more (zone-ai, zone-gitawrite), and
// never longer than this worker has left before 144s, so the part can still answer and leave its failed- mark instead of being cut off
// without a trace at 150s. A call that runs out of time or can't connect comes back as { ok: false, status: 0 } with the reason as data;
// it does not throw, so every caller's existing "not ok" handling applies.
const CALL_MS = 60000, WORKER_END_MS = 144000;
// v25: REQ is when the request being served started (index.ts sets it through setClock); until(ms) is "ms into this request", never past
// the worker's own end on Pro (390s, same spacing kept). See the v25 note in index.ts.
let REQ = BOOT; const LIFE_MS = 390000;
export const until = (ms: number) => Math.min(REQ + ms, BOOT + LIFE_MS - (WORKER_END_MS - ms));
export function setClock(t: number) { REQ = t; }
export async function call(path: string, body: unknown, opts: { anon?: boolean; text?: boolean; get?: boolean; ms?: number } = {}) {
  const ms = Math.min(opts.ms ?? CALL_MS, Math.max(3000, until(WORKER_END_MS) - Date.now()));
  try {
    const r = await fetch(`${BASE}/${path}`, { method: opts.get ? "GET" : "POST", signal: AbortSignal.timeout(ms), headers: { "Content-Type": "application/json", ...(opts.anon ? { Authorization: `Bearer ${ANON}`, apikey: ANON } : { "x-zone-key": KEY }) }, ...(opts.get ? {} : { body: JSON.stringify(body) }) });
    const t = await r.text(); if (opts.text) return { ok: r.ok, data: t, status: r.status };
    try { return { ok: r.ok, data: JSON.parse(t), status: r.status }; } catch { return { ok: r.ok, data: t, status: r.status }; }
  } catch (e: any) { const fn = path.split("?")[0]; const slow = e?.name === "TimeoutError" || e?.name === "AbortError"; return { ok: false, data: (slow ? `no answer from ${fn} in ${Math.round(ms / 1000)}s` : `could not reach ${fn}: ${String(e?.message || e).slice(0, 80)}`) as any, status: 0 }; }
}
// v24: research's deadline. A researcher (or the planner) that has not answered when this worker is 112s old is left behind with its
// fallback, so the facts step and the save still fit before the limit and one slow search costs one section, not the whole morning.
const RESEARCH_UNTIL_MS = 112000, CUT = "left behind at the research deadline (112s into the request)";
const cut = (p: Promise<any>, fallback: any): Promise<any> => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), Math.max(0, until(RESEARCH_UNTIL_MS) - Date.now())))]);
async function ai(key: string, person: string, messages: any[], extra: Record<string, unknown> = {}) {
  let last = ""; // v16: one retry after 4s (the edge runtime 503s one of the parallel researchers now and then); v18: not when zone-ai answered final: true
  for (let i = 0; i < 2; i++) { const budget_ms = Math.max(1000, until(AI_UNTIL_MS) - Date.now()); const { ok, data } = await call("zone-ai", { key, person, messages, budget_ms, ...extra }, { ms: 150000 }); if (ok && data?.ok) return data as { text: string; json?: any; stop: string; in: number; out: number; searches: number; ms: number }; last = (data && typeof data === "object" && data.error) ? String(data.error) : `zone-ai ${typeof data === "string" ? data.slice(0, 60) : "failed"}`; if (data && typeof data === "object" && data.final) { last += ` (zone-ai gave up after ${data.tries} ${data.tries === 1 ? "try" : "tries"}: ${data.gave_up || "?"})`; break; } if (i === 0) await new Promise((r) => setTimeout(r, 4000)); }
  throw new Error(`${key}: ${last || "ai call failed"}`);
}
// v14: Birdie's "at camp" status for today, as a line for the writers ("none" when she's home)
export const BIRDIE_LABEL = "BIRDIE (the dog; none = she is home as usual):";
export async function birdieAway(sb: any, date: string): Promise<string> {
  try { const { data } = await sb.from("zone_config").select("value").eq("key", "birdie_away").maybeSingle(); const a = JSON.parse(data?.value || "null");
    if (a?.from && a?.until && a.from <= date && date <= a.until) return `Birdie is at camp (boarding) from ${a.from} to ${a.until}${a.until === date ? "; she comes home today" : ""}. She is not at home: leave out her walks, meals, walk weather and walk timing, and ignore any Birdie walk or adventure events on the calendar. Mention once, warmly and briefly, that she's at camp.`; } catch { /* home */ }
  return "none";
}
const BRIEF_TOOL = { name: "publish_brief", description: "Publish today's brief for The Zone. Call exactly once. Every field is a plain string at the top level of the input.", input_schema: { type: "object", properties: Object.fromEntries(["vibe", "mantra", "intention_word", "symbol", "reflection", "moon_phase", "forecast_headline", "weather_headline", "weather_body", "mindful_headline", "mindful_body", "sports_headline", "sports_body", "horizon_headline", "horizon_body", "rituals_headline", "rituals_body", "episodes_headline", "episodes_body", "world_headline", "world_body", "sunday_headline", "sunday_body"].map((k) => [k, { type: "string" }])), required: ["vibe", "mantra", "intention_word", "symbol", "reflection", "moon_phase", "forecast_headline", "weather_headline", "weather_body", "mindful_headline", "mindful_body", "sports_headline", "sports_body", "horizon_headline", "horizon_body", "rituals_headline", "rituals_body", "episodes_headline", "episodes_body", "world_headline", "world_body", "sunday_headline", "sunday_body"] } };
const SPOIL_LABEL = "SCORES TO KEEP QUIET (she is watching these games later; for each one never give the score, the result, who won or lost, or any detail that gives it away, today or yesterday; you may say the game was played and when; none = nothing to hide):";

export async function claire(part: string, body: any, dry: boolean, sb: any, log: string[]) {
  const person = "claire", date = today();
  // v26: the switch. jobs: true / false in the body wins; else zone_config research_jobs. Same for deep and the pinned versions.
  const cfg = async (k: string) => { try { const { data } = await sb.from("zone_config").select("value").eq("key", k).maybeSingle(); return String(data?.value ?? "").trim(); } catch { return ""; } };
  if (part === "research" && (body.jobs === true || (body.jobs !== false && (await cfg("research_jobs")) === "on"))) {
    const deep = body.deep === true || (body.deep !== false && (await cfg("research_deep")) === "on");
    let versions: Record<string, number> | null = body.versions && typeof body.versions === "object" ? body.versions : null;
    if (!versions) { try { const v = JSON.parse((await cfg("research_versions")) || "null"); versions = v && typeof v === "object" ? v : null; } catch { versions = null; } }
    return await researchStart(body, dry, sb, log, deep, versions);
  }
  if (part === "research-finish") { const fin = await researchFinish(dry, sb, log); return json({ ok: true, dry, person, date, state: fin.state, open: fin.open, job: body.job, job_ok: body.job_ok, log }); }
  const st = (s: string) => (dry ? `dry-${s}` : s);
  const save = async (stage: string, data: unknown) => { await sb.from("zone_brief_runs").upsert({ person, date, stage: st(stage), data, at: new Date().toISOString() }, { onConflict: "person,date,stage" }); };
  const load = async (stage: string) => { const { data } = await sb.from("zone_brief_runs").select("data").eq("person", person).eq("date", date).eq("stage", st(stage)).maybeSingle(); return data?.data; };
  const t0 = Date.now();

  if (part === "research") {
    // v23: the calendars Make sends are stored first (stage "input"), before anything that can stall, so zone-watchdog can run research
    // again without Make: { person, resume: true } reads them back. A resumed run does not hold its answer (no Make write call follows it).
    const resume = !!body.resume; let inp: any = body;
    if (resume) { const { data: stored } = await sb.from("zone_brief_runs").select("data").eq("person", person).eq("date", date).eq("stage", "input").maybeSingle(); inp = stored?.data; /* always the real row, also on a dry run */ if (!inp) throw new Error("research resume: no stored calendar input for today"); log.push(`resumed from the input stored at ${inp.at || "?"}`); }
    const personal = Array.isArray(inp.personal) ? inp.personal : [], famAll = Array.isArray(inp.fam) ? inp.fam : [], busy = Array.isArray(inp.busy) ? inp.busy : [];
    if (!resume && !dry && (Array.isArray(body.personal) || Array.isArray(body.fam) || Array.isArray(body.busy))) { try { await save("input", { at: new Date().toISOString(), personal, fam: famAll, busy }); } catch { log.push("input not stored"); } }
    // yesterday's row
    const y = (await notion(`/databases/${C.log}/query`, { method: "POST", body: JSON.stringify({ filter: { property: "Date", date: { equals: addD(date, -1) } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) })).results?.[0];
    const yp = y?.properties || {}; const Y = { tomorrow: txt(yp.Tomorrow) || "none", listened: txt(yp.Listened) || "none", labels: txt(yp["Block Labels"]) || "none", sports: txt(yp.Sports) || "none", mantra: txt(yp.Mantra) || "none" };
    // list, settings, feedback rows (parallel)
    const [listRows, setRows, fbRows] = await Promise.all([
      notion(`/databases/${C.list}/query`, { method: "POST", body: JSON.stringify({ filter: { and: [{ property: "Status", select: { equals: "Open" } }, { or: [{ property: "Kind", select: { equals: "To-do" } }, { property: "Kind", select: { equals: "Reminder" } }] }] }, page_size: 100 }) }).then((d) => d.results || []).catch((e) => { log.push(`list read failed, going on without it: ${String(e?.message || e).slice(0, 80)}`); return []; }),
      notion(`/databases/${C.settings}/query`, { method: "POST", body: JSON.stringify({ page_size: 40 }) }).then((d) => d.results || []).catch((e) => { log.push(`settings read failed, going on without it: ${String(e?.message || e).slice(0, 80)}`); return []; }),
      notion(`/databases/${C.log}/query`, { method: "POST", body: JSON.stringify({ filter: { and: [{ property: "Date", date: { on_or_after: addD(date, -7) } }, { property: "Feedback", rich_text: { is_not_empty: true } }] }, page_size: 10 }) }).then((d) => d.results || []).catch((e) => { log.push(`feedback read failed, going on without it: ${String(e?.message || e).slice(0, 80)}`); return []; }),
    ]);
    const [lst, settings, fb] = await Promise.all([call("zone-list", { date, top3: Y.tomorrow, rows: listRows }, { anon: true }), call("zone-settings?part=parse", { rows: setRows }, { anon: true }), call("zone-settings?part=feedback", { rows: fbRows }, { anon: true })]);
    const top3 = lst.ok && lst.data?.top3 ? lst.data.top3 : Y.tomorrow; const reminders = lst.ok && lst.data?.reminders ? lst.data.reminders : "none";
    const sizes = lst.ok && lst.data?.sizes ? lst.data.sizes : "none"; // v15: "name → est min, Energy" per picked task (zone-list 11)
    const S: any = settings.ok ? settings.data : {}; const teams = S.teams_text || "Dallas Wings (WNBA), Washington Mystics (WNBA), Houston Dash (NWSL), USWNT (International), New Orleans Saints (NFL), Texas Longhorns (College football)";
    const podNames = S.podcast_names || "My Favorite Murder, Hard Fork, The Daily, The Headlines, Radio Rental, Hidden Brain, Life Kit, Morbid, Uncanny"; const newsPref = S.news_text || "Lean into: AI and tech; Austin and Texas."; const feedback = fb.ok && fb.data?.text ? fb.data.text : "No feedback this week.";
    // v8: games she marked Watching later / No spoilers in the app (Zone Settings row "Spoilers": date|game or date|all), last 3 days
    let spoilers = "none"; try { const row = setRows.find((r: any) => txt(r.properties?.Setting) === "Spoilers"); const lines = txt(row?.properties?.Value).split(/\n+/).map((x: string) => x.trim()).filter((l: string) => l && l.slice(0, 10) >= addD(date, -3)); if (lines.length) spoilers = lines.map((l: string) => { const [d, ...rest] = l.split("|"); const g = rest.join("|"); return g === "all" ? `every game on ${d}` : `${g} (${d})`; }).join("; "); } catch { /* none */ }
    log.push(`inputs ok · list ${lst.status} · settings ${settings.status} · spoilers ${spoilers === "none" ? "none" : "listed"}${lst.ok && lst.data?.private_hidden ? ` · private hidden ${lst.data.private_hidden}` : ""}`);
    const dayLine = `Today is ${longDate()}.`;
    const dow = new Date(date + "T12:00:00Z").getUTCDay(); const fbSearches = [2, 3, 4].includes(dow) ? 3 : 5;
    // owners + facts inputs, researchers, sky, weather, pods: all in parallel
    // v21 (Nov 16): one zone-recs call, shared by the podcast pick and the new show/movie pick (research.watch)
    const recsP = call("zone-recs", { person, days: 30 }, { text: true }).then((rc) => `Earlier picks, newest first: ${rc.ok && rc.data.trim() ? rc.data.trim() : "none"}`).catch(() => "Earlier picks, newest first: none");
    const [own, planner, sports, football, pods, news, sky, wx, podsBlock, gita, watch] = await Promise.all([
      call("zone-owners", { person, fam: famAll }),
      cut(ai("planner.tasks", person, [`${dayLine} Claire lives in Austin, Texas.`, "CLAIRE'S TOP PRIORITY NOTES FOR TODAY:", top3, "SIZE AND ENERGY OF THOSE TASKS (from her List; reserve about the minutes given; Deep = needs a clear, uninterrupted block, place it before 2pm when the day allows, never split it across meetings; Light can sit between meetings or late in the day; none = no sizes known):", sizes], { search: 3 }).catch((e) => ({ text: "NONE", err: String(e.message) })), { text: "NONE", err: CUT }),
      cut(ai("research.sports", person, [`${dayLine} Gather today's research notes.`, "HER TEAMS:", teams, "YESTERDAY'S SPORTS SECTION (she already read this):", Y.sports, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days):", feedback], { search: 3 }).catch((e) => ({ text: "none", err: String(e.message) })), { text: "none", err: CUT }),
      cut(ai("research.football", person, [`${dayLine} Gather today's football research notes.`, "HER TEAMS:", teams, "YESTERDAY'S SPORTS SECTION (she already read this):", Y.sports, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days):", feedback], { search: fbSearches }).catch((e) => ({ text: "none", err: String(e.message) })), { text: "none", err: CUT }),
      (async () => { const recs = await recsP; const r = await cut(ai("research.pods", person, [`${dayLine} Find today's podcast recommendation.`, "SHOWS SHE ALREADY FOLLOWS (never recommend these):", podNames, "ALREADY LISTENED (never recommend these):", Y.listened, "ALREADY RECOMMENDED (never recommend any of these again):", recs, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days):", feedback], { search: 3 }).catch((e) => ({ text: "none", err: String(e.message) })), { text: "none", err: CUT }); return { ...r, recs }; })(),
      cut(ai("research.news", person, [`${dayLine} Gather today's news notes.`, "HER NEWS PREFERENCES:", newsPref, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days):", feedback], { search: 4 }).catch((e) => ({ text: "none", err: String(e.message) })), { text: "none", err: CUT }),
      call("zone-sky", { date }, { anon: true }),
      call("zone-weather?part=forecast&days=1", null, { get: true }),
      call("zone-settings?part=pods", { settings: S }, { anon: true }),
      call("zone-gita?part=stored", { person, date }, { text: true }),
      (async () => { const recs = await recsP; return await cut(ai("research.watch", person, [`${dayLine} Find today's show or movie recommendation.`, "ALREADY RECOMMENDED (shows, movies, books and podcasts from the last month; never recommend any of these again):", recs, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days):", feedback], { search: 3 }).catch((e) => ({ text: "none", err: String(e.message) })), { text: "none", err: CUT }); })(),
    ]);
    // v7: if this morning's Gita reading is missing (the 4:10 writer failed), write it now
    let gitaTxt = gita.ok && gita.data.trim() ? gita.data.trim() : "none";
    if (gitaTxt === "none") { const gw = await call("zone-gitawrite", { person }, { ms: 90000 }); const g2 = await call("zone-gita?part=stored", { person, date }, { text: true }); if (g2.ok && g2.data.trim() && g2.data.trim() !== "none") gitaTxt = g2.data.trim(); log.push(`gita self-heal ${gw.ok && gitaTxt !== "none" ? "ok" : "failed"}`); }
    const fam = own.ok && Array.isArray(own.data?.fam) ? own.data.fam : famAll; const partnerLines = own.ok && own.data?.partner_lines?.length ? own.data.partner_lines.join("\n") : "none";
    const weather = wx.ok ? wx.data : null;
    // v5: her work calendar now comes from her own Procore account (full titles). Today's meetings join the schedule by name
    // (zone-facts skips a busy block that matches one of her own events), and the writer gets a slim list for the week.
    const live = (ev: any) => ev && ev.status !== "cancelled" && ev.transparency !== "transparent" && !["outOfOffice", "workingLocation", "focusTime"].includes(ev.eventType) && ev.start?.dateTime && !(Array.isArray(ev.attendees) && ev.attendees.some((a: any) => a?.self && a.responseStatus === "declined"));
    const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
    // v17 (Nov 12, Claire's rule): a work-calendar event of four hours or more (all-day office hours, a hold) is a backdrop, not a meeting.
    // It stays in the week list for the writer and the app (flagged backdrop: true, with people 0 so the 9pm prep pass skips it), but it is
    // left out of today's schedule and out of the busy blocks zone-facts plans around, so her picks are placed around the real meetings.
    const backdrop = (ev: any) => !!(ev?.start?.dateTime && ev?.end?.dateTime) && (Date.parse(ev.end.dateTime) - Date.parse(ev.start.dateTime)) >= 4 * 3600e3;
    // v6: a slot she marked "not attending" on Ahead keeps its meeting off the schedule
    const hm = (iso: string) => { const p = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)); const g = (k: string) => Number((p.find((x) => x.type === k) || {}).value || 0); return g("hour") * 60 + g("minute"); };
    const skipSlots = String(Y.labels || "").split(/\n+/).filter((l) => /not attending/i.test(l)).map((l) => { const m = l.match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})/); return m ? [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])] : null; }).filter(Boolean) as number[][];
    const skipped = (ev: any) => { const s0 = hm(ev.start.dateTime); return skipSlots.some(([a, b]) => s0 >= a - 5 && s0 < b); };
    const workToday = busy.filter((ev: any) => live(ev) && !backdrop(ev) && String(ev.summary || "").trim() && dayOf(ev.start.dateTime) === date && !skipped(ev)).map((ev: any) => ({ summary: `💼 ${String(ev.summary).trim()}`, start: ev.start, end: ev.end }));
    const busySlim = busy.filter(live).map((ev: any) => ({ day: dayOf(ev.start.dateTime), start: ev.start.dateTime, end: ev.end?.dateTime, title: String(ev.summary || "").trim() || "busy", where: String(ev.location || "").slice(0, 80) || undefined, people: backdrop(ev) ? 0 : (Array.isArray(ev.attendees) ? ev.attendees.length : undefined), backdrop: backdrop(ev) || undefined }));
    log.push(`work ${workToday.length} named today · ${busySlim.length} this week · ${busySlim.filter((x: any) => x.backdrop).length} backdrop`);
    const facts = await call("zone-facts", { date, personal: [...personal, ...workToday], fam, busy: busy.filter((ev: any) => !backdrop(ev)), labels: Y.labels, top3, plan: (planner as any).text || "NONE", weather, settings: S }, { anon: true });
    if (!facts.ok) throw new Error(`facts ${facts.status}: ${str(facts.data).slice(0, 200)}`);
    for (const [n, r] of [["planner", planner], ["sports", sports], ["football", football], ["pods", pods], ["news", news], ["watch", watch]] as any) log.push(`${n} ${r.err ? "FAILED " + r.err.slice(0, 60) : `${r.out || 0}t ${r.searches || 0}s`}`);
    const R = { date, Y, top3, reminders, sizes, teams, feedback, settings: S, partnerLines, facts: facts.data, plan: (planner as any).text || "NONE", sports: (sports as any).text || "none", football: (football as any).text || "none",
      pods: (pods as any).text || "none", watch: (watch as any).text || "none", recs: (pods as any).recs || "none", news: (news as any).text || "none", sky: sky.ok ? sky.data?.text || "none" : "none", daily: weather?.daily || null,
      podsBlock: podsBlock.ok ? podsBlock.data?.text || "none" : "none", podsFresh: podsBlock.ok ? podsBlock.data?.fresh || 0 : 0, podsCheck: podsBlock.ok ? podsBlock.data?.check || "" : "", busyJson: busySlim.length ? JSON.stringify(busySlim) : "none",
      gita: gitaTxt, spoilers, rowsTeams: S.rows?.Teams || C.teams, rowsPods: S.rows?.Podcasts || C.pods };
    await save("research", R); log.push(`research done ${Math.round((Date.now() - t0) / 1000)}s`);
    // v18: a worker takes new requests until it is 75s old and is killed at 150s. Answering before 75s puts the write call on this same
    // worker with too little time left for the writer, so wait until this worker (and the zone-ai workers research started) are past that.
    if (!dry && !resume) { const hold = HOLD_UNTIL_MS - (Date.now() - BOOT); if (hold > 0) { await new Promise((r) => setTimeout(r, hold)); log.push(`held ${Math.round(hold / 1000)}s so write gets a fresh worker`); } }
    return json({ ok: true, dry, person, date, log, ms: Date.now() - t0 });
  }

  if (part === "write") {
    const R = await load("research"); if (!R) return json({ ok: false, error: "no research for today; run research first" }, 409);
    const F = R.facts; const factsText = JSON.stringify(F);
    const birdie = await birdieAway(sb, date); if (birdie !== "none") log.push("birdie at camp"); // v14
    const w = await ai("brief.writer", person, [`Today is ${longDate()}.`, "FACTS (computed by code, authoritative):", factsText, "VICTORIA TODAY (on the shared Fam calendar but hers, not Claire's schedule; none = nothing):", R.partnerLines, BIRDIE_LABEL, birdie, "TODAY'S GITA READING (her six-month Bhagavad Gita plan, as JSON text; none = no reading today):", R.gita, "HER TEAMS:", R.teams, SPOIL_LABEL, R.spoilers || "none", "YESTERDAY'S SPORTS SECTION (she already read this; never repeat it without something new):", R.Y.sports, "YESTERDAY'S MANTRA (write a different one):", R.Y.mantra, "ALREADY LISTENED:", R.Y.listened, "ALREADY RECOMMENDED (never repeat any of these):", R.recs, "WORK CALENDAR, NEXT 7 DAYS (her Procore meetings with titles; today's are already on the schedule by name; use them for work load and context, never invent what a meeting is about; an entry with backdrop true is an all-day hold such as office hours that she plans around: it is not on today's schedule, never count it as a meeting or as meeting time, and mention it in one short clause at most):", R.busyJson, "DAILY WEATHER NUMBERS (Fahrenheit):", R.daily ? JSON.stringify(R.daily) : "none", "SPORTS NOTES (everything except football, with league overviews):", R.sports, "FOOTBALL NOTES (with league overviews):", R.football, "SKY NOTES:", R.sky, "PODCASTS (computed by code from Apple Podcasts; the NEW IN THE LAST 48 HOURS list is authoritative):", R.podsBlock, "PODCAST RECOMMENDATION NOTES:", R.pods, "SHOW OR MOVIE RECOMMENDATION NOTES (none = no pick today):", R.watch || "none", "NEWS NOTES:", R.news, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days; lean gently, never mention it):", R.feedback, "Publish today's brief now."], { tool: BRIEF_TOOL });
    const brief = w.json; if (!brief || !brief.vibe) throw new Error("the writer returned no brief"); log.push(`writer ${w.out}t ${Math.round(w.ms / 1000)}s`);
    // v4: the reading's day number comes from the reading itself, never the writer (it kept using the sit streak)
    try { const g = JSON.parse(R.gita); if (g?.n && typeof brief.mindful_body === "string") brief.mindful_body = brief.mindful_body.replace(/Day \d+ of 158/, `Day ${g.n} of 158`); } catch { /* no reading today */ }
    await save("write", { brief, birdie, usage: { in: w.in, out: w.out, ms: w.ms } });
    if (dry) return json({ ok: true, dry, person, date, log, brief, ms: Date.now() - t0 });
    // publish: zone-publish builds the Notion body, we create or patch the row
    const ex = (await notion(`/databases/${C.log}/query`, { method: "POST", body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) })).results?.[0];
    const mode = ex ? "patch" : "create"; const pub = await call(`zone-publish?part=page&mode=${mode}`, { date, brief, facts: F, top3: R.top3, listened: R.Y.listened, daily: R.daily }, { anon: true });
    if (!pub.ok) throw new Error(`publish ${pub.status}: ${str(pub.data).slice(0, 200)}`);
    const row = ex ? await notion(`/pages/${ex.id}`, { method: "PATCH", body: JSON.stringify(pub.data) }) : await notion(`/pages`, { method: "POST", body: JSON.stringify(pub.data) });
    log.push(`row ${mode}d`);
    // v7: her Procore meetings for the week, named, so the app's week planner and Tomorrow dial can show them
    try { const list: any[] = JSON.parse(R.busyJson || "[]"); const f = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      const ww = list.filter((x) => x && x.title && x.start).map((x) => `${x.day}|${f(x.start)}|${f(x.end || x.start)}|${String(x.title).replace(/[|\n]/g, " ").slice(0, 60)}`).join("\n");
      const ch: any[] = []; for (let i = 0; i < ww.length && ch.length < 20; i += 1900) ch.push({ text: { content: ww.slice(i, i + 1900) } });
      await notion(`/pages/${row.id}`, { method: "PATCH", body: JSON.stringify({ properties: { "Work Week": { rich_text: ch } } }) }); log.push(`work week ${ww ? ww.split("\n").length : 0}`); } catch { log.push("work week skipped"); }
    const at = await call("zone-gita?part=attach", { person, date }); log.push(`gita attached ${at.ok && at.data?.wrote ? "yes" : "no"}`);
    await save("published", { row_id: row.id, mode, at: new Date().toISOString() });
    return json({ ok: true, person, date, log, row_id: row.id, move: birdie !== "none" ? null : (F.move || null), actions_text: F.actions_text || "", ms: Date.now() - t0 }); // v14: no walk to move while she's at camp
  }

  if (part === "radio") {
    const [R, W, P] = await Promise.all([load("research"), load("write"), load("published")]); if (!R || !W) return json({ ok: false, error: "research or write missing for today" }, 409);
    const briefJson = JSON.stringify(W.brief); const schedule = R.facts?.forecast_body || "none";
    // v9 (Oct 27): the radio also gets today's recovery reading (from the published row), whether the Gita day and the recovery day
    // already aired on an earlier episode (so the full reading airs once per day number), and her projects in her own words (Zone Settings · Projects why lines).
    let recovery = "none", recoveryAired = "none", gitaAired = "none", projects = "none";
    try { if (P?.row_id) { const pg = await notion(`/pages/${P.row_id}`); recovery = txt(pg.properties?.Recovery) || "none"; } } catch { /* none */ }
    // v21: since the Nov 13 clock fix the recovery reading publishes at 5:50am, after this step runs, so the row's Recovery field is empty here;
    // read today's written reading straight from zone_recovery_written (as Victoria's radio already does)
    if (recovery === "none") { try { const { data: rw } = await sb.from("zone_recovery_written").select("written").eq("person", person).eq("date", date).maybeSingle(); if (rw?.written) recovery = JSON.stringify(rw.written); } catch { /* none */ } }
    try { const g = JSON.parse(R.gita); if (g?.n && !g.review) { const { data } = await sb.from("zone_gita_days").select("date,gita").eq("person", person).lt("date", date).order("date", { ascending: false }).limit(14); const hit = (data || []).find((r: any) => { try { const o = typeof r.gita === "string" ? JSON.parse(r.gita) : r.gita; return o && o.n === g.n && !o.review; } catch { return false; } }); if (hit) gitaAired = `Day ${g.n} was already read in full on ${hit.date}`; } } catch { /* none */ }
    try { const rc = JSON.parse(recovery); if (rc?.n && rc?.book) { const { data } = await sb.from("zone_recovery_written").select("date").eq("person", person).eq("book", rc.book).eq("n", rc.n).lt("date", date).order("date", { ascending: false }).limit(1); if (data?.[0]) recoveryAired = `Day ${rc.n} of ${rc.book_title || "the book"} was already read in full on ${data[0].date}`; } } catch { /* none */ }
    try { const pp = await notion(`/pages/404ef44532cf81cd986ad119b1582265`); const lines = txt(pp.properties?.Value).split(/\n+/).map((l: string) => l.trim()).filter((l: string) => /^why\|/i.test(l)); if (lines.length) projects = lines.map((l: string) => { const [, proj, ...rest] = l.split("|"); return `${proj}: ${rest.join("|")}`; }).join("\n"); } catch { /* none */ }
    const birdie = W.birdie || await birdieAway(sb, date); // v14
    log.push(`recovery ${recovery === "none" ? "none" : "yes"} · gita aired ${gitaAired === "none" ? "no" : "yes"} · recovery aired ${recoveryAired === "none" ? "no" : "yes"} · projects ${projects === "none" ? "none" : projects.split("\n").length}${birdie !== "none" ? " · birdie at camp" : ""}`);
    let inbox = "none"; try { const b = await notion(`/blocks/${C.inbox}`); inbox = (b.callout?.rich_text || []).map((t: any) => t.plain_text || "").join("").replace(/✍️[^\n]*/g, "").replace(/\s*⟦[^⟧]*⟧/g, "").trim() || "none"; } catch { /* */ }
    // v21 (Nov 16): Look ahead and the show/movie pick. The week comes from the same computed lists the brief's horizon uses (personal and Fam
    // events by name, her Procore meetings without links); the pick is the 🍿 line the writer put in World (already checked against ALREADY RECOMMENDED).
    let weekAhead = "none", workAhead = "none", watchPick = "none";
    try { const we = R.facts?.week_events; const arr = Array.isArray(we) ? we : JSON.parse(String(we || "[]")); if (arr.length) weekAhead = arr.slice(0, 40).join("\n"); } catch { /* none */ }
    try { const b = JSON.parse(R.busyJson || "[]"); const hhmm = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(new Date(iso)); const rows = b.filter((x: any) => x.day > date).slice(0, 60).map((x: any) => `${x.day} · ${x.start ? hhmm(x.start) : ""} · ${x.title}${x.backdrop ? " · all-day hold, not a meeting" : ""}`); if (rows.length) workAhead = rows.join("\n"); } catch { /* none */ }
    try { const line = String(W.brief?.world_body || "").split(/\n+/).map((l: string) => l.trim()).find((l: string) => l.startsWith("🍿")); if (line) watchPick = line.replace(/^🍿\s*/u, ""); } catch { /* none */ }
    log.push(`look ahead ${weekAhead === "none" ? 0 : weekAhead.split("\n").length} personal · ${workAhead === "none" ? 0 : workAhead.split("\n").length} work · watch ${watchPick === "none" ? "none" : "yes"}`);
    const s = await ai("brief.radio", person, [`Today is ${longDate()}.`, "TODAY'S SCHEDULE (exact; read from this for Your day):", schedule, "DUE TODAY FROM HER LIST:", R.reminders, "TODAY'S BRIEF (JSON):", `Brief JSON follows. ${briefJson}`, BIRDIE_LABEL, birdie, "TODAY'S GITA READING (JSON text; none = no reading today):", R.gita, "GITA ALREADY AIRED (none = first airing):", gitaAired, "TODAY'S RECOVERY READING (JSON text: book_title, cite, n, total, ref, title, word, reflection, try, journal, check, paras; none = no reading today):", recovery, "RECOVERY ALREADY AIRED (none = first airing):", recoveryAired, "HER PROJECTS (what she is working on, in her own words; name them as she does, never with numbers):", projects, SPOIL_LABEL, R.spoilers || "none", "THIS MORNING'S INBOX RUNDOWN:", inbox, `WEEKDAY: ${R.facts?.weekday || "unknown"} · WEEKEND: ${R.facts?.weekend ? "yes" : "no"} · DAY OFF: ${R.facts?.off_day ? "yes" : "no"}`, "COMING UP, PERSONAL AND FAM (from tomorrow; names exactly as written):", weekAhead, "COMING UP, WORK (her Procore meetings from tomorrow, no links):", workAhead, "TODAY'S SHOW OR MOVIE PICK (from the brief; none = no pick today):", watchPick, "Write today's Zone Radio episode now."], { thinking: false });
    log.push(`radio ${s.out}t ${Math.round(s.ms / 1000)}s`);
    const { title, summary, script } = splitScript(s.text); // v10
    if (!title || !script) throw new Error("empty radio script");
    let fixes: any[] = [];
    try { const fc = await ai("brief.factcheck", person, ["SOURCES · TODAY'S SCHEDULE:", schedule, "SOURCES · DUE TODAY FROM HER LIST:", R.reminders, "SOURCES · TODAY'S BRIEF (JSON):", `Brief JSON follows. ${briefJson}`, "SOURCES · TODAY'S GITA READING (JSON text):", R.gita, "SOURCES · TODAY'S RECOVERY READING (JSON text):", recovery, "SOURCES · INBOX RUNDOWN:", inbox, `SOURCES · ${SPOIL_LABEL} Treat any score, result or winner for these games in the script as an error to fix by removing it.`, R.spoilers || "none", "SCRIPT:", script]); const m = fc.text.match(/\[[\s\S]*\]/); fixes = m ? JSON.parse(m[0]) : []; log.push(`factcheck ${fixes.length}`); } catch (e) { log.push(`factcheck skipped ${String((e as Error).message).slice(0, 60)}`); }
    await save("radio", { title, summary, script, fixes, gitaAired, recoveryAired, projects });
    if (dry) return json({ ok: true, dry, person, date, log, title, summary, script: script.slice(0, 1200), fixes, ms: Date.now() - t0 });
    const r = await call("zone-radio", { date, title, summary, script, fixes }, { anon: true }); log.push(`zone-radio ${r.status}`);
    await save("radio-sent", { status: r.status, chapters: r.data?.chapters?.length, fixes_applied: r.data?.fixes_applied });
    return json({ ok: r.ok, person, date, log, title, ms: Date.now() - t0 });
  }

  if (part === "finish") {
    const [R, W, P, RS] = await Promise.all([load("research"), load("write"), load("published"), load("radio-sent")]);
    if (!R || !W || !P) return json({ ok: false, error: "earlier stages missing" }, 409);
    const notes = `engine · facts ok · list ok · walk ${body.moved ? "moved" : "stayed"} · new eps ${R.podsFresh} · radio ${RS?.status || "-"} · chapters ${RS?.chapters || "-"} · fixes ${RS?.fixes_applied || 0} · gita ${R.gita === "none" ? "none" : "yes"} · recs ${R.recs === "none" ? "none" : "listed"} · row ${P.mode}d · forecast chars ${(R.facts?.forecast_body || "").length}`;
    await sb.from("zone_v2_runs").insert({ run_date: date, brief: W.brief, usage: { writer: W.usage }, notes });
    const stampTxt = `${stamp()}`;
    await Promise.all([
      notion(`/pages/${R.rowsTeams}`, { method: "PATCH", body: JSON.stringify({ properties: { Check: { rich_text: [{ text: { content: `${R.facts?.sports_check || "Not checked this morning"} · ${stampTxt}` } }] } } }) }).catch(() => null),
      notion(`/pages/${R.rowsPods}`, { method: "PATCH", body: JSON.stringify({ properties: { Check: { rich_text: [{ text: { content: `${R.podsCheck || "Not checked this morning"} · ${stampTxt}` } }] } } }) }).catch(() => null),
    ]);
    // index rebuild
    const [logRows, listRows] = await Promise.all([
      notion(`/databases/${C.log}/query`, { method: "POST", body: JSON.stringify({ sorts: [{ property: "Date", direction: "descending" }], page_size: 31 }) }).then((d) => d.results || []),
      notion(`/databases/${C.list}/query`, { method: "POST", body: JSON.stringify({ filter: { or: [{ property: "Status", select: { equals: "Open" } }, { property: "Status", select: { equals: "Someday" } }, { property: "Done On", date: { on_or_after: addD(date, -14) } }] }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 100 }) }).then((d) => d.results || []),
    ]);
    let indexed = false; if (logRows.length) { const ix = await call("zone-index", { log: logRows, list: listRows }, { anon: true }); if (ix.ok && ix.data?.rt) { await notion(`/pages/${C.index}`, { method: "PATCH", body: JSON.stringify({ properties: { Value: { rich_text: ix.data.rt }, Check: { rich_text: [{ text: { content: str(ix.data.check) } }] } } }) }); indexed = true; } }
    log.push(`index ${indexed ? "rebuilt" : "skipped"}`);
    const ev = await call("zone-publish?part=events", { date, brief: W.brief, facts: R.facts }, { anon: true });
    const events = ev.ok && Array.isArray(ev.data) ? ev.data : [];
    await save("finished", { at: new Date().toISOString(), notes, events: events.length });
    return json({ ok: true, person, date, log, events, ms: Date.now() - t0 });
  }
  return json({ error: "unknown part" }, 400);
}
export function setKeys(k: string, n: string) { KEY = k; NK = n; }
import { researchStart, researchFinish } from "./jobs.ts"; // v26 (after setKeys: jobs.ts imports this module's helpers)
// v10: the radio writer's first two non-empty lines are the title and the description (it leaves a blank line after the title,
// which used to make the description the first sentence read aloud and leave the feed's description empty).
export function splitScript(t: string) {
  const all = t.trim().split("\n"); const ne: number[] = [];
  for (let i = 0; i < all.length && ne.length < 2; i++) if (all[i].trim()) ne.push(i);
  return { title: safeTitle((all[ne[0]] || "").trim()), summary: (all[ne[1]] || "").trim(), script: all.slice((ne[1] ?? 0) + 1).join("\n").trim() };
}
// v6: episode titles never name appointments, health or bodies (the prompt says so; this makes sure). Offending pieces are cut;
// if nothing is left, a plain day title is used.
const BANNED = /needle|acupunct|doctor|dr\.|dentist|ultrasound|renal|therap|appoint|appt|clinic|scan\b|blood|surgery|procedure|\bshots?\b|vaccin|physical\b|massage|chiro|derm|gyn|\blab\b|\bmeds?\b|pill|injur|sick|illness|biopsy|x-?ray|mri\b|allerg|infusion|rehab/i;
export function safeTitle(t: string) {
  if (!BANNED.test(t)) return t;
  const parts = t.split(/(:|,|\band\b|&|\+|\s[-–—]\s)/i); const keep: string[] = [];
  for (let i = 0; i < parts.length; i += 2) { const seg = parts[i].trim(); if (seg && !BANNED.test(seg)) keep.push(seg); }
  const out = keep.join(", ").replace(/^,\s*|,\s*$/g, "").replace(/,\s*,/g, ",").trim();
  return out.length >= 8 ? out.replace(/,\s*([^,]+)$/, " and $1") : new Date().toLocaleDateString("en-US", { timeZone: TZ, weekday: "long" }) + " in the Zone";
}
