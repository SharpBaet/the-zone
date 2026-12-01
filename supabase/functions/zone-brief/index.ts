// zone-brief v26 (Nov 21, long runs rebuild, Phase 2): Claire's research as zone-ai background jobs behind a switch (off by default), and a new
// ?part=research-finish that zone-ai calls back; see claire.ts and jobs.ts. Victoria's side is unchanged. research-finish leaves started-/failed- marks too.
// zone-brief v3 (Oct 21; v3: Claire too, see claire.ts; v2: dry runs are stored as dry-* stages): the morning engine. One function that runs a person's brief from the calendar data Make hands it,
// using the prompts in zone_prompts (through zone-ai) and the existing building blocks (zone-owners, zone-vbrief facts/publish,
// zone-gita, zone-recs, zone-radio). Make only fetches Google calendars and calls this twice.
//   POST ?part=write  (x-zone-key) { person, personal: [events], fam: [events], dry?: true }
//        -> decides Fam owners, computes facts, writes the brief, publishes it (unless dry) and attaches the Gita.
//   POST ?part=radio  (x-zone-key) { person, dry?: true }
//        -> writes the radio script from today's stored facts + brief, fact-checks it, and hands it to zone-radio (unless dry).
// Each stage is stored in zone_brief_runs (person, date, stage, data) so the radio step finds what write produced and nothing
// is held in Make. v1 supports Victoria (zone-vbrief); Claire's engine lands next. v8 (Oct 24): Claire's spoilers list, see claire.ts.
// v10 (Oct 27): the radio script's title and description are the first two non-empty lines (splitScript); the writer leaves a blank line
// after the title, which made the description the opening sentence of every episode and left the feed's description empty.
// v11 (Oct 27): Victoria's radio also gets GITA ALREADY AIRED (the same day number read in full on an earlier episode), like Claire's v9.
// v12 (Oct 27): Victoria's radio also gets TODAY'S RECOVERY READING and RECOVERY ALREADY AIRED, from zone_recovery_written (her own day count of the same book).
// v13 (Oct 29): ?part=refresh for Claire (see refresh.ts): the 4pm re-read of her calendars rewrites Work Week and Week Events on today's row.
// v14 (Oct 31): Birdie's "at camp" status (zone_config birdie_away, set from the app through zone-birdie) goes to every writer as BIRDIE;
// while she's away the briefs and radio leave out her walks, meals and walk timing, and Claire's walk isn't moved (see claire.ts).
// v15 (Nov 2): Claire's planner gets the size and energy of her picked tasks (zone-list 11 sizes), see claire.ts.
// v16 (Nov 2): every zone-ai call is retried once after 4s when the first try fails (the edge runtime returns 503 to one of the
// parallel researchers now and then; a dry research run lost research.sports that way), in both engines.
// v18 (Nov 13): works with zone-ai 3, which now retries an unavailable / overloaded / rate-limited AI service itself (3s, 8s, 15s, 25s, 40s).
// ai() sends budget_ms (the time this worker has left, less 15s) so those retries end before this function is killed, and does NOT
// run its own 4s retry when zone-ai answers final: true, so the two never multiply. The 4s retry stays for the case it was made for:
// the edge runtime failing to reach zone-ai at all. Claire's research now returns only once its worker is 80s old, so the write call
// that Make sends next always gets a fresh worker with the full 150s (on Nov 8 and Nov 13 write landed on the research worker at
// about 66s old and was killed at 150s, mid-writer). Every run's log starts with the worker's age.
// v19 (Nov 13): Victoria's morning is two stored stages, like Claire's. ?part=facts { person, personal, fam } decides Fam owners, computes
// the facts, reads the Gita and past picks, and saves all of it WITH the calendar input as stage "facts" before any writer runs.
// ?part=write { person, resume: true } (or any write call without calendars) starts from that stored stage: writer -> publish. If the
// writer already ran but publishing failed, it publishes the stored text without writing again. So zone-watchdog 3 can rerun her
// writer without Make. Make 6666311 now calls facts, then write. A write call that still carries calendars does both in one go, as before.
// facts holds its answer until the worker is 80s old when it finished between 40s and 80s, so write never starts on a half-spent worker.
// v20 (Nov 14): every real run of research, facts, write, radio or finish leaves two small marks in zone_brief_runs so zone-watchdog 4 can
// say what actually happened: stage "started-<part>" { at, worker_age_s } when the call arrives, and stage "failed-<part>" { at, error, log }
// when it ends in an error. A part that has started-, no failed- and no result was cut off (the time limit). Dry runs leave no marks.
// v24 (Nov 19): every call to another Zone function has a time limit (call(): 60s unless it asks for more, never past this worker's 144s);
// a call that runs out of time comes back not ok instead of hanging. Victoria's calendars are stored as stage "input" the moment facts (or a
// write that carries calendars) arrives, before anything that can stall, and ?part=facts { person, resume: true } runs from that stored
// input, so zone-watchdog 7 can rebuild her facts without Make. Claire's side of v23 and v24 is in claire.ts.
// v17 (Nov 12): Claire's work-calendar events of four hours or more (all-day office hours, a hold) are a backdrop, not a meeting; see claire.ts and refresh.ts.
import { createClient } from "npm:@supabase/supabase-js@2";
import { claire, setKeys, setClock, splitScript, birdieAway, BIRDIE_LABEL } from "./claire.ts";
import { refresh } from "./refresh.ts";
const TZ = "America/Chicago";
const BOOT = Date.now(); // v18: when this worker started. Supabase ends a worker 150s after boot (not after the request starts) and reuses it for new requests until it is 75s old.
const HOLD_FROM_MS = 40000, HOLD_UNTIL_MS = 80000; // v19: see facts
const AI_UNTIL_MS = 135000; // v18: zone-ai may retry until this worker is 135s old; the last 15s are kept for publishing
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im16b2ZtcGJrbXducGFidHdoeXRrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA0NDIyMjAsImV4cCI6MjEwNjAxODIyMH0.7Kw-nrbDeOAfII9AfqDuaeLeLAaj39OGOBmnAfj0538";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const longDate = () => new Date().toLocaleDateString("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric", year: "numeric" });
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));
let KEY = "";
const CALL_MS = 60000, WORKER_END_MS = 144000; // v24: see claire.ts call()
// v25 (Nov 20): the time marks run from the start of the REQUEST, not from the worker's boot. On Supabase Pro (since Nov 19) a worker lives
// 400s and takes new requests when it is far older than 75s, while each request must still answer within 150s. On Nov 20 Claire's write
// landed on the research worker at 100s old; "never past the worker's 144th second" left the writer 44s, then 3s, and write failed (Make's
// retry saved the morning). until(ms) is "ms into this request", and never later than the worker's own end (390s, same spacing kept).
let REQ = BOOT; const LIFE_MS = 390000;
const until = (ms: number) => Math.min(REQ + ms, BOOT + LIFE_MS - (WORKER_END_MS - ms));
async function call(path: string, body: unknown, opts: { anon?: boolean; text?: boolean; ms?: number } = {}) {
  const ms = Math.min(opts.ms ?? CALL_MS, Math.max(3000, until(WORKER_END_MS) - Date.now()));
  try {
    const r = await fetch(`${BASE}/${path}`, { method: "POST", signal: AbortSignal.timeout(ms), headers: { "Content-Type": "application/json", ...(opts.anon ? { Authorization: `Bearer ${ANON}`, apikey: ANON } : { "x-zone-key": KEY }) }, body: JSON.stringify(body) });
    const t = await r.text(); if (opts.text) return { ok: r.ok, data: t };
    try { return { ok: r.ok, data: JSON.parse(t) }; } catch { return { ok: r.ok, data: t }; }
  } catch (e: any) { const fn = path.split("?")[0]; const slow = e?.name === "TimeoutError" || e?.name === "AbortError"; return { ok: false, data: (slow ? `no answer from ${fn} in ${Math.round(ms / 1000)}s` : `could not reach ${fn}: ${String(e?.message || e).slice(0, 80)}`) as any }; }
}
async function ai(key: string, person: string, messages: any[], extra: Record<string, unknown> = {}) {
  let last = ""; // v16: one retry after 4s, v18: only when zone-ai itself never answered (it does its own spaced retries now and says final: true)
  for (let i = 0; i < 2; i++) { const budget_ms = Math.max(1000, until(AI_UNTIL_MS) - Date.now()); const { ok, data } = await call("zone-ai", { key, person, messages, budget_ms, ...extra }, { ms: 150000 }); if (ok && data?.ok) return data as { text: string; json?: any; stop: string; in: number; out: number; searches: number; ms: number }; last = (data && typeof data === "object" && data.error) ? String(data.error) : `zone-ai ${typeof data === "string" ? data.slice(0, 60) : "failed"}`; if (data && typeof data === "object" && data.final) { last += ` (zone-ai gave up after ${data.tries} ${data.tries === 1 ? "try" : "tries"}: ${data.gave_up || "?"})`; break; } if (i === 0) await new Promise((r) => setTimeout(r, 4000)); }
  throw new Error(`${key}: ${last || "ai call failed"}`);
}
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const t0 = Date.now(); REQ = t0; setClock(t0); const log: string[] = [`worker ${Math.round((t0 - BOOT) / 1000)}s old`]; // v25: the request clock
  let person = "", part = "", date = today(), dry = false;
  const mark = async (stage: string, data: unknown) => { try { await sb.from("zone_brief_runs").upsert({ person, date, stage, data, at: new Date().toISOString() }, { onConflict: "person,date,stage" }); } catch { /* a mark must never stop a run */ } }; // v20
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    KEY = k?.value || ""; if (!KEY || req.headers.get("x-zone-key") !== KEY) return json({ error: "not allowed" }, 401);
    part = new URL(req.url).searchParams.get("part") || "write";
    const body: any = await req.json().catch(() => ({}));
    person = String(body.person || "victoria").toLowerCase(); date = today(); dry = !!body.dry;
    const MARKED = ["research", "research-finish", "facts", "write", "radio", "finish"].includes(part) && ["claire", "victoria"].includes(person) && !dry;
    if (MARKED) await mark(`started-${part}`, { at: new Date().toISOString(), worker_age_s: Math.round((t0 - BOOT) / 1000) }); // v20
    if (person === "claire" && part === "refresh") { const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim(); const out = await refresh(body, KEY, NK, log); return json({ ...out, log, ms: Date.now() - t0 }, out.ok ? 200 : 500); } // v13
    if (person === "claire") { setKeys(KEY, (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim()); return await claire(part, body, dry, sb, log); }
    if (person !== "victoria") return json({ error: "unknown person" }, 400);
    const st = (stage: string) => (dry ? `dry-${stage}` : stage); // dry runs keep their own rows, so they can be inspected without touching the real ones
    const save = async (stage: string, data: unknown) => { await sb.from("zone_brief_runs").upsert({ person, date, stage: st(stage), data, at: new Date().toISOString() }, { onConflict: "person,date,stage" }); };
    const load = async (stage: string) => { const { data } = await sb.from("zone_brief_runs").select("data").eq("person", person).eq("date", date).eq("stage", st(stage)).maybeSingle(); return data?.data; };
    const birdie = await birdieAway(sb, date); if (birdie !== "none") log.push("birdie at camp"); // v14

    // v19: everything the writer needs, gathered and stored as its own stage (with the calendar input) before any writer runs
    const gather = async () => {
      // v24: the calendars are stored first (stage "input"); with resume: true they are read back from there (always the real row, also on a dry run)
      let inp: any = body;
      if (body.resume) { const { data: stored } = await sb.from("zone_brief_runs").select("data").eq("person", person).eq("date", date).eq("stage", "input").maybeSingle(); inp = stored?.data; if (!inp) throw new Error("facts resume: no stored calendar input for today"); log.push(`resumed from the input stored at ${inp.at || "?"}`); }
      const personal = Array.isArray(inp.personal) ? inp.personal : [], famAll = Array.isArray(inp.fam) ? inp.fam : [];
      if (!body.resume && !dry && (Array.isArray(body.personal) || Array.isArray(body.fam))) { try { await sb.from("zone_brief_runs").upsert({ person, date, stage: "input", data: { at: new Date().toISOString(), personal, fam: famAll }, at: new Date().toISOString() }, { onConflict: "person,date,stage" }); } catch { log.push("input not stored"); } }
      // 1. whose Fam events
      const own = await call("zone-owners", { person, fam: famAll }); const fam = own.ok && Array.isArray(own.data?.fam) ? own.data.fam : famAll;
      const partnerLines = own.ok && Array.isArray(own.data?.partner_lines) && own.data.partner_lines.length ? own.data.partner_lines.join("\n") : "none"; log.push(`owners ${own.ok ? "ok" : "fallback"}`);
      // 2. facts (calendars, work meetings, weather, ESPN)
      const f = await call("zone-vbrief?part=facts", { personal, fam }); if (!f.ok) throw new Error(`facts: ${str(f.data).slice(0, 200)}`);
      const facts = f.data; log.push("facts ok");
      // 3. the Gita reading and past recommendations
      const g = await call("zone-gita?part=stored", { person, date }, { text: true }); let gita = g.ok && g.data.trim() ? g.data.trim() : "none";
      if (gita === "none") { await call("zone-gitawrite", { person }, { ms: 90000 }); const g2 = await call("zone-gita?part=stored", { person, date }, { text: true }); if (g2.ok && g2.data.trim() && g2.data.trim() !== "none") gita = g2.data.trim(); log.push(`gita self-heal ${gita !== "none" ? "ok" : "failed"}`); } // v7
      const rc = await call("zone-recs", { person, days: 30 }, { text: true }); const recs = rc.ok && rc.data.trim() ? rc.data.trim() : "none"; log.push(`gita ${gita === "none" ? "none" : "yes"} · recs ${recs === "none" ? "none" : "listed"}`);
      const F = { personal, fam, partnerLines, facts, gita, recs, at: new Date().toISOString() };
      await save("facts", F); log.push(`facts stored ${Math.round((Date.now() - t0) / 1000)}s`);
      return F;
    };

    if (part === "facts") {
      const F = await gather();
      if (!dry && !body.resume) { const age = Date.now() - BOOT; if (age > HOLD_FROM_MS && age < HOLD_UNTIL_MS) { await new Promise((r) => setTimeout(r, HOLD_UNTIL_MS - age)); log.push(`held ${Math.round((HOLD_UNTIL_MS - age) / 1000)}s so write gets a fresh worker`); } }
      return json({ ok: true, dry, person, date, log, facts_keys: Object.keys(F.facts || {}), events: { personal: F.personal.length, fam: F.fam.length }, ms: Date.now() - t0 });
    }

    if (part === "write") {
      // v19: with calendars in the body this gathers first (the old one-call morning); without them, or with resume: true, it starts from the stored stage
      const resume = !!body.resume || !(Array.isArray(body.personal) || Array.isArray(body.fam));
      let F: any;
      if (resume) { F = await load("facts"); if (!F) return json({ ok: false, error: "no facts stored for today; the facts step has to run first (it needs the calendars Make sends)", log }, 409); log.push("from stored facts");
        if (F.gita === "none") { const g = await call("zone-gita?part=stored", { person, date }, { text: true }); if (g.ok && g.data.trim() && g.data.trim() !== "none") F.gita = g.data.trim(); } }
      else F = await gather();
      const { facts, partnerLines, gita, recs } = F;
      // 4. the writer
      const factsText = `FACTS:\n${JSON.stringify(facts)}\n\nCLAIRE TODAY (on the shared Fam calendar but Claire's own, not Victoria's schedule; mention in one line at most, never as her plans): ${partnerLines}\n\n${BIRDIE_LABEL} ${birdie}`;
      const done = resume ? await load("write") : null; // v19: written earlier today but not published: publish that text, don't write again
      const w = done?.writer ? { text: String(done.writer), in: done.usage?.in, out: done.usage?.out, searches: done.usage?.searches, ms: done.usage?.ms || 0 } : await ai("brief.writer", person, [factsText, "ALREADY RECOMMENDED (last month; never repeat any of these):", recs, "TODAY'S GITA READING (JSON; none = no reading today):", gita], { search: 6 });
      if (done?.writer) log.push("writer text reused from the stored write stage");
      log.push(`writer ${w.out} tokens · ${w.searches} searches · ${Math.round(w.ms / 1000)}s`);
      if (!w.text.trim()) throw new Error("the writer returned no text");
      await save("write", { facts, factsText, writer: w.text, gita, recs, partnerLines, birdie, usage: { in: w.in, out: w.out, searches: w.searches, ms: w.ms } });
      if (dry) return json({ ok: true, dry: true, person, date, log, facts_keys: Object.keys(facts || {}), writer: w.text.slice(0, 1500), ms: Date.now() - t0 });
      // 5. publish + attach the Gita
      const pub = await call("zone-vbrief?part=publish", { facts, writer: w.text }); log.push(`publish ${pub.ok ? "ok" : "FAILED"}`); if (!pub.ok) throw new Error(`publish: ${str(pub.data).slice(0, 200)}`);
      const at = await call("zone-gita?part=attach", { person, date }); log.push(`gita attached ${at.ok && at.data?.wrote ? "yes" : "no"}`);
      await save("published", { at: new Date().toISOString(), publish: pub.data });
      return json({ ok: true, person, date, log, resumed: resume || undefined, ms: Date.now() - t0 });
    }

    if (part === "radio") {
      const w = await load("write"); if (!w) return json({ ok: false, error: "no brief written today yet; run write first" }, 409);
      // v11: did this Gita day already air in full on an earlier episode? Then the script only reminds her.
      let gitaAired = "none";
      try { const g = JSON.parse(w.gita); if (g?.n && !g.review) { const { data } = await sb.from("zone_gita_days").select("date,gita").eq("person", person).lt("date", date).order("date", { ascending: false }).limit(14); const hit = (data || []).find((r: any) => { try { const o = typeof r.gita === "string" ? JSON.parse(r.gita) : r.gita; return o && o.n === g.n && !o.review; } catch { return false; } }); if (hit) gitaAired = `Day ${g.n} was already read in full on ${hit.date}`; } } catch { /* none */ }
      // v12: today's recovery reading (her own day count of the book), and whether that day already aired
      let recovery = "none", recoveryAired = "none";
      try { const { data: rw } = await sb.from("zone_recovery_written").select("n,book,written").eq("person", person).eq("date", date).maybeSingle(); if (rw?.written) { recovery = JSON.stringify(rw.written); const { data } = await sb.from("zone_recovery_written").select("date").eq("person", person).eq("book", rw.book).eq("n", rw.n).lt("date", date).order("date", { ascending: false }).limit(1); if (data?.[0]) recoveryAired = `Day ${rw.n} of ${rw.written.book_title || "the book"} was already read in full on ${data[0].date}`; } } catch { /* none */ }
      log.push(`gita aired ${gitaAired === "none" ? "no" : "yes"} · recovery ${recovery === "none" ? "none" : "yes"} · recovery aired ${recoveryAired === "none" ? "no" : "yes"}`);
      const script = await ai("brief.radio", person, [`Today is ${longDate()}.`, w.factsText, "TODAY'S BRIEF (JSON, written this morning):", `Brief JSON follows. ${w.writer}`, "TODAY'S GITA READING (JSON; none = no reading today):", w.gita, "GITA ALREADY AIRED (none = first airing):", gitaAired, "TODAY'S RECOVERY READING (JSON text: book_title, cite, n, total, ref, title, word, reflection, try, journal, check, paras; none = no reading today):", recovery, "RECOVERY ALREADY AIRED (none = first airing):", recoveryAired, BIRDIE_LABEL, birdie, "Write today's Zone Radio episode now."], { thinking: false });
      log.push(`radio ${script.out} tokens · ${Math.round(script.ms / 1000)}s`);
      const { title, summary, script: text } = splitScript(script.text); // v10
      if (!title || !text) throw new Error("the radio writer returned an empty script");
      let fixes: any[] = [];
      try { const fc = await ai("brief.factcheck", person, ["SOURCES · FACTS:", w.factsText, "SOURCES · TODAY'S BRIEF (JSON):", `Brief JSON follows. ${w.writer}`, "SOURCES · TODAY'S GITA READING (JSON):", w.gita, "SOURCES · TODAY'S RECOVERY READING (JSON text):", recovery, "SCRIPT:", text]); const m = fc.text.match(/\[[\s\S]*\]/); fixes = m ? JSON.parse(m[0]) : []; log.push(`factcheck ${fixes.length} fixes`); } catch (e) { log.push(`factcheck skipped: ${String((e as Error).message).slice(0, 80)}`); }
      await save("radio", { title, summary, script: text, fixes, gitaAired, recoveryAired });
      if (dry) return json({ ok: true, dry: true, person, date, log, title, summary, script: text.slice(0, 1200), fixes, ms: Date.now() - t0 });
      const r = await call("zone-radio", { person, date, title, summary, script: text, fixes }, { anon: true }); log.push(`zone-radio ${r.ok ? "ok" : "FAILED"}`);
      return json({ ok: r.ok, person, date, log, title, ms: Date.now() - t0 });
    }
    return json({ error: "unknown part" }, 400);
  } catch (e) {
    const msg = String((e as Error).message || e); log.push(`ERROR ${msg}`);
    if (["research", "research-finish", "facts", "write", "radio", "finish"].includes(part) && ["claire", "victoria"].includes(person) && !dry) await mark(`failed-${part}`, { at: new Date().toISOString(), error: msg.slice(0, 500), log }); // v20
    try { await sb.rpc("zone_push", { p_title: "The Zone: brief engine error", p_message: `${msg}\n${log.join(" · ")}`, p_priority: 4, p_tags: "warning" }); } catch { /* */ }
    return json({ ok: false, error: msg, log, ms: Date.now() - t0 }, 500);
  }
});
