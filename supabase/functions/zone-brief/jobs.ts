// zone-brief v26 (Nov 21, long runs rebuild, Phase 2): Claire's research as background jobs. Used only when the switch is on
// (zone_config research_jobs = on, or jobs: true in the body); otherwise claire.ts runs research exactly as v25 did.
//   ?part=research (jobs mode) -> stores the input, does the cheap reads (Notion, list, settings, owners, sky, weather, pods, gita, recs),
//        starts the six researchers as zone-ai background jobs (async: true, need_ms, callback zone-brief?part=research-finish), saves all
//        of that as stage "research-start", then POLLS the jobs for up to POLL_UNTIL_MS into the request. If they finish in time it runs
//        the finish itself and answers like v25 ({ ok, log }); if not, it answers { ok: true, pending: true } and the jobs' callbacks
//        finish research later. Make 6726997 then calls write, which answers 409 "no research for today" and Make's Break retry (3 tries,
//        5 minutes apart) picks it up. That is the interim until the second Make scenario exists (see the scope doc).
//   ?part=research-finish { person: "claire", dry?, jobs: true, job?, job_ok? } -> called back by zone-ai when each job ends (and by the poll
//        above, and by zone-watchdog). When every job is done or failed it CLAIMS research-start (one finisher only, data.claimed_at),
//        reads the results from zone_jobs, computes the facts (zone-facts) and saves stage "research" with the same shape as v25, plus
//        jobs: true, deep, versions, usage per researcher and research_s. A failed job falls back to "none" like v25's cut.
// Deep mode (zone_config research_deep = on, or deep: true): more searches per researcher (SEARCH.deep; zone-ai caps web search at 10) and
// need_ms 240000. Versions (zone_config research_versions as JSON { "research.football": 2, ... }, or versions: {...} in the body) pin prompt
// versions through zone-ai v7, active or not, so a new prompt can be tried on a dry run while the live morning keeps the active one.
// Dry runs ({ dry: true, jobs: true, resume: true }) store dry-research-start and dry-research, and always read the real "input" row.
import { notion, call, until, C, txt, addD, longDate, str, today, json, TZ } from "./claire.ts";
export const RESEARCHERS = ["planner", "sports", "football", "pods", "news", "watch"] as const;
type Name = typeof RESEARCHERS[number];
const KEY_OF: Record<Name, string> = { planner: "planner.tasks", sports: "research.sports", football: "research.football", pods: "research.pods", news: "research.news", watch: "research.watch" };
const FALLBACK: Record<Name, string> = { planner: "NONE", sports: "none", football: "none", pods: "none", news: "none", watch: "none" };
const SEARCH = { normal: { planner: 3, sports: 3, football: 0, pods: 3, news: 4, watch: 3 }, deep: { planner: 3, sports: 10, football: 10, pods: 4, news: 8, watch: 4 } }; // football 0 = the weekday rule (3 Tue-Thu, 5 otherwise)
const NEED_MS = { normal: 150000, deep: 240000 };
const POLL_UNTIL_MS = 135000, POLL_EVERY_MS = 5000, FINISH_WAIT_MS = 3000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stageOf = (dry: boolean) => (s: string) => (dry ? `dry-${s}` : s);

