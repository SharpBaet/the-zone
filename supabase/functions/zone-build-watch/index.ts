// zone-build-watch v1 (Nov 30 2026, "Build automation, step 2b" chat): the build autopilot's watcher. Build process only; it changes
// nothing in either Zone. No AI, no Make. Design: claude/build-automation-design.md (sections 1, 4, 5, 7).
//   POST (x-zone-key) ?part=tick (default; pg_cron job zone-build-watch, every 5 minutes 8am to 10:55pm Central)
//        1. zone_config build_auto is not "on" -> answers { off: true } and does nothing else (one config read).
//        2. Reads the gate (zone_roadmap "build_lock"). When "held" changed since the last tick, asks zone-roadmap to rebuild the roadmap
//           record. A claim older than 3 hours gets one phone notification ("stuck"); it is never taken over.
//        3. Outside the start hours (8:00am to 2:30pm and 7:45 to 9:00pm Central) or while the gate is held: stops here.
//        4. Reads the Zone List tasks with Area = Zone build and Status = Done edited in the last 8 days, with their bodies, and applies
//           rules.js. While the gate is paused (the last run ended "stopped <task id>"), only that task counts; once it is approved the
//           watcher calls zone_build_resume for it.
//        5. Oldest approved tick first, one per tick: marks the task as fired in zone_roadmap "build_watch" BEFORE firing, then POSTs the
//           scheduled task's API trigger (secrets BUILD_FIRE_URL and BUILD_FIRE_TOKEN) with a pointer to the task. A failed fire is
//           not retried; Claire gets a phone notification.
//        A pick ticked with nothing under Notes never fires; Claire gets one phone notification for it.
//   POST (x-zone-key) ?part=dry     -> the same reads and verdicts for every task, ignoring the switch and the hours. Writes nothing, fires nothing.
//   POST (x-zone-key) ?part=check   -> { switch, hours, lock, secrets: { url, token } (true/false only), notion }
//   POST (x-zone-key) ?part=locktest -> only while build_auto is not "on" and the gate is free: sends 8 zone_build_claim calls at once,
//        5 rounds, and reports how many won each round (must be 1). Releases each winner with outcome "nothing".
// The watcher never claims the gate for a real step, never writes to Notion, the Log or the doc, and never reads a handoff.
import { createClient } from "npm:@supabase/supabase-js@2";
import { judge, choose, blockedByFired, pointer, inStartHours, centralMinutes, STUCK_MS } from "./rules.js";
const LIST_DB = "5cb2de36bcc44b5c805e17857a584a26";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function notion(NK: string, path: string, method = "GET", body?: unknown) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`https://api.notion.com/v1/${path}`, { method, headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    if (r.status === 429 || r.status >= 500) { await sleep(800 * (i + 1)); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`notion ${r.status}${j?.code ? " " + j.code : ""}`);
    return j;
  }
  throw new Error("notion busy");
}
const plain = (rt: any[]) => (rt || []).map((t: any) => t?.plain_text || "").join("");
function blockText(b: any) { const v = b?.[b?.type]; return v?.rich_text ? plain(v.rich_text) : ""; }
// Done Zone build tasks edited in the last 8 days, with body and Notes (the same split zone-roadmap uses: a heading that starts "Notes")
async function readDone(NK: string, now: Date) {
  const since = new Date(+now - 8 * 864e5).toISOString(); const rows: any[] = [];
  const j = await notion(NK, `databases/${LIST_DB}/query`, "POST", { page_size: 25,
    filter: { and: [{ property: "Area", select: { equals: "Zone build" } }, { property: "Status", select: { equals: "Done" } }, { timestamp: "last_edited_time", last_edited_time: { on_or_after: since } }] },
    sorts: [{ timestamp: "last_edited_time", direction: "ascending" }] });
  for (const p of j.results || []) { const pr = p.properties || {};
    rows.push({ id: p.id, url: p.url, name: plain(pr.Name?.title || []).trim(), area: pr.Area?.select?.name || "", status: pr.Status?.select?.name || "", doneOn: pr["Done On"]?.date?.start?.slice(0, 10) || "", edited: p.last_edited_time, body: "", notes: "" }); }
  for (let i = 0; i < rows.length; i += 3) {
    await Promise.all(rows.slice(i, i + 3).map(async (t) => {
      try { const b = await notion(NK, `blocks/${t.id.replace(/-/g, "")}/children?page_size=100`); let inNotes = false; const body: string[] = [], notes: string[] = [];
        for (const x of b.results || []) { const s = blockText(x).trim(); if (/^heading_/.test(x.type) && /^notes\b/i.test(s)) { inNotes = true; continue; } if (s) (inNotes ? notes : body).push(s); }
        t.body = body.join("\n").slice(0, 4000); t.notes = notes.join("\n").slice(0, 2000); } catch (e) { t.body_error = String((e as Error).message || e); }
    }));
  }
  return { rows, more: !!j.has_more };
}
const tid = (s: string) => String(s || "").replace(/-/g, "").toLowerCase();

