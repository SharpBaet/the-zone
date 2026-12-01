// zone-feedback v5 (Nov 23, "Live roadmap 3b" chat; v3 Nov 20, "Ring feedback" chat; v2 Nov 13, "Scheduled jobs clock fix" chat; v1 Nov 6, "Feedback doc" chat): the nightly sort of the Inbox in the Google Doc "The Zone: Feedback and Roadmap"
// (doc 1UTNzpHZnRZoal6QVK3wp1GGJCBA0TrcUYYpP3DACErs). Called by Make "📥 The Zone — Feedback sort (nightly)", which reads the doc through the
// Docs API (connection 12192351), sends it here, then applies what this returns with documents.batchUpdate.
//   POST (x-zone-key) { doc }            -> { ok, count, batch: "<batchUpdate JSON with writeControl>", summary, counts }   (count 0 = nothing to do)
//   POST ?part=done { status, summary }  -> push to Claire (zone_push) + zone_config feedback_sort_last   ({ quiet: true } skips the push; for tests)
//   POST ?part=runs                      -> { ok, runs: the last 30 rows of zone_feedback_runs }
//   POST ?part=stash { doc }             -> v5: only stash the parsed doc for the live roadmap page (no sort, nothing recorded). For filling it by hand.
// v5: every real (not dry) main call also stashes the parsed doc in zone_roadmap key "doc" for the live roadmap page (zone-roadmap builds the
// page's status record from it at 4:20am). Stored: every table under its heading (stash.js), the North star line, the doc revision, and tonight's
// planned moves with moves_state "pending"; ?part=done turns that into "applied" or "refused". Like record(), a failed stash is swallowed, so
// the sort never breaks because of it. Make 6936506 is unchanged.
// v3: notes said to the ring ("Zone feedback, ...") wait in zone_feedback_queue (written by zone-stream). Each night they are sorted together with
// the Inbox rows. A sorted one is written straight to Bugs / Now / Next / Later / Don't lose these; one the sorter cannot place becomes a new Inbox
// row with its "[Sorter: question]". Queue status: queued -> planned (in tonight's batch) -> sorted (?part=done said the doc took it). A refused
// batch puts planned rows back to queued; rows still planned the next night are planned again. { doc, dry: true } plans without recording anything
// or touching the queue (for tests).
// v2: EVERY call is recorded, whether or not anything moved: one row in zone_feedback_runs (stage sort | apply; outcome nothing | planned |
// error | applied | refused) and zone_config feedback_sort_last = { at, ok, summary, outcome }. v1 only recorded ?part=done, which Make calls
// only when something moved, so quiet nights left no trace. Recording never blocks the sort: a failed write is swallowed.
// Sorting runs the feedback.sort prompt through zone-ai: Bug → Bugs (Status Open), Keep → Don't lose these, ideas and tweaks → Now / Next /
// Later prefixed "Suggested:" (Now capped at 3 items), anything unclear or repeated stays in the Inbox with an italic "[Sorter: question]".
// Rows already carrying "[Sorter:" are skipped until someone edits the note out. Moved rows are deleted from the Inbox; the Inbox keeps 3 blank rows.
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildPlan, pending, existing, blank } from "./plan.js";
import { parseDoc } from "./stash.js";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const TOOL = { name: "sort_feedback", description: "Say where each Inbox row goes.", input_schema: { type: "object", properties: { rows: { type: "array", items: { type: "object", properties: {
  row: { type: "integer", description: "the row number given" }, action: { type: "string", enum: ["bug", "keep", "now", "next", "later", "stay"] },
  item: { type: "string" }, why: { type: "string" }, area: { type: "string" }, whose: { type: "string", enum: ["Claire's", "Victoria's", "Both", "Us"] },
  question: { type: "string", description: "only for stay" } }, required: ["row", "action", "item", "why", "area", "whose"] } } }, required: ["rows"] } };
