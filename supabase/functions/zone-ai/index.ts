// zone-ai v7 (Nov 21, long runs rebuild, phase 2): a caller may pin a prompt version with version: <n> in the body. That exact row
// (the person's own first, else the shared '*' row) is used whether or not it is active, so a new prompt can be tried on a dry run
// while the live morning keeps the active one. No version in the body = the highest active version, as before.
// zone-ai v6 (Nov 20, long runs rebuild, phase 1): background jobs, for calls longer than one request may wait (150s on every plan; a worker
// lives 400s on Pro). Nothing changes for a caller that does not ask for it.
//   POST { ...the usual body, async: true, callback?: { path: "zone-x?part=y", body?: {...} } }
//        -> stores a row in zone_jobs (kind = the prompt key, input = this body), answers 202 { ok, job, status } at once, runs the call in the
//           background on this worker, and writes the usual answer to the row (status done, result) or the reason (status failed, error).
//           When the job ends, callback.path (another Zone function) is called with { ...callback.body, job, job_ok }.
//           need_ms (default 150000) is how long the job may take: when this worker has less than that left before its 400s limit, the job is
//           stored as "queued" and the sweep starts it on a later call. Send need_ms for anything longer than 150s (360000 at most; a job that
//           stays queued for 15 minutes is failed).
//   POST ?part=job   { id, result?: true }  -> the job's row (with input and result when result is true)
//   POST ?part=run   { id }                 -> starts a queued job (used by the sweep)
//   POST ?part=sweep                        -> job zone-jobs-sweep, every minute: a job still "running" after its worker's limit was cut off, so it
//           is queued again and started; a queued job is started; after 3 starts it is failed (and its callback told).
// A job's retries may run for the worker's whole life; budget_ms and the caller hanging up do not apply to it. A waiting caller's retries now
// end at 142s into the REQUEST or the worker's end, whichever is first (v5 ended them when the worker was 142s old, which on Pro's reused
// workers could leave no retries at all).
// Learned in the first long test (a 264s research call): Supabase sends "beforeunload" well BEFORE the worker ends, so a job must not be
// queued again on that signal (it was, and ran twice). Only the sweep decides a job was cut off, from worker_dies_at. A run that has been
// superseded (the row's attempts moved on) does not write its result or call back.
// zone-ai v5 (Nov 14: the two testing switches that v3 and v4 carried are removed; nothing else changed).
// v4 (Nov 13: every failure leaves a row. Each try writes its row to zone_ai_calls BEFORE it calls the AI service, marked
// "in flight", and rewrites it when the try ends: tokens for a good one, the error for a bad one, whether the error came back as JSON,
// as an error page, or as a thrown network error. A row still marked "in flight" minutes later means the worker was killed mid-call
// (nothing can run at that moment, so the row written beforehand is the only trace in the table; on shutdown the runtime is also asked,
// best effort, to rewrite open rows as "killed mid-call"). A missing prompt, a missing API key and a crash inside this function are
// logged too. ms on a row is now that try's own length.
// v3 Nov 13: outlasts a short AI-service outage. A try that fails with unavailable / overloaded / rate-limited, a network
// error or a non-JSON error page is retried after 3s, 8s, 15s, 25s, 40s (see retry.ts), inside the time this worker has left.
// Supabase kills a worker 150s after it BOOTS, not after the request starts, and reuses a worker for new requests until it is 75s old,
// so the clock here runs from BOOT. Callers may send budget_ms (how long they can still wait); the earlier of the two ends the retries.
// A failure answer now carries final: true, tries, waited_ms and gave_up, so a caller with its own retry does not start the ladder again.
// v2 Oct 30: Sonnet 5.5 rules — "thinking off" is sent as {type:"between_tools"} on models that want it, and a forced tool_choice falls back
// to "auto" with the tool still offered, retrying once if the model answers without calling it; v1 Oct 21): one place that runs a Zone prompt.
// Reads the prompt from zone_prompts (highest active version, the person's own first), calls the Anthropic Messages API (ANTHROPIC_API_KEY
// secret), handles web search and tool-forced JSON, and returns text.
//   POST (x-zone-key) { key: "research.news", person: "claire", messages: [{type:"text", text:"..."}, ...] | "plain text",
//                       search?: number (max web searches; 0 = none), tool?: {name, description, input_schema} (forces a tool call,
//                       returns its input as JSON), model?, max_tokens?, thinking?: false, budget_ms?: number, version?: number (v7) }
// -> { ok, text, json?, stop, in, out, searches, model, version, ms, tries, worker_age_ms }
//    on failure, 502 { ok: false, error, final: true, tries, waited_ms, gave_up: "tries" | "time" | "caller gone" | "not retryable" }
// Every call is logged to zone_ai_calls (key, person, model, tokens, searches, stop, ms, error) for cost and health; each try is its own row (v4).
import { createClient } from "npm:@supabase/supabase-js@2";
import { withRetry, classify, type Try, type State } from "./retry.ts";
const BOOT = Date.now(); // when this worker started
const WALL_MS = 400000, REQ_MS = 150000, NEED_MS = 150000, MARGIN_MS = 8000; // v6: the worker's limit on Pro, how long one request may go unanswered, how long a job is assumed to need unless it says (need_ms), and what we keep back
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const sbAdmin = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const IN_FLIGHT = "in flight (if this row still says this minutes later, the function was killed mid-call)";
const OPEN = new Map<number, number>(); // v4: rows of tries that have started and not finished (row id -> start time)
// v4: when the runtime announces a shutdown, mark whatever is still open. Best effort: a hard kill may not leave time for it.
addEventListener("beforeunload", (ev: any) => {
  if (!OPEN.size) return; const reason = String(ev?.detail?.reason || "shutdown"); const sb = sbAdmin();
  const p = Promise.all([...[...OPEN].map(([id, at]) => sb.from("zone_ai_calls").update({ error: `killed mid-call: worker shut down (${reason}) at ${Math.round((Date.now() - BOOT) / 1000)}s old`, ms: Date.now() - at }).eq("id", id) as any)]).catch(() => {});
  // @ts-ignore EdgeRuntime is provided by Supabase
  try { if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(p); } catch { /* */ }
});
const NEW_RULES = (m: string) => /claude-(sonnet|opus|haiku)-5-5|claude-fable|claude-mythos/i.test(m); // models that use the newer thinking / tool_choice rules
// --- v6: background jobs
const BASE = `${Deno.env.get("SUPABASE_URL")}/functions/v1`;
const JOBS = new Set<string>(); // jobs this worker is running in the background
const todayCT = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
async function callBack(sb: any, id: string, zkey: string, ok: boolean) {
  try {
    const { data: j } = await sb.from("zone_jobs").select("callback").eq("id", id).maybeSingle(); const cb = j?.callback;
    if (!cb || typeof cb.path !== "string" || !/^zone-[a-z0-9-]+(\?[\w=&.-]*)?$/.test(cb.path)) return;
    const r = await fetch(`${BASE}/${cb.path}`, { method: "POST", signal: AbortSignal.timeout(20000), headers: { "Content-Type": "application/json", "x-zone-key": zkey }, body: JSON.stringify({ ...(cb.body && typeof cb.body === "object" ? cb.body : {}), job: id, job_ok: ok }) });
    if (!r.ok) console.error(`zone-ai job ${id}: callback ${cb.path} answered ${r.status}`);
  } catch (e) { console.error(`zone-ai job ${id}: callback failed: ${String((e as Error).message || e)}`); }
}
async function finishJob(sb: any, id: string, attempt: number, core: () => Promise<Response>, zkey: string) {
  let b: any = null, status = 0;
  try { const r = await core(); status = r.status; b = await r.json(); } catch (e) { b = { ok: false, error: `zone-ai crashed: ${String((e as Error).message || e)}` }; }
  const ok = status === 200 && b?.ok === true;
  let mine = false; // only the newest start of a job may finish it
  try { const { data: u } = await sb.from("zone_jobs").update({ status: ok ? "done" : "failed", result: ok ? b : null, error: ok ? null : String(b?.error || `status ${status}`).slice(0, 500), finished_at: new Date().toISOString() }).eq("id", id).eq("attempts", attempt).eq("status", "running").select("id"); mine = !!u?.length; } catch (e) { console.error(`zone-ai job ${id}: could not save the result: ${String((e as Error).message || e)}`); }
  if (!mine) { console.error(`zone-ai job ${id}: start ${attempt} finished but the row had moved on; result dropped`); return; }
  console.log(`zone-ai job ${id} ${ok ? "done" : "failed"} with the worker ${Math.round((Date.now() - BOOT) / 1000)}s old`);
  await callBack(sb, id, zkey, ok);
}
async function sweep(sb: any, zkey: string) {
  const out = { ok: true, open: 0, requeued: 0, started: 0, failed: 0 }; const now = Date.now();
  const { data: rows } = await sb.from("zone_jobs").select("id,status,attempts,worker_dies_at,started_at,created_at").in("status", ["running", "queued"]).order("created_at").limit(50);
  for (const j of rows || []) {
    out.open++; const cut = j.status === "running";
    if (cut && (!j.worker_dies_at || now < Date.parse(j.worker_dies_at) + 15000)) continue; // its worker may still be alive
    if (!cut && now - Date.parse(j.started_at || j.created_at) < 20000) continue; // only just queued
    if (!cut && now - Date.parse(j.started_at || j.created_at) > 900000) { const { data: u } = await sb.from("zone_jobs").update({ status: "failed", error: "queued for 15 minutes without a worker that had the time it needs", finished_at: new Date().toISOString() }).eq("id", j.id).eq("status", "queued").select("id"); if (u?.length) { out.failed++; await callBack(sb, j.id, zkey, false); } continue; }
    if ((j.attempts || 0) >= 3) { const { data: u } = await sb.from("zone_jobs").update({ status: "failed", error: "its worker ended before it finished, 3 times", finished_at: new Date().toISOString() }).eq("id", j.id).eq("status", j.status).select("id"); if (u?.length) { out.failed++; await callBack(sb, j.id, zkey, false); } continue; }
    if (cut) { const { data: u } = await sb.from("zone_jobs").update({ status: "queued", error: "its worker ended before it finished; queued again" }).eq("id", j.id).eq("status", "running").select("id"); if (!u?.length) continue; out.requeued++; }
    try { const r = await fetch(`${BASE}/zone-ai?part=run`, { method: "POST", signal: AbortSignal.timeout(20000), headers: { "Content-Type": "application/json", "x-zone-key": zkey }, body: JSON.stringify({ id: j.id }) }); const d = await r.json().catch(() => ({})); if (d?.status === "running") out.started++; } catch { /* the next sweep tries again */ }
  }
  return out;
}
Deno.serve(async (req) => {
  const t0 = Date.now(); const age0 = t0 - BOOT;
  const sb = sbAdmin(); let key = "", person = "", modelName = "";
  const note = async (error: string) => { try { if (key) await sb.from("zone_ai_calls").insert({ key, person, model: modelName || null, error: error.slice(0, 300), ms: Date.now() - t0 }); } catch { /* */ } }; // v4: failures outside a try
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    let body: any = await req.json().catch(() => ({}));
    // v6: background jobs (see the header)
    const part = new URL(req.url).searchParams.get("part") || "";
    if (part === "sweep") return json(await sweep(sb, k.value));
    if (part === "job") { const { data: j } = await sb.from("zone_jobs").select(body.result ? "*" : "id,kind,person,date,status,error,attempts,created_at,started_at,finished_at,worker_dies_at").eq("id", String(body.id || "")).maybeSingle(); return j ? json({ ok: true, job: j }) : json({ ok: false, error: "no such job" }, 404); }
    let jobId: string | null = null; const diesAt = new Date(BOOT + WALL_MS).toISOString(); let attempt = 1;
    const left = BOOT + WALL_MS - 2 * MARGIN_MS - t0; const tooOld = (b: any) => left < Math.min(360000, Math.max(30000, Number(b?.need_ms) || NEED_MS)); // v6: does this worker have the time the job needs?
    if (part === "run") {
      const { data: j } = await sb.from("zone_jobs").select("id,input,attempts,status").eq("id", String(body.id || "")).maybeSingle();
      if (!j) return json({ ok: false, error: "no such job" }, 404);
      if (tooOld(j.input)) return json({ ok: true, job: j.id, status: j.status, note: "this worker has too little time left for the job; the sweep will try again", worker_age_ms: age0 });
      const { data: got } = await sb.from("zone_jobs").update({ status: "running", attempts: (j.attempts || 0) + 1, started_at: new Date().toISOString(), worker_dies_at: diesAt, error: null }).eq("id", j.id).eq("status", "queued").select("id");
      if (!got?.length) return json({ ok: true, job: j.id, status: j.status, note: "not queued; left alone" });
      body = j.input || {}; jobId = j.id; attempt = (j.attempts || 0) + 1;
    } else if (body.async === true) {
      const old = tooOld(body);
      const { data: j, error: je } = await sb.from("zone_jobs").insert({ kind: String(body.key || ""), person: String(body.person || "claire").toLowerCase(), date: todayCT(), status: old ? "queued" : "running", input: body, callback: body.callback || null, attempts: old ? 0 : 1, started_at: old ? null : new Date().toISOString(), worker_dies_at: old ? null : diesAt }).select("id").single();
      if (je || !j) return json({ ok: false, error: `could not store the job: ${je?.message || "no row"}` }, 500);
      if (old) return json({ ok: true, job: j.id, status: "queued", worker_age_ms: age0 }, 202);
      jobId = j.id;
    }
    key = String(body.key || ""); person = String(body.person || "claire").toLowerCase();
    const core = async (): Promise<Response> => {
    const pin = Number.isInteger(Number(body.version)) && Number(body.version) > 0 ? Number(body.version) : 0; // v7: a pinned version, active or not
    const { data: p, error: pe } = pin
      ? await sb.from("zone_prompts").select("*").eq("key", key).eq("version", pin).in("person", [person, "*"]).order("person", { ascending: false }).limit(1).maybeSingle().then((r: any) => ({ data: r.data, error: r.error }))
      : await sb.rpc("zone_prompt", { p_key: key, p_person: person });
    if (pe || !p?.system) { await note(`no prompt for ${key} / ${person}${pin ? ` v${pin}` : ""}${pe ? `: ${pe.message}` : ""}`); return json({ error: `no prompt for ${key} / ${person}${pin ? ` v${pin}` : ""}` }, 404); }
    const API = (Deno.env.get("ANTHROPIC_API_KEY") || "").trim(); if (!API) { await note("ANTHROPIC_API_KEY is not set in Supabase secrets"); return json({ error: "ANTHROPIC_API_KEY is not set in Supabase secrets" }, 500); }
    const content = Array.isArray(body.messages) ? body.messages.map((m: any) => typeof m === "string" ? { type: "text", text: m } : m) : [{ type: "text", text: String(body.messages || "") }];
    const tools: any[] = [];
    if (Number(body.search) > 0) tools.push({ type: "web_search_20250305", name: "web_search", max_uses: Math.min(10, Number(body.search)) });
    const model = body.model || p.model || "claude-sonnet-5"; const newRules = NEW_RULES(model); modelName = model;
    const req2: any = { model, max_tokens: Number(body.max_tokens || p.max_tokens || 4000), system: p.system, messages: [{ role: "user", content }] };
    if (body.thinking === false) req2.thinking = newRules ? { type: "between_tools" } : { type: "disabled" };
    let forced = false;
    if (body.tool) { tools.push(body.tool); if (newRules) { forced = true; req2.tool_choice = { type: "auto" }; req2.system = `${p.system}\n\nYou must answer by calling the ${body.tool.name} tool exactly once, with every required field. Do not answer in prose.`; } else req2.tool_choice = { type: "tool", name: body.tool.name }; }
    if (tools.length) req2.tools = tools;
    // v3: how long the retries may run. This worker's own end, or the caller's budget, whichever comes first.
    const budget = Number(body.budget_ms); const end = jobId ? BOOT + WALL_MS - 2 * MARGIN_MS : Math.min(BOOT + WALL_MS - MARGIN_MS, t0 + REQ_MS - MARGIN_MS, budget > 0 ? t0 + budget : Infinity); // v6: a job has the worker's whole life; a waiting caller has its request's 150s
    const st: State = { tries: 0, waited: 0, gaveUp: "" };
    // v4: one row per try, written before the call and rewritten after it
    const open = async (): Promise<number | null> => { try { const { data } = await sb.from("zone_ai_calls").insert({ key, person, model: req2.model, error: `${IN_FLIGHT}${st.tries > 1 ? ` · try ${st.tries}` : ""}`, ms: 0 }).select("id").single(); const id = data?.id ?? null; if (id != null) OPEN.set(id, Date.now()); return id; } catch { return null; } };
    const close = async (id: number | null, t1: number, a: Try) => {
      const ms = Date.now() - t1; a.logged = true;
      const row = a.ok ? { error: null, tokens_in: a.d.usage?.input_tokens, tokens_out: a.d.usage?.output_tokens, searches: a.d.usage?.server_tool_use?.web_search_requests || 0, stop: a.d.stop_reason, ms } : { error: `${a.err}${st.tries > 1 ? ` · try ${st.tries}` : ""}`.slice(0, 300), ms };
      try { if (id != null) { await sb.from("zone_ai_calls").update(row).eq("id", id); OPEN.delete(id); } else await sb.from("zone_ai_calls").insert({ key, person, model: req2.model, ...row }); } catch { /* */ }
      return a;
    };
    const once = async (r2: any): Promise<Try> => {
      const id = await open(); const t1 = Date.now();
      try {
        const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": API, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify(r2) });
        return close(id, t1, classify(r.status, await r.text(), r.headers.get("retry-after")));
      } catch (e) { return close(id, t1, classify(0, "", null, e)); }
    };
    // the typical length of this prompt's call (average of its last 20 good ones): a retry is only worth starting if one of those still fits
    const typical = async () => { const { data } = await sb.from("zone_ai_calls").select("ms").eq("key", key).eq("person", person).is("error", null).order("at", { ascending: false }).limit(20); const ms = (data || []).map((x: any) => Number(x.ms) || 0).filter((n: number) => n > 0); return ms.length ? Math.max(5000, Math.round(ms.reduce((a: number, b: number) => a + b, 0) / ms.length)) : 20000; };
    const failRow = async (_a: Try) => {}; // v4: once() has already written the row
    const run = (r2: any) => withRetry(() => once(r2), { end, typical, aborted: () => !jobId && req.signal?.aborted === true, onFail: failRow, clock: { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }, st });
    let a = await run(req2); let d = a.d;
    if (a.ok && forced && !(d.content || []).some((c: any) => c.type === "tool_use")) { // v2: the model answered in prose; ask once more
      const r3 = { ...req2, messages: [...req2.messages, { role: "assistant", content: d.content }, { role: "user", content: [{ type: "text", text: `Call the ${body.tool.name} tool now with the full answer. No prose.` }] }] };
      a = await run(r3); d = a.d;
    }
    if (!a.ok) {
      return json({ ok: false, error: a.err, final: true, tries: st.tries, waited_ms: st.waited, gave_up: st.gaveUp, worker_age_ms: age0 }, 502);
    }
    const text = (d.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    const tool = (d.content || []).find((c: any) => c.type === "tool_use");
    const out = { ok: true, text, json: tool ? tool.input : undefined, stop: d.stop_reason, in: d.usage?.input_tokens, out: d.usage?.output_tokens, searches: d.usage?.server_tool_use?.web_search_requests || 0, model: req2.model, version: p.version, ms: Date.now() - t0, tries: st.tries, worker_age_ms: age0 };
    return json(out);
    }; // v6: end of core
    if (!jobId) return await core();
    const jid = jobId; JOBS.add(jid); const bg = finishJob(sb, jid, attempt, core, k.value).finally(() => JOBS.delete(jid));
    // @ts-ignore EdgeRuntime is provided by Supabase
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(bg); else await bg;
    return json({ ok: true, job: jid, status: "running", worker_age_ms: age0 }, 202);
  } catch (e) { const msg = String((e as Error).message || e); await note(`zone-ai crashed: ${msg}`); return json({ ok: false, error: msg }, 500); }
});