Deno.serve(async (req) => {
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const part = new URL(req.url).searchParams.get("part") || "tick";
    const now = new Date();
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    const FIRE_URL = (Deno.env.get("BUILD_FIRE_URL") || "").trim(), FIRE_TOKEN = (Deno.env.get("BUILD_FIRE_TOKEN") || "").trim();
    const fireUrlOk = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/.test(FIRE_URL);
    const { data: sw } = await sb.from("zone_config").select("value").eq("key", "build_auto").maybeSingle();
    const on = (sw?.value || "").trim().toLowerCase() === "on";
    const readLock = async () => { const { data } = await sb.from("zone_roadmap").select("data").eq("key", "build_lock").maybeSingle(); return (data?.data || { held: false }) as any; };
    const push = async (title: string, message: string, priority = 3) => { try { await sb.rpc("zone_push", { p_title: title, p_message: message.slice(0, 600), p_priority: priority, p_tags: "robot" }); } catch (_) { /* a push never stops the watcher */ } };

    if (part === "check") {
      const out: any = { ok: true, switch: sw?.value ?? null, on, start_hours_now: inStartHours(now), central_minutes: centralMinutes(now), lock: await readLock(), secrets: { url: !!FIRE_URL, url_shape_ok: fireUrlOk, token: !!FIRE_TOKEN }, notion_key: !!NK };
      try { await notion(NK, `databases/${LIST_DB}/query`, "POST", { page_size: 1 }); out.notion = true; } catch (e) { out.notion = String((e as Error).message || e); out.ok = false; }
      return json(out);
    }

    if (part === "locktest") {
      if (on) return json({ ok: false, error: "build_auto is on; the lock test only runs while it is off" }, 409);
      const before = await readLock();
      if (before.held || (before.paused && typeof before.paused === "object")) return json({ ok: false, error: "the gate is held or paused; not testing", lock: before }, 409);
      const rounds: any[] = []; const stamp = now.toISOString();
      for (let r = 0; r < 5; r++) {
        const names = Array.from({ length: 8 }, (_, i) => `locktest-${stamp}-r${r}-${i}`);
        const res = await Promise.all(names.map((n) => sb.rpc("zone_build_claim", { p_run: n, p_step: "locktest" })));
        const winners = res.map((x, i) => ({ name: names[i], ok: x.data?.ok === true, err: x.error?.message || "" })).filter((x) => x.ok);
        const errors = res.filter((x) => x.error).length; const lostHeld = res.filter((x) => x.data?.ok === false && x.data?.reason === "held").length;
        const released: any[] = []; for (const w of winners) { const rr = await sb.rpc("zone_build_release", { p_run: w.name, p_outcome: "nothing (lock test)" }); released.push(rr.data?.ok === true); }
        rounds.push({ round: r + 1, sent: names.length, won: winners.length, lost_held: lostHeld, errors, released });
      }
      const after = await readLock();
      return json({ ok: rounds.every((x) => x.won === 1 && x.lost_held === 7 && x.errors === 0), rounds, lock_after: { held: !!after.held, paused: after.paused ?? null } });
    }

    if (part === "dry") {
      const lock = await readLock(); const { data: st } = await sb.from("zone_roadmap").select("data").eq("key", "build_watch").maybeSingle(); const state: any = st?.data || {};
      const { rows, more } = await readDone(NK, now); const verdicts = rows.map((t) => ({ ...judge(t, now), url: t.url }));
      const chosen = choose(verdicts, state.fired || {});
      return json({ ok: true, dry: true, switch: sw?.value ?? null, start_hours_now: inStartHours(now), lock, secrets: { url: !!FIRE_URL, url_shape_ok: fireUrlOk, token: !!FIRE_TOKEN }, tasks: rows.length, more,
        verdicts: verdicts.map((v) => ({ name: v.name, ok: v.ok, reason: v.reason, type: v.type, handoff: v.handoff, step: v.step, tick: v.tick, fired_before: blockedByFired(v, state.fired || {}) })),
        would_fire: chosen ? { name: chosen.name, handoff: chosen.handoff, step: chosen.step } : null });
    }

    if (part !== "tick") return json({ ok: false, error: "part?" }, 400);
    if (!on) return json({ ok: true, off: true });

    // ---- on ----
    const lock = await readLock();
    const { data: st } = await sb.from("zone_roadmap").select("data").eq("key", "build_watch").maybeSingle();
    const state: any = { fired: {}, nudged: {}, lock_seen: false, stuck_notified: "", ...(st?.data || {}) };
    const save = async (result: unknown) => { state.last_tick = { at: now.toISOString(), result };
      for (const [id, f] of Object.entries(state.fired as Record<string, any>)) if (Date.parse(f?.at || "") < +now - 30 * 864e5) delete state.fired[id];
      await sb.from("zone_roadmap").upsert({ key: "build_watch", data: state, at: now.toISOString() }); };
    const done = async (result: any) => { await save(result); return json({ ok: true, ...result }); };

    // the roadmap record is rebuilt when a run starts or ends (the gate's "held" changed since the last tick)
    if (!!lock.held !== !!state.lock_seen) {
      state.lock_seen = !!lock.held;
      const p = fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/zone-roadmap?part=build`, { method: "POST", headers: { "x-zone-key": k.value, "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(140000) }).then((r) => r.text()).catch(() => "");
      try { (globalThis as any).EdgeRuntime?.waitUntil?.(p); } catch (_) { /* best effort */ }
    }
    if (lock.held) {
      const age = +now - Date.parse(lock.at || "");
      if (age > STUCK_MS && state.stuck_notified !== lock.at) { state.stuck_notified = lock.at; await push("Auto build looks stuck", `The build gate has been held for ${Math.round(age / 3600e3 * 10) / 10} hours by ${lock.run} (${lock.step}). Nothing else will start. Open a chat to look at it.`, 4); }
      return await done({ held: true, run: lock.run, step: lock.step, stuck: age > STUCK_MS });
    }
    if (!inStartHours(now)) return await done({ outside_start_hours: true });

    const { rows } = await readDone(NK, now);
    const verdicts = rows.map((t) => ({ ...judge(t, now), url: t.url }));
    // a pick ticked with nothing under Notes: one phone notification, never a run
    for (const v of verdicts) if (v.nudge === "noanswer" && state.nudged[tid(v.id)] !== v.tick) { state.nudged[tid(v.id)] = v.tick; await push("Ticked without an answer", `"${v.name}" is a pick and has nothing under Notes, so nothing started. Write your answer under Notes.`, 3); }

    let pool = verdicts;
    const paused = lock.paused && typeof lock.paused === "object" ? lock.paused : null;
    if (paused) {
      const v = verdicts.find((x) => tid(x.id) === tid(paused.task || "") && x.ok && !blockedByFired(x, state.fired));
      if (!paused.task || !v) return await done({ paused: true, task: paused.task || null });
      const rr = await sb.rpc("zone_build_resume", { p_task: tid(v.id) });
      if (rr.data?.ok !== true) return await done({ paused: true, resume_failed: rr.data?.reason || rr.error?.message || "?" });
      pool = [v];
    }
    const v = choose(pool, state.fired);
    if (!v) return await done({ nothing_approved: true, tasks: rows.length });
    if (!fireUrlOk || !FIRE_TOKEN) {
      if (state.no_trigger_notified !== tid(v.id)) { state.no_trigger_notified = tid(v.id); await push("Auto build can't start", `"${v.name}" is approved, but the watcher has no API trigger stored (BUILD_FIRE_URL, BUILD_FIRE_TOKEN).`, 4); }
      return await done({ approved: v.name, fired: false, reason: "no API trigger stored" });
    }
    // marked BEFORE firing, so one tick can never start two runs
    const rec: any = { at: now.toISOString(), tick: v.tick, name: v.name, handoff: v.handoff, step: v.step, ok: null };
    state.fired[tid(v.id)] = rec; await save({ firing: v.name });
    try {
      const r = await fetch(FIRE_URL, { method: "POST", headers: { Authorization: `Bearer ${FIRE_TOKEN}`, "anthropic-beta": "experimental-cc-routine-2026-04-01", "anthropic-version": "2023-06-01", "Content-Type": "application/json" }, body: JSON.stringify({ text: pointer(v, v.url) }), signal: AbortSignal.timeout(30000) });
      const j = await r.json().catch(() => ({})); rec.status = r.status; rec.ok = r.ok; rec.session = j?.claude_code_session_url || "";
      if (!r.ok) rec.error = String(j?.error?.message || j?.error?.type || "").slice(0, 200);
    } catch (e) { rec.ok = false; rec.error = String((e as Error).message || e).slice(0, 200); }
    if (rec.ok !== true) await push("Auto build did not start", `"${v.name}" was approved but the run could not be started (${rec.status || "no answer"}${rec.error ? ": " + rec.error : ""}). It will not be retried. Untick and tick it again, or open a chat.`, 4);
    return await done({ approved: v.name, fired: rec.ok === true, status: rec.status || null, step: v.step });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e).slice(0, 300) }, 500); }
});
