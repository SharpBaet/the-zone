// zone-watchdog v8 (Nov 21, long runs Phase 2): research can be "in progress". When zone-brief 26 runs Claire's research as background jobs
// (zone_config research_jobs = on) it leaves stage "research-start" first and "research" only when the jobs are done. A research-start under 20
// minutes old means wait, not rerun. Older than that, this calls zone-brief ?part=research-finish (harmless: it finishes only when every job
// has ended, else says waiting). Older than 40 minutes with research still missing, it reruns research the old way (jobs: false) from the
// stored input. v7 (Nov 19): time limits on its own calls.
// zone-watchdog v6 (Nov 19: Victoria's facts can be rerun too. zone-brief 24 stores her calendars as stage "input" before the facts step does
// anything else, so when her facts are missing and that input is there, this calls zone-brief ?part=facts { resume: true }; the next run
// then reruns her write from the stored facts, as before.
// v5 (Nov 19: Claire's research can be rerun. zone-brief 23 stores the calendars Make sends as stage "input" before research
// does anything else, so when research is missing and that input is there, this calls zone-brief ?part=research { resume: true }; the
// following runs then repair write -> radio -> finish as before. Only when there is no stored input (Make never called the engine) does it
// still say "run the scenario again in Make". A morning repaired here has no walk move, no Oura numbers and no Zone calendar events: those
// steps live in Make.
// v4 (Nov 14: the alerts say what happened instead of guessing. zone-brief 20 marks every run ("started-<part>" when a call
// arrives, "failed-<part>" with the error when it ends badly), so a missing stage is now reported as one of three things: it never
// started (Make did not call the engine), it started and failed (with the error), or it started and never finished (cut off, the time
// limit). "Make didn't start it" is only said when there is no start mark. A repair that keeps failing reports the engine's own error.
// v3 Nov 13: Victoria's writer can be rerun. Her morning now stores its calendar input and facts as stage "facts"
// (zone-brief 19), so when that is there and the brief is not published, this calls zone-brief ?part=write { resume: true }, the same
// way Claire's write is rerun from her stored research; v2 Oct 30: its notes also go out as Zone notifications through zone-notify — "fixed" respects the person's switch,
// "incomplete" always goes to Claire; v1 Oct 30): checks each person's morning and repairs what's missing, one stage per run so a run stays well under the
// platform's time limit. pg_cron calls it every 15 minutes from 5:00 to 7:45am Central; it only acts between 5:10 and 7:30am Central.
// Repairs, in order: Gita and recovery readings (both skip if done or switched off),
// then Claire's research (v5, from the stored input) -> write -> radio -> finish and Victoria's facts (v6, from the stored input) -> write -> radio.
// When there is no stored input (Make never called the engine) nothing can be rebuilt here; if it's still missing at 6:00 it alerts. State per person per day lives in zone_brief_runs
// stage "watchdog" ({ repaired: [...], notified, alerted }). It pushes once when it fixed things, or once if it couldn't.
//   POST (x-zone-key) {}  (or { force: true } to run outside the window, { person } to limit)
import { createClient } from "npm:@supabase/supabase-js@2";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const TZ = "America/Chicago";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const nowCT = () => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }; };
const clock = (iso: string) => { try { return new Date(iso).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).replace(/[  ]/g, " ").replace(" AM", "am").replace(" PM", "pm"); } catch { return "?"; } };
// v4: why a stage that only Make can start is missing, from zone-brief's marks
export const why = (S: Record<string, any>, part: string, what: string, scenario: string) => {
  const st = S[`started-${part}`], f = S[`failed-${part}`];
  const cant = "It needs the calendars Make sends, so it can't be rebuilt from here: run the scenario again in Make.";
  if (!st?.at) return `${what} did not start: Make scenario ${scenario} never called the engine this morning. ${cant}`;
  if (f?.at && f.at >= st.at) return `${what} started at ${clock(st.at)} and failed: ${String(f.error || "no error text").slice(0, 200)}. ${cant}`;
  return `${what} started at ${clock(st.at)} and never finished: it was cut off before it could save anything, most likely by the 150-second limit. ${cant}`;
};
Deno.serve(async (req) => {
  const t0 = Date.now(); const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!); const log: string[] = [];
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    if (!KEY || req.headers.get("x-zone-key") !== KEY) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({})); const { date, min } = nowCT();
    if (!body.force && (min < 5 * 60 + 10 || min > 7 * 60 + 30)) return json({ ok: true, skipped: "outside 5:10-7:30 CT", date });
    const call = async (path: string, b: unknown, ms = 140000) => { const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms); try { const r = await fetch(`${BASE}/${path}`, { method: "POST", signal: ctl.signal, headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify(b) }); const t = await r.text(); let d: any = t; try { d = JSON.parse(t); } catch { /* text */ } return { ok: r.ok && d?.ok !== false, d }; } catch (e) { return { ok: false, d: String((e as Error).message || e) }; } finally { clearTimeout(tm); } };
    const notify = async (person: string, key: string, title: string, msg: string) => { try { await call("zone-notify?part=send", { person, key, title, body: msg, tag: `watchdog-${key}` }, 30000); } catch { /* */ } };
    // v5: the stored calendar input is large, so only whether it is there is read, never its data
    const stages = async (person: string) => { const { data } = await sb.from("zone_brief_runs").select("stage,data").eq("person", person).eq("date", date).neq("stage", "input"); const m: Record<string, any> = {}; for (const r of data || []) m[r.stage] = r.data; const { count } = await sb.from("zone_brief_runs").select("stage", { count: "exact", head: true }).eq("person", person).eq("date", date).eq("stage", "input"); if (count) m.input = true; return m; };
    const people = body.person ? [String(body.person)] : ["claire", "victoria"]; const out: any = {};
    for (const person of people) {
      const S = await stages(person); const W = S.watchdog || { repaired: [], notified: false, alerted: false }; const did: string[] = [];
      const save = async () => { await sb.from("zone_brief_runs").upsert({ person, date, stage: "watchdog", data: W, at: new Date().toISOString() }, { onConflict: "person,date,stage" }); };
      // 1. readings (cheap; each skips if already written or switched off)
      const g = await call("zone-gitawrite", { person }, 60000); if (g.ok && g.d?.log && !g.d?.skipped) did.push("Gita reading");
      const r = await call("zone-recovery?part=write", { person }, 60000); if (r.ok && r.d?.n && !r.d?.skipped) did.push("daily reading");
      // 2. the brief and the radio, one missing stage per run
      let missing = "", upstream = "";
      if (person === "claire") {
        if (!S.research) {
          const rs = S["research-start"]; const rsMin = rs?.at ? (Date.now() - Date.parse(rs.at)) / 60000 : -1; // v8
          if (rs?.at && rsMin < 20) { missing = "research"; log.push(`claire research: in progress, jobs started ${Math.round(rsMin)} min ago`); }
          else if (rs?.at && (rsMin < 40 || !S.input)) { missing = "research"; const x = await call("zone-brief?part=research-finish", { person, jobs: true }, 60000); if (x.ok && x.d?.state === "done") did.push("research"); else log.push(`claire research finish: ${x.ok ? `${x.d?.state}${x.d?.open ? ` (${x.d.open} job${x.d.open === 1 ? "" : "s"} still working)` : ""}` : JSON.stringify(x.d).slice(0, 120)} after ${Math.round(rsMin)} min`); }
          else if (S.input) { missing = "research"; if (Date.now() - t0 < 30000) { const x = await call("zone-brief?part=research", { person, resume: true, jobs: false }); if (x.ok) did.push("research"); else log.push(`claire research: ${JSON.stringify(x.d).slice(0, 160)}`); } else log.push("claire research: left for the next run (this one is already 30s in)"); } // v5: rerun her research from the stored calendars
          else upstream = why(S, "research", "Claire's morning research", "6726997");
        }
        else if (!S.published) { missing = "brief"; if (Date.now() - t0 < 30000) { const w = await call("zone-brief?part=write", { person }); if (w.ok) did.push("brief"); else log.push(`claire write: ${JSON.stringify(w.d).slice(0, 160)}`); } }
        else if (!S["radio-sent"] && !S.radio) { missing = "radio"; const x = await call("zone-brief?part=radio", { person }); if (x.ok) did.push("radio"); else log.push(`claire radio: ${JSON.stringify(x.d).slice(0, 160)}`); }
        else if (!S.finished) { missing = "finish"; const x = await call("zone-brief?part=finish", { person, moved: false }); if (x.ok) did.push("index rebuild"); }
      } else {
        if (S.published) { if (!S.radio) { missing = "radio"; const x = await call("zone-brief?part=radio", { person }); if (x.ok) did.push("radio"); else log.push(`victoria radio: ${JSON.stringify(x.d).slice(0, 160)}`); } }
        else if (S.facts) { missing = "brief"; if (Date.now() - t0 < 30000) { const w = await call("zone-brief?part=write", { person, resume: true }); if (w.ok) did.push("brief"); else log.push(`victoria write: ${JSON.stringify(w.d).slice(0, 160)}`); } else log.push("victoria write: left for the next run (this one is already 30s in)"); } // v3: rerun her writer from the stored facts
        else if (S.input) { missing = "facts"; if (Date.now() - t0 < 30000) { const x = await call("zone-brief?part=facts", { person, resume: true }); if (x.ok) did.push("facts"); else log.push(`victoria facts: ${JSON.stringify(x.d).slice(0, 160)}`); } else log.push("victoria facts: left for the next run (this one is already 30s in)"); } // v6: rerun her facts from the stored calendars
        else upstream = why(S, "facts", "Victoria's brief (its facts step)", "6666311");
      }
      W.repaired = [...new Set([...(W.repaired || []), ...did])];
      // 3. tell someone, once
      const S2 = await stages(person); const complete = person === "claire" ? !!(S2.published && (S2["radio-sent"] || S2.radio) && S2.finished) : !!(S2.published && S2.radio);
      const who = person === "claire" ? "Claire" : "Victoria";
      if (complete && W.repaired.length && !W.notified) { W.notified = true; const m = `Repaired: ${W.repaired.join(", ")}. Everything's in place now.`; try { await sb.rpc("zone_push", { p_title: `The Zone fixed ${who}'s morning`, p_message: m, p_priority: 2, p_tags: "wrench" }); } catch { /* */ } await notify(person, "fixed", "The Zone fixed your morning", m); }
      if (!complete && !W.alerted && (upstream ? min >= 6 * 60 : min >= 7 * 60)) { W.alerted = true; const part = missing === "brief" ? "write" : missing === "index rebuild" ? "finish" : missing; const f = S2[`failed-${part}`]; const m = upstream || `Still missing: ${missing || "a stage"} after repairs.${f?.error ? ` Last error (${clock(f.at)}): ${String(f.error).slice(0, 220)}` : ` ${log.join(" · ").slice(0, 300)}`}`; try { await sb.rpc("zone_push", { p_title: `The Zone: ${who}'s morning is incomplete`, p_message: m, p_priority: 4, p_tags: "warning" }); } catch { /* */ } await notify("claire", "", `${who}'s morning is incomplete`, m); }
      await save(); out[person] = { complete, did, missing: missing || null, upstream: upstream || null };
    }
    return json({ ok: true, date, minute: min, out, log, ms: Date.now() - t0 });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e), log }, 500); }
});