const NAMES: Record<string, string> = { bug: "Bugs", keep: "Don't lose these", now: "Now", next: "Next", later: "Later" };
const today = () => new Date().toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" });
const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric" });
const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;
// one row per call + the "last" key; never throws
async function record(sb: any, r: { stage: string; outcome: string; ok: boolean; pending?: number | null; changes?: number | null; summary?: string; error?: string }) {
  const at = new Date().toISOString(); const summary = String(r.summary || "").slice(0, 300); const error = r.error ? String(r.error).slice(0, 500) : null;
  try { await sb.from("zone_feedback_runs").insert({ at, stage: r.stage, outcome: r.outcome, ok: r.ok, pending: r.pending ?? null, changes: r.changes ?? null, summary, error }); } catch (_) { /* recording must not break the sort */ }
  try { await sb.from("zone_config").upsert({ key: "feedback_sort_last", value: JSON.stringify({ at, ok: r.ok, summary: summary || error || "", outcome: r.outcome }), updated_at: at }); } catch (_) { /* same */ }
}
// v5: the parsed doc for the live roadmap page; never throws. moves: tonight's planned moves ({ to, item }); state: none | pending
async function stash(sb: any, doc: any, moves: { to: string; item: string }[], state: string) {
  try {
    const at = new Date().toISOString(); const p = parseDoc(doc);
    const { error } = await sb.from("zone_roadmap").upsert({ key: "doc", data: { at, ...p, moves, moves_state: state }, at });
    return error ? String(error.message || error) : "";
  } catch (e) { return String((e as Error).message || e); }
}
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let part = "plan"; let authed = false; let dry = false;
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    if (!KEY || req.headers.get("x-zone-key") !== KEY) return json({ error: "not allowed" }, 401);
    authed = true;
    part = new URL(req.url).searchParams.get("part") || "plan";
    const b: any = await req.json().catch(() => ({}));
    if (part === "runs") {
      const { data, error } = await sb.from("zone_feedback_runs").select("at,stage,outcome,ok,pending,changes,summary,error").order("at", { ascending: false }).limit(30);
      return error ? json({ ok: false, error: error.message }, 500) : json({ ok: true, runs: data || [] });
    }
    if (part === "stash") { // v5: by hand only; nothing recorded, no sort
      let sd = b.doc; if (typeof sd === "string") sd = JSON.parse(sd);
      if (!sd?.body && !sd?.tabs) return json({ ok: false, error: "doc?" }, 400);
      const err = await stash(sb, sd, [], "none"); const p = parseDoc(sd);
      return json({ ok: !err, error: err || undefined, tables: Object.fromEntries(Object.entries(p.tables).map(([t, v]: [string, any]) => [t, v.rows.length])) }, err ? 500 : 200);
    }
    if (part === "done") {
      const ok = Number(b.status) >= 200 && Number(b.status) < 300; const summary = String(b.summary || "").slice(0, 300);
      await record(sb, { stage: "apply", outcome: ok ? "applied" : "refused", ok, summary, error: ok ? undefined : `doc update refused (status ${b.status})` });
      try { await sb.from("zone_feedback_queue").update(ok ? { status: "sorted", sorted_at: new Date().toISOString() } : { status: "queued", planned_at: null }).eq("status", "planned"); } catch (_) { /* the queue must not break the report */ }
      try { const { data: dr } = await sb.from("zone_roadmap").select("data").eq("key", "doc").maybeSingle(); if (dr?.data && dr.data.moves_state === "pending") await sb.from("zone_roadmap").update({ data: { ...dr.data, moves_state: ok ? "applied" : "refused", moves_at: new Date().toISOString() } }).eq("key", "doc"); } catch (_) { /* v5: the roadmap stash must not break the report */ }
      if (!b.quiet) await sb.rpc("zone_push", ok ? { p_title: "Feedback sorted", p_message: `${summary} Check the Feedback and Roadmap doc to confirm.`, p_priority: 2, p_tags: "memo" }
        : { p_title: "Feedback sort failed", p_message: `The doc update was refused (status ${b.status}). Nothing moved; it tries again tomorrow night.`, p_priority: 3, p_tags: "warning" });
      return json({ ok: true });
    }
    dry = b.dry === true;
    const rec = async (r: Parameters<typeof record>[1]) => { if (!dry) await record(sb, r); };
    const fail = async (error: string, status: number, pend: number | null = null) => { await rec({ stage: "sort", outcome: "error", ok: false, pending: pend, error }); return json({ ok: false, error }, status); };
    let doc = b.doc; if (typeof doc === "string") doc = JSON.parse(doc);
    if (!doc?.body && !doc?.tabs) return await fail("doc?", 400);
    if (!dry) await stash(sb, doc, [], "none"); // v5: every real night, quiet ones too
    const { T, rows } = pending(doc); if (!T.inbox) return await fail("no Inbox table under an Inbox heading", 422);
    const todo = rows.slice(0, 25);
    // notes said to the ring, waiting in the queue (a failed read is treated as an empty queue; the Inbox still sorts)
    let queued: any[] = []; try { const { data: q } = await sb.from("zone_feedback_queue").select("id,at,person,note").in("status", ["queued", "planned"]).order("id", { ascending: true }).limit(25); queued = q || []; } catch (_) { queued = []; }
    const extra = queued.slice(0, Math.max(0, 25 - todo.length)).map((q: any, i: number) => ({ row: 1000 + i, qid: q.id, virtual: true, blank: false, date: longDate(q.at), from: cap(String(q.person || "")), whose: "", area: "", type: "", note: String(q.note || "") }));
    const all = [...todo, ...extra]; const waiting = rows.length + queued.length;
    if (!all.length) { const summary = "Nothing new in the Inbox."; await rec({ stage: "sort", outcome: "nothing", ok: true, pending: 0, changes: 0, summary }); return json({ ok: true, count: 0, batch: "", summary }); }
    const nowUsed = T.now ? T.now.rows.slice(1).filter((r: any) => !blank(r)).length : 0;
    const ctx = [
      `TODAY: ${today()}`, `NOW already holds ${nowUsed} of 3 items.`,
      `ALREADY LISTED (for repeats):\nBugs: ${existing(T.bug, "what happens").join(" | ") || "none"}\nNow: ${existing(T.now, "item").join(" | ") || "none"}\nNext: ${existing(T.next, "item").join(" | ") || "none"}\nLater: ${existing(T.later, "item").join(" | ") || "none"}\nDon't lose these: ${existing(T.keep, "what").join(" | ") || "none"}`,
      `INBOX ROWS:\n${all.map((r: any) => `row ${r.row} | date ${r.date || "?"} | from ${r.from || "?"} | whose ${r.whose || "?"} | area ${r.area || "?"} | type ${r.type || "?"} | ${r.note}`).join("\n")}`,
    ].join("\n\n");
    const r = await fetch(`${BASE}/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ key: "feedback.sort", person: "us", messages: [ctx], tool: TOOL, search: 0, thinking: false }) });
    const d: any = await r.json().catch(() => ({})); if (!r.ok || !d?.ok || !Array.isArray(d.json?.rows)) return await fail(d?.error || `zone-ai ${r.status}`, 502, waiting);
    const plan: any = buildPlan(doc, d.json.rows, today(), extra); if (plan.error) return await fail(plan.error, 422, waiting);
    if (!plan.requests.length) { const summary = "Nothing could be sorted."; await rec({ stage: "sort", outcome: "nothing", ok: true, pending: waiting, changes: 0, summary }); return json({ ok: true, count: 0, batch: "", summary }); }
    const parts = Object.entries(plan.counts as Record<string, number>).filter(([a]) => a !== "stay").map(([a, n]) => `${n} to ${NAMES[a]}`);
    const summary = [parts.length ? `Moved ${parts.join(", ")}.` : "", plan.counts.stay ? `${plan.counts.stay} left in the Inbox with a question.` : ""].filter(Boolean).join(" ").replace(/["\\]/g, "'");
    const batch = JSON.stringify({ requests: plan.requests, writeControl: { requiredRevisionId: doc.revisionId } });
    if (!dry && plan.handled?.length) { try { await sb.from("zone_feedback_queue").update({ status: "planned", planned_at: new Date().toISOString() }).in("id", plan.handled); } catch (_) { /* worst case they are planned again tomorrow */ } }
    if (!dry) { // v5: tonight's planned moves, "pending" until ?part=done says the doc took them
      const moves = (d.json.rows as any[]).filter((x) => x && x.action && x.action !== "stay" && NAMES[x.action]).slice(0, 25).map((x) => ({ to: NAMES[x.action], item: String(x.item || "").slice(0, 160) }));
      if (moves.length) await stash(sb, doc, moves, "pending");
    }
    await rec({ stage: "sort", outcome: "planned", ok: true, pending: waiting, changes: plan.requests.length, summary: `Planned, not yet confirmed: ${summary}` });
    return json({ ok: true, count: plan.requests.length, batch, summary, counts: plan.counts, model: d.model, ...(dry ? { dry: true, from_ring: extra.length, handled: plan.handled } : {}) });
  } catch (e) {
    const error = String((e as Error).message || e);
    if (authed && part !== "runs" && !dry) await record(sb, { stage: part === "done" ? "apply" : "sort", outcome: "error", ok: false, error });
    return json({ ok: false, error }, 500);
  }
});
