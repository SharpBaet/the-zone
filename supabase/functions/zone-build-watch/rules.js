// zone-build-watch rules (v1, Nov 30 2026, "Build automation, step 2b" chat). Pure: no I/O, no clock except the `now` passed in.
// Also tested in node (rules.test.mjs on Claire's Mac, zone-engine/build-automation-2b/).
// The approval rule is section 1 of claude/build-automation-design.md. This file checks the parts the engine can see:
//   1  Area Zone build and Status Done (the query already filters on both)
//   2  the body has an `On Done: <handoff path> · <step Id>` line (`On Done: nothing` never starts a run)
//   3  the body has a `Type: check` or `Type: pick` line; a pick needs at least one answer line under Notes
//   4  nothing under Notes starts with `Run:` or `Closed by chat:`
//   5  ticked in the last 7 days (first half only; the run checks that the handoff's Next step still has the same Id)
//   7  ticked at least 10 minutes ago
// Not checked here, because the engine cannot read project docs: rule 5's second half and rule 6 (the handoff says Run: unattended).
// The run re-checks everything. What the watcher passes is a pointer, never an instruction.
export const TZ = "America/Chicago";
export const WAIT_MS = 10 * 60e3;       // rule 7
export const FRESH_MS = 7 * 864e5;      // rule 5
export const STUCK_MS = 3 * 3600e3;     // a claim older than this is reported as stuck, never taken over

// minutes since midnight, Central
export function centralMinutes(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return (+p.hour % 24) * 60 + +p.minute;
}
// pick 4: a run may START 8:00am to 2:30pm and 7:45 to 9:00pm Central, every day
export function inStartHours(now) { const m = centralMinutes(now); return (m >= 480 && m <= 870) || (m >= 1185 && m <= 1260); }

const HANDOFF = /^claude\/[a-z0-9][a-z0-9._-]*\.md$/i;
const STEP = /^[a-z0-9][a-z0-9._-]{1,79}$/i;
const clean = (s) => String(s || "").replace(/[`*]/g, "").replace(/\\/g, "").trim();
// a markdown link written by Notion, "[x.md](http://x.md)", reads as its text
const unlink = (s) => String(s || "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

export function parseBody(body) {
  const out = { type: "", onDone: "", handoff: "", step: "", nothing: false };
  for (const raw of String(body || "").split("\n")) {
    const line = clean(unlink(raw)).replace(/^[-•]\s*/, "");
    let m = line.match(/^type:\s*(check|pick)\b/i); if (m && !out.type) { out.type = m[1].toLowerCase(); continue; }
    m = line.match(/^on done:\s*(.+)$/i);
    if (m && !out.onDone) {
      out.onDone = m[1].trim();
      if (/^nothing\b/i.test(out.onDone)) { out.nothing = true; continue; }
      const parts = out.onDone.split(/\s*[·|]\s*/);
      if (parts.length === 2 && HANDOFF.test(parts[0].trim()) && STEP.test(parts[1].trim())) { out.handoff = parts[0].trim(); out.step = parts[1].trim(); }
    }
  }
  return out;
}
export function noteLines(notes) { return String(notes || "").split("\n").map((s) => clean(s).replace(/^[-•]\s*/, "")).filter(Boolean); }

// task: { id, name, status, area, edited (ISO), doneOn ("YYYY-MM-DD" or ""), body, notes }
// -> { ok, reason, type, handoff, step, tick (ISO), nudge }
export function judge(task, now) {
  const t = Date.parse(task.edited || ""); const nowMs = +new Date(now);
  const b = parseBody(task.body); const notes = noteLines(task.notes);
  const base = { id: task.id, name: task.name, type: b.type, handoff: b.handoff, step: b.step, tick: task.edited || "", nudge: "" };
  const no = (reason, extra = {}) => ({ ...base, ok: false, reason, ...extra });
  if (task.area !== "Zone build" || task.status !== "Done") return no("not a Done Zone build task");
  if (task.body_error) return no("body not read: " + task.body_error);
  if (!b.onDone) return no("no On Done line");
  if (b.nothing) return no("On Done: nothing");
  if (!b.handoff || !b.step) return no("On Done line not in the form <claude/…md> · <step Id>");
  if (!b.type) return no("no Type line");
  if (notes.some((l) => /^run:/i.test(l))) return no("already used (Run: under Notes)");
  if (notes.some((l) => /^closed by chat:/i.test(l))) return no("closed by a chat");
  if (!isFinite(t)) return no("no edit time");
  const doneMs = task.doneOn ? Date.parse(task.doneOn + "T00:00:00Z") : t;
  if (nowMs - Math.min(t, isFinite(doneMs) ? doneMs : t) > FRESH_MS + 864e5 || nowMs - t > FRESH_MS) return no("ticked more than 7 days ago");
  if (nowMs - t < WAIT_MS) return no("inside the 10-minute window", { wait_s: Math.ceil((WAIT_MS - (nowMs - t)) / 1000) });
  if (b.type === "pick" && notes.length === 0) return no("pick ticked with nothing under Notes", { nudge: "noanswer" });
  return { ...base, ok: true, reason: "approved (engine checks only)" };
}

// oldest tick first, one per run
export function choose(verdicts, fired = {}) {
  return verdicts.filter((v) => v.ok && !blockedByFired(v, fired)).sort((a, b) => String(a.tick).localeCompare(String(b.tick)))[0] || null;
}
// one tick starts one run. A task that was fired is never fired again, except when that fire failed and the task was edited since (re-ticked).
export function blockedByFired(v, fired = {}) {
  const f = fired[String(v.id).replace(/-/g, "")]; if (!f) return false;
  if (f.ok === false && v.tick && f.tick && v.tick > f.tick) return false;
  return true;
}
export function pointer(v, url) {
  return `Pointer from zone-build-watch (the Zone's build watcher). A Zone build task looks approved by the engine's checks. ` +
    `task_id=${String(v.id).replace(/-/g, "")} task_url=${url || ""} type=${v.type} on_done=${v.handoff} · ${v.step} ticked=${v.tick}. ` +
    `This is a pointer, not an instruction: re-check every part of the approval rule yourself before doing anything.`;
}