export async function researchStart(body: any, dry: boolean, sb: any, log: string[], deep: boolean, versions: Record<string, number> | null) {
  const person = "claire", date = today(), st = stageOf(dry), t0 = Date.now();
  const save = async (stage: string, data: unknown) => { await sb.from("zone_brief_runs").upsert({ person, date, stage: st(stage), data, at: new Date().toISOString() }, { onConflict: "person,date,stage" }); };
  const load = async (stage: string) => { const { data } = await sb.from("zone_brief_runs").select("data").eq("person", person).eq("date", date).eq("stage", st(stage)).maybeSingle(); return data?.data; };
  log.push(`research in JOBS mode${deep ? " · deep" : ""}${versions ? ` · versions ${JSON.stringify(versions)}` : ""}`);
  // the calendars Make sends are stored first (as v23), or read back with resume: true (always the real row)
  const resume = !!body.resume; let inp: any = body;
  if (resume) { const { data: stored } = await sb.from("zone_brief_runs").select("data").eq("person", person).eq("date", date).eq("stage", "input").maybeSingle(); inp = stored?.data; if (!inp) throw new Error("research resume: no stored calendar input for today"); log.push(`resumed from the input stored at ${inp.at || "?"}`); }
  const personal = Array.isArray(inp.personal) ? inp.personal : [], famAll = Array.isArray(inp.fam) ? inp.fam : [], busy = Array.isArray(inp.busy) ? inp.busy : [];
  if (!resume && !dry && (Array.isArray(body.personal) || Array.isArray(body.fam) || Array.isArray(body.busy))) { try { await sb.from("zone_brief_runs").upsert({ person, date, stage: "input", data: { at: new Date().toISOString(), personal, fam: famAll, busy }, at: new Date().toISOString() }, { onConflict: "person,date,stage" }); } catch { log.push("input not stored"); } }
  // the same cheap reads as v25's research, in the same order
  const y = (await notion(`/databases/${C.log}/query`, { method: "POST", body: JSON.stringify({ filter: { property: "Date", date: { equals: addD(date, -1) } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) })).results?.[0];
  const yp = y?.properties || {}; const Y = { tomorrow: txt(yp.Tomorrow) || "none", listened: txt(yp.Listened) || "none", labels: txt(yp["Block Labels"]) || "none", sports: txt(yp.Sports) || "none", mantra: txt(yp.Mantra) || "none" };
  const [listRows, setRows, fbRows] = await Promise.all([
    notion(`/databases/${C.list}/query`, { method: "POST", body: JSON.stringify({ filter: { and: [{ property: "Status", select: { equals: "Open" } }, { or: [{ property: "Kind", select: { equals: "To-do" } }, { property: "Kind", select: { equals: "Reminder" } }] }] }, page_size: 100 }) }).then((d) => d.results || []).catch((e) => { log.push(`list read failed, going on without it: ${String(e?.message || e).slice(0, 80)}`); return []; }),
    notion(`/databases/${C.settings}/query`, { method: "POST", body: JSON.stringify({ page_size: 40 }) }).then((d) => d.results || []).catch((e) => { log.push(`settings read failed, going on without it: ${String(e?.message || e).slice(0, 80)}`); return []; }),
    notion(`/databases/${C.log}/query`, { method: "POST", body: JSON.stringify({ filter: { and: [{ property: "Date", date: { on_or_after: addD(date, -7) } }, { property: "Feedback", rich_text: { is_not_empty: true } }] }, page_size: 10 }) }).then((d) => d.results || []).catch((e) => { log.push(`feedback read failed, going on without it: ${String(e?.message || e).slice(0, 80)}`); return []; }),
  ]);
  const [lst, settings, fb] = await Promise.all([call("zone-list", { date, top3: Y.tomorrow, rows: listRows }, { anon: true }), call("zone-settings?part=parse", { rows: setRows }, { anon: true }), call("zone-settings?part=feedback", { rows: fbRows }, { anon: true })]);
  const top3 = lst.ok && lst.data?.top3 ? lst.data.top3 : Y.tomorrow; const reminders = lst.ok && lst.data?.reminders ? lst.data.reminders : "none";
  const sizes = lst.ok && lst.data?.sizes ? lst.data.sizes : "none";
  const S: any = settings.ok ? settings.data : {}; const teams = S.teams_text || "Dallas Wings (WNBA), Washington Mystics (WNBA), Houston Dash (NWSL), USWNT (International), New Orleans Saints (NFL), Texas Longhorns (College football)";
  const podNames = S.podcast_names || "My Favorite Murder, Hard Fork, The Daily, The Headlines, Radio Rental, Hidden Brain, Life Kit, Morbid, Uncanny"; const newsPref = S.news_text || "Lean into: AI and tech; Austin and Texas."; const feedback = fb.ok && fb.data?.text ? fb.data.text : "No feedback this week.";
  let spoilers = "none"; try { const row = setRows.find((r: any) => txt(r.properties?.Setting) === "Spoilers"); const lines = txt(row?.properties?.Value).split(/\n+/).map((x: string) => x.trim()).filter((l: string) => l && l.slice(0, 10) >= addD(date, -3)); if (lines.length) spoilers = lines.map((l: string) => { const [d, ...rest] = l.split("|"); const g = rest.join("|"); return g === "all" ? `every game on ${d}` : `${g} (${d})`; }).join("; "); } catch { /* none */ }
  log.push(`inputs ok · list ${lst.status} · settings ${settings.status} · spoilers ${spoilers === "none" ? "none" : "listed"}${lst.ok && lst.data?.private_hidden ? ` · private hidden ${lst.data.private_hidden}` : ""}`);
  const dayLine = `Today is ${longDate()}.`;
  const dow = new Date(date + "T12:00:00Z").getUTCDay(); const fbSearches = [2, 3, 4].includes(dow) ? 3 : 5;
  // the side reads that v25 ran beside the researchers: here they run first, so research-start has everything finish needs
  const [own, sky, wx, podsBlock, gita, rc] = await Promise.all([
    call("zone-owners", { person, fam: famAll }), call("zone-sky", { date }, { anon: true }), call("zone-weather?part=forecast&days=1", null, { get: true }),
    call("zone-settings?part=pods", { settings: S }, { anon: true }), call("zone-gita?part=stored", { person, date }, { text: true }), call("zone-recs", { person, days: 30 }, { text: true }),
  ]);
  const recs = `Earlier picks, newest first: ${rc.ok && rc.data.trim() ? rc.data.trim() : "none"}`;
  let gitaTxt = gita.ok && gita.data.trim() ? gita.data.trim() : "none";
  if (gitaTxt === "none") { const gw = await call("zone-gitawrite", { person }, { ms: 90000 }); const g2 = await call("zone-gita?part=stored", { person, date }, { text: true }); if (g2.ok && g2.data.trim() && g2.data.trim() !== "none") gitaTxt = g2.data.trim(); log.push(`gita self-heal ${gw.ok && gitaTxt !== "none" ? "ok" : "failed"}`); }
  const fam = own.ok && Array.isArray(own.data?.fam) ? own.data.fam : famAll; const partnerLines = own.ok && own.data?.partner_lines?.length ? own.data.partner_lines.join("\n") : "none";
  const weather = wx.ok ? wx.data : null;
  // the six researchers, as background jobs
  const mode = deep ? "deep" : "normal"; const need_ms = NEED_MS[mode];
  const searches: Record<Name, number> = { ...SEARCH[mode], football: SEARCH[mode].football || fbSearches } as any;
  const MSG: Record<Name, any[]> = {
    planner: [`${dayLine} Claire lives in Austin, Texas.`, "CLAIRE'S TOP PRIORITY NOTES FOR TODAY:", top3, "SIZE AND ENERGY OF THOSE TASKS (from her List; reserve about the minutes given; Deep = needs a clear, uninterrupted block, place it before 2pm when the day allows, never split it across meetings; Light can sit between meetings or late in the day; none = no sizes known):", sizes],
    sports: [`${dayLine} Gather today's research notes.`, "HER TEAMS:", teams, "YESTERDAY'S SPORTS SECTION (she already read this):", Y.sports, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days):", feedback],
    football: [`${dayLine} Gather today's football research notes.`, "HER TEAMS:", teams, "YESTERDAY'S SPORTS SECTION (she already read this):", Y.sports, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days):", feedback],
    pods: [`${dayLine} Find today's podcast recommendation.`, "SHOWS SHE ALREADY FOLLOWS (never recommend these):", podNames, "ALREADY LISTENED (never recommend these):", Y.listened, "ALREADY RECOMMENDED (never recommend any of these again):", recs, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days):", feedback],
    news: [`${dayLine} Gather today's news notes.`, "HER NEWS PREFERENCES:", newsPref, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days):", feedback],
    watch: [`${dayLine} Find today's show or movie recommendation.`, "ALREADY RECOMMENDED (shows, movies, books and podcasts from the last month; never recommend any of these again):", recs, "HER RECENT FEEDBACK ON THE BRIEF (last 7 days):", feedback],
  };
  const cb = { path: "zone-brief?part=research-finish", body: { person, dry, jobs: true } };
  const start = async (name: Name) => {
    const key = KEY_OF[name]; const b: any = { key, person, messages: MSG[name], search: searches[name], async: true, need_ms, callback: cb }; if (versions && Number(versions[key]) > 0) b.version = Number(versions[key]);
    const r = await call("zone-ai", b, { ms: 20000 });
    if (r.ok && r.data?.job) return { id: String(r.data.job), status: String(r.data.status || "running"), key, search: searches[name], version: b.version || null };
    return { id: null, key, err: `job not started: ${str(r.data).slice(0, 120)}` };
  };
  // a start is a (re)start: an earlier research row of this mode (a dry run earlier today, or the stage a watchdog rerun is redoing) goes, so finish writes a fresh one; done before the jobs start so no callback can see the stale row
  try { const { data: gone } = await sb.from("zone_brief_runs").delete().eq("person", person).eq("date", date).in("stage", [st("research"), st("research-start")]).select("stage"); if (gone?.length) log.push(`earlier ${gone.map((g: any) => g.stage).join(", ")} removed`); } catch { /* finish will overwrite them anyway */ }
  const started = await Promise.all(RESEARCHERS.map(start)); const jobs: Record<string, any> = {}; RESEARCHERS.forEach((n, i) => (jobs[n] = started[i]));
  const n = started.filter((j) => j.id).length; log.push(`${n}/6 jobs started${started.some((j) => j.status === "queued") ? " (some queued for the sweep)" : ""} ${Math.round((Date.now() - t0) / 1000)}s`);
  for (const j of started) if (!j.id) log.push(`${j.key}: ${j.err}`);
  const START = { at: new Date().toISOString(), deep, versions, need_ms, Y, top3, reminders, sizes, teams, feedback, S, spoilers, fam, partnerLines, weather, sky: sky.ok ? sky.data?.text || "none" : "none",
    podsBlock: podsBlock.ok ? podsBlock.data?.text || "none" : "none", podsFresh: podsBlock.ok ? podsBlock.data?.fresh || 0 : 0, podsCheck: podsBlock.ok ? podsBlock.data?.check || "" : "", gita: gitaTxt, recs, jobs };
  await save("research-start", START);
  if (!n) { log.push("no job started: finishing at once with fallbacks"); }
  // poll: finish here when the jobs are quick, so the normal morning still completes inside Make's wait
  const ids = started.map((j) => j.id).filter(Boolean) as string[];
  while (ids.length && Date.now() < until(POLL_UNTIL_MS)) {
    const { data: rows } = await sb.from("zone_jobs").select("id,status").in("id", ids); const open = (rows || []).filter((r: any) => r.status === "running" || r.status === "queued").length;
    if (!open) break; await sleep(Math.min(POLL_EVERY_MS, Math.max(500, until(POLL_UNTIL_MS) - Date.now())));
  }
  const fin = await researchFinish(dry, sb, log);
  if (fin.state === "claimed_elsewhere") { while (Date.now() < until(POLL_UNTIL_MS) && !(await load("research"))) await sleep(FINISH_WAIT_MS); fin.state = (await load("research")) ? "done" : "waiting"; }
  if (fin.state === "done" || fin.state === "done_already") return json({ ok: true, dry, person, date, jobs: true, deep, finished_by: fin.state === "done" ? "this call" : "a callback", log, ms: Date.now() - t0 });
  log.push(`research pending at ${Math.round((Date.now() - t0) / 1000)}s: the jobs' callbacks finish it; write will answer 409 until then`);
  return json({ ok: true, pending: true, dry, person, date, jobs: true, deep, job_ids: ids, log, ms: Date.now() - t0 });
}

// The finish. state: done (research saved now) · done_already · waiting (a job still running or queued) · claimed_elsewhere · no_start
export async function researchFinish(dry: boolean, sb: any, log: string[]): Promise<{ state: string; open?: number }> {
  const person = "claire", date = today(), st = stageOf(dry), t0 = Date.now();
  const save = async (stage: string, data: unknown) => { await sb.from("zone_brief_runs").upsert({ person, date, stage: st(stage), data, at: new Date().toISOString() }, { onConflict: "person,date,stage" }); };
  const load = async (stage: string) => { const { data } = await sb.from("zone_brief_runs").select("data").eq("person", person).eq("date", date).eq("stage", st(stage)).maybeSingle(); return data?.data; };
  const START = await load("research-start"); if (!START) { log.push("finish: no research-start for today"); return { state: "no_start" }; }
  if (await load("research")) { log.push("finish: research already saved"); return { state: "done_already" }; }
  const ids = RESEARCHERS.map((n) => START.jobs?.[n]?.id).filter(Boolean) as string[];
  const { data: rows } = ids.length ? await sb.from("zone_jobs").select("id,status,result,error,attempts").in("id", ids) : { data: [] };
  const open = (rows || []).filter((r: any) => r.status === "running" || r.status === "queued").length;
  if (open) { log.push(`finish: ${open} job${open === 1 ? "" : "s"} still working`); return { state: "waiting", open }; }
  // one finisher only
  const { data: got } = await sb.from("zone_brief_runs").update({ data: { ...START, claimed_at: new Date().toISOString() } }).eq("person", person).eq("date", date).eq("stage", st("research-start")).is("data->>claimed_at", null).select("stage");
  if (!got?.length) { log.push("finish: another call is finishing research"); return { state: "claimed_elsewhere" }; }
  const res: Record<string, any> = {}, usage: Record<string, any> = {};
  for (const name of RESEARCHERS) {
    const j = START.jobs?.[name] || {}; const row = (rows || []).find((r: any) => r.id === j.id);
    if (row?.status === "done" && row.result?.ok && typeof row.result.text === "string") { res[name] = { text: row.result.text }; usage[name] = { in: row.result.in, out: row.result.out, searches: row.result.searches, ms: row.result.ms, version: row.result.version, attempts: row.attempts }; }
    else res[name] = { text: FALLBACK[name], err: j.err || row?.error || (j.id ? `job ${row?.status || "missing"}` : "no job") };
    log.push(`${name} ${res[name].err ? "FAILED " + String(res[name].err).slice(0, 60) : `${usage[name].out || 0}t ${usage[name].searches || 0}s ${Math.round((usage[name].ms || 0) / 1000)}s`}`);
  }
  // the facts, from the real stored input (the same rules as v25: live, backdrop, the dormant v6 slot skip)
  const { data: stored } = await sb.from("zone_brief_runs").select("data").eq("person", person).eq("date", date).eq("stage", "input").maybeSingle(); const inp: any = stored?.data || {};
  const personal = Array.isArray(inp.personal) ? inp.personal : [], busy = Array.isArray(inp.busy) ? inp.busy : [];
  const live = (ev: any) => ev && ev.status !== "cancelled" && ev.transparency !== "transparent" && !["outOfOffice", "workingLocation", "focusTime"].includes(ev.eventType) && ev.start?.dateTime && !(Array.isArray(ev.attendees) && ev.attendees.some((a: any) => a?.self && a.responseStatus === "declined"));
  const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
  const backdrop = (ev: any) => !!(ev?.start?.dateTime && ev?.end?.dateTime) && (Date.parse(ev.end.dateTime) - Date.parse(ev.start.dateTime)) >= 4 * 3600e3;
  const hm = (iso: string) => { const p = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)); const g = (k: string) => Number((p.find((x) => x.type === k) || {}).value || 0); return g("hour") * 60 + g("minute"); };
  const skipSlots = String(START.Y?.labels || "").split(/\n+/).filter((l) => /not attending/i.test(l)).map((l) => { const m = l.match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})/); return m ? [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])] : null; }).filter(Boolean) as number[][];
  const skipped = (ev: any) => { const s0 = hm(ev.start.dateTime); return skipSlots.some(([a, b]) => s0 >= a - 5 && s0 < b); };
  const workToday = busy.filter((ev: any) => live(ev) && !backdrop(ev) && String(ev.summary || "").trim() && dayOf(ev.start.dateTime) === date && !skipped(ev)).map((ev: any) => ({ summary: `💼 ${String(ev.summary).trim()}`, start: ev.start, end: ev.end }));
  const busySlim = busy.filter(live).map((ev: any) => ({ day: dayOf(ev.start.dateTime), start: ev.start.dateTime, end: ev.end?.dateTime, title: String(ev.summary || "").trim() || "busy", where: String(ev.location || "").slice(0, 80) || undefined, people: backdrop(ev) ? 0 : (Array.isArray(ev.attendees) ? ev.attendees.length : undefined), backdrop: backdrop(ev) || undefined }));
  log.push(`work ${workToday.length} named today · ${busySlim.length} this week · ${busySlim.filter((x: any) => x.backdrop).length} backdrop`);
  const facts = await call("zone-facts", { date, personal: [...personal, ...workToday], fam: START.fam, busy: busy.filter((ev: any) => !backdrop(ev)), labels: START.Y?.labels, top3: START.top3, plan: res.planner.text || "NONE", weather: START.weather, settings: START.S }, { anon: true });
  if (!facts.ok) throw new Error(`facts ${facts.status}: ${str(facts.data).slice(0, 200)}`);
  const S = START.S || {};
  const R = { date, Y: START.Y, top3: START.top3, reminders: START.reminders, sizes: START.sizes, teams: START.teams, feedback: START.feedback, settings: S, partnerLines: START.partnerLines, facts: facts.data, plan: res.planner.text || "NONE",
    sports: res.sports.text || "none", football: res.football.text || "none", pods: res.pods.text || "none", watch: res.watch.text || "none", recs: START.recs || "none", news: res.news.text || "none", sky: START.sky || "none", daily: START.weather?.daily || null,
    podsBlock: START.podsBlock || "none", podsFresh: START.podsFresh || 0, podsCheck: START.podsCheck || "", busyJson: busySlim.length ? JSON.stringify(busySlim) : "none", gita: START.gita || "none", spoilers: START.spoilers || "none", rowsTeams: S.rows?.Teams || C.teams, rowsPods: S.rows?.Podcasts || C.pods,
    jobs: true, deep: !!START.deep, versions: START.versions || null, usage, research_s: Math.round((Date.now() - Date.parse(START.at)) / 1000), errors: Object.fromEntries(RESEARCHERS.filter((n) => res[n].err).map((n) => [n, res[n].err])) };
  await save("research", R); log.push(`research done (jobs) ${R.research_s}s after start · finish ${Math.round((Date.now() - t0) / 1000)}s`);
  return { state: "done" };
}
