// zone-roadmap rules (v2, Nov 23, "Live roadmap 3b" chat). Pure: no I/O, no clock except the `now` passed in. Also tested in node.
// build({ doc, entries, current, tasks, now }) -> the status record the live roadmap page reads (zone_roadmap key "status").
//   doc      zone_roadmap "doc" row data (zone-feedback v5 stash.js): { at, tables: { now: { head, rows }, ... }, moves, moves_state }
//   entries  Build Log entries, newest first: { iso, label, chat, head, body }   (head = the bold first paragraph, body = the five lines)
//   current  { heading, sections: [{ title, items: [] }] }   from the Log's "Current state" section
//   tasks    Zone List rows with Area = Zone build: { id, url, name, status, due, created, edited, doneOn, body, notes }
// The rules are the ones written down in claude/live-roadmap-3a-handoff.md ("Rules the job applies"). Nothing here edits anything.
import { createHash } from "node:crypto";

export const TZ = "America/Chicago";
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONN = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const NUMW = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
export const norm = (s) => String(s || "").toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
export const key12 = (s) => createHash("sha1").update(String(s)).digest("hex").slice(0, 12);
const clip = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; };
// zone-stream's pickTask word rules (STOP list copied from zone-stream v5)
const STOP = new Set(["the", "and", "for", "that", "this", "with", "was", "were", "are", "but", "not", "you", "your", "its", "it's", "has", "have", "had", "did", "does", "can", "just", "yes", "yeah", "okay", "fine", "good", "all", "one", "two", "step", "zone", "build", "check", "checked", "try", "tried", "review", "reviewed", "test", "phone", "app", "screen", "screens", "looks", "look", "works", "work", "worked", "still", "also", "then", "than", "when", "what", "which", "about", "into", "from", "out", "off", "too", "very", "more", "some", "any", "there", "here", "they", "them", "she", "her", "him", "his", "our", "ours", "mine", "before", "after", "ships", "ship", "shipped", "done", "doing", "now", "today", "yesterday", "tomorrow", "please", "thanks", "thank"]);
export const words = (s) => new Set(String(s || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w)));
const shared = (a, b) => { let n = 0; for (const w of a) if (b.has(w)) n++; return n; };
const files = (s) => [...new Set((String(s || "").match(/[a-z0-9][a-z0-9._-]*-(?:handoff|status|scope|sample|review)[a-z0-9._-]*\.(?:md|py)/gi) || []).map((f) => f.toLowerCase()))];

// ---- dates (Central) ----
export function ymd(d, tz = TZ) { return new Date(d).toLocaleDateString("en-CA", { timeZone: tz }); }
const addDays = (s, n) => { const t = new Date(s + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dayDiff = (a, b) => Math.round((Date.parse(a + "T12:00:00Z") - Date.parse(b + "T12:00:00Z")) / 864e5);
const dow = (s) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(s + "T12:00:00Z").getUTCDay()];
export const short = (s) => `${MONN[+s.slice(5, 7)]} ${+s.slice(8, 10)}`;
// "Nov 22, 2026" or "Nov 22" -> "2026-11-22" (year guessed from today when missing)
export function docDate(s, todayStr) {
  const m = String(s || "").match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?/); if (!m || !MON[m[1].toLowerCase()]) return "";
  const mo = MON[m[1].toLowerCase()]; let y = m[3] ? +m[3] : +todayStr.slice(0, 4);
  if (!m[3] && mo > +todayStr.slice(5, 7) + 1) y -= 1;
  return `${y}-${String(mo).padStart(2, "0")}-${String(+m[2]).padStart(2, "0")}`;
}

// ---- doc rows -> items ----
const colIdx = (head, ...names) => { const h = head.map(norm); for (const n of names) { const i = h.findIndex((x) => x.indexOf(n) >= 0); if (i >= 0) return i; } return -1; };
function label(lane, item, why, status) {
  const t = `${why} ${status}`;
  if (/^suggested:/i.test(item)) return { st: "suggested", label: "Suggested" };
  let m = t.match(/waiting on claire'?s (check|verdict|pick|answer|review)/i); if (m) return { st: "waiting", label: `Waiting on ${m[1].toLowerCase()}` };
  if (/\bon hold\b/i.test(t)) return { st: "hold", label: "On hold" };
  if (/\bwaits on\b|\bblocked\b(?! by nothing)/i.test(t) && !/\bunblocked\b/i.test(t)) return { st: "blocked", label: "Blocked" };
  if (/needs mockups|mockups first/i.test(t)) return { st: "mockups", label: "Needs mockups" };
  if (/\bunblocked\b/i.test(t)) return { st: "unblocked", label: "Unblocked" };
  if (/engine step 1 is live/i.test(t)) return { st: "building", label: "Engine step 1 only" };
  if (lane === "now" && /shipped|\bnext:|\bbuilt\b|live/i.test(status)) return { st: "building", label: "Building" };
  if (lane === "now") return { st: "building", label: "Building" };
  return { st: "", label: "" };
}
function roadmapItems(doc) {
  const out = [];
  for (const lane of ["now", "next", "later", "parked", "inbox", "carried"]) {
    const t = doc?.tables?.[lane]; if (!t) continue;
    const H = t.head || [];
    const iItem = lane === "parked" ? colIdx(H, "idea") : lane === "inbox" ? colIdx(H, "noticed", "what") : colIdx(H, "item");
    const iWho = colIdx(H, "whose"), iArea = colIdx(H, "area"), iWhy = lane === "parked" ? colIdx(H, "why parked") : colIdx(H, "why"), iSt = colIdx(H, "status"), iDate = colIdx(H, "date"), iRev = colIdx(H, "revisit");
    for (const r of t.rows || []) {
      const raw = r[iItem >= 0 ? iItem : 0] || ""; if (!raw) continue;
      const suggested = /^suggested:\s*/i.test(raw); const title = raw.replace(/^suggested:\s*/i, "");
      const why = iWhy >= 0 ? r[iWhy] || "" : ""; const status = iSt >= 0 ? r[iSt] || "" : "";
      const lb = label(lane, raw, why, status);
      const from = (why.match(/From (Claire|Victoria|Both)[^,]*,\s*([A-Z][a-z]{2} \d{1,2}, \d{4})/) || []);
      out.push({ key: key12(`${lane}|${norm(title)}`), lane, title, suggested, who: iWho >= 0 ? r[iWho] || "" : "", area: iArea >= 0 ? String(r[iArea] || "").split(/,\s*/).filter(Boolean) : [],
        why, status, st: lb.st, label: lb.label, date: iDate >= 0 ? r[iDate] || "" : "", revisit: iRev >= 0 ? r[iRev] || "" : "", from: from[1] || "", fromDate: from[2] || "", text: r.join(" · ") });
    }
  }
  return out;
}
function bugItems(doc) {
  const t = doc?.tables?.bugs; if (!t) return [];
  const H = t.head; const iD = colIdx(H, "reported", "date"), iW = colIdx(H, "whose"), iA = colIdx(H, "area"), iT = colIdx(H, "what happens"), iS = colIdx(H, "status"), iF = colIdx(H, "from");
  return t.rows.filter((r) => r[iT]).map((r) => ({ key: key12(`bugs|${norm(r[iT])}`), date: r[iD] || "", who: r[iW] || "", from: iF >= 0 ? r[iF] || "" : "", area: String(r[iA] || "").split(/,\s*/).filter(Boolean), title: r[iT], status: r[iS] || "", open: !/^fixed/i.test(r[iS] || "") }));
}
function shippedItems(doc, todayStr) {
  const t = doc?.tables?.shipped; if (!t) return [];
  const H = t.head; const iD = colIdx(H, "date"), iT = colIdx(H, "what shipped", "what"), iW = colIdx(H, "whose"), iF = colIdx(H, "feedback");
  return t.rows.filter((r) => r[iT]).map((r) => { const d = docDate(r[iD], todayStr); return { key: key12(`shipped|${d}|${norm(r[iT])}`), date: d, dateLabel: d ? short(d) : r[iD] || "", who: r[iW] || "", by: iF >= 0 ? r[iF] || "" : "", title: r[iT] }; });
}
function decisionItems(doc) {
  const t = doc?.tables?.decisions; if (!t) return [];
  const H = t.head; const iD = colIdx(H, "date"), iT = colIdx(H, "decision"), iW = colIdx(H, "who"), iY = colIdx(H, "why");
  return t.rows.filter((r) => r[iT]).map((r) => ({ date: r[iD] || "", title: r[iT], who: r[iW] || "", why: r[iY] || "" }));
}
function keepItems(doc) {
  const t = doc?.tables?.keep; if (!t) return [];
  return t.rows.filter((r) => r[0]).map((r) => ({ title: r[0], who: r[1] || "", why: r[2] || "" }));
}

// ---- Log entries ----
// classify by the entry's first paragraph (its head), never by the five lines (every entry has a "Live:" line)
export function entryState(head) {
  const h = String(head || "");
  if (/\bSTOPPED\b/.test(h)) return "stopped";
  if (/\bSUPERSEDED\b/.test(h)) return "superseded";
  if (/(?:IN PROGRESS|holds the dashboard|owns the dashboard)/.test(h) && !/\breleas|no longer (?:holds|owns)|is finished|is complete/i.test(h)) return "holding";
  if (/\bLIVE\b|\bFINISHED\b/.test(h)) return "finished";
  if (/mockups?(?: and [a-z ]+)? only|nothing shipped|nothing live changed/i.test(h)) return "mockups";
  return "finished";
}
export function fiveLines(body) {
  const out = {}; const L = { live: /^live:/i, notlive: /^not live:/i, needs: /^needs you:/i, tested: /^tested:/i, next: /^next:/i };
  for (const line of String(body || "").split(/\n|<br\s*\/?>/)) { const s = line.trim(); for (const [k, re] of Object.entries(L)) if (re.test(s) && !out[k]) out[k] = s.replace(re, "").trim(); }
  return out;
}
const isNothing = (s) => !s || /^nothing\b/i.test(String(s).trim());

// ---- main ----
export function build({ doc, entries = [], current = {}, tasks = [], now = new Date(), errors = {} }) {
  const today = ymd(now); const weekend = ["Sat", "Sun"].includes(dow(today));
  const road = roadmapItems(doc), bugs = bugItems(doc), shipped = shippedItems(doc, today), decisions = decisionItems(doc), keep = keepItems(doc);
  const win8 = addDays(today, -8);
  const recent = entries.filter((e) => e.iso && ymd(e.iso) >= win8);
  for (const e of recent) { e.state = entryState(e.head); e.lines = fiveLines(e.body); }
  const open = tasks.filter((t) => t.status === "Open"), done = tasks.filter((t) => t.status === "Done");
  const tChat = (t) => ((t.body || "").match(/Chat:\s*["“]([^"”]+)["”]/) || [])[1] || "";
  const tFiles = (t) => files(t.body);
  const doneDay = (t) => t.doneOn || (t.edited ? ymd(t.edited) : "");

  // Needs you: open Zone build tasks
  const needs = open.map((t) => ({ key: key12(`task|${t.id}`), title: t.name, url: t.url, chat: tChat(t), handoff: tFiles(t)[0] || "", due: t.due || "", age: t.due ? Math.max(0, dayDiff(today, t.due)) : 0, notes: clip(t.notes, 200) }))
    .sort((a, b) => (a.due || "").localeCompare(b.due || ""));

  // chats: newest entry per chat in the window
  const byChat = new Map();
  for (const e of recent) if (e.chat && !byChat.has(e.chat)) byChat.set(e.chat, e);
  // a holding or stopped entry is superseded when a newer entry from another chat carries on its work (same handoff doc), or, for a
  // holder, when another chat has pushed the dashboard since (a newer "build YYYY-MM-DD.n" entry marked live)
  const pushed = (e) => /build \d{4}-\d\d-\d\d\.\d+/.test(e.head) && entryState(e.head) === "finished";
  for (const e of byChat.values()) {
    if (e.state !== "holding" && e.state !== "stopped") continue;
    const ef = files(`${e.head} ${e.body}`);
    const later = recent.filter((x) => x.chat !== e.chat && Date.parse(x.iso) > Date.parse(e.iso));
    if (later.some((x) => ef.length && files(`${x.head} ${x.body}`).some((f) => ef.includes(f))) || (e.state === "holding" && later.some(pushed))) e.state = "superseded";
    // STOPPED blocks only when it says it waits on Claire (five-line Needs you not "nothing", or the head says so)
    else if (e.state === "stopped" && isNothing(e.lines?.needs) && !/waits? on claire|waiting on claire|needs claire/i.test(e.head)) e.state = "finished";
  }
  const chatNames = new Set([...byChat.keys(), ...open.map(tChat).filter(Boolean)]);
  const chats = [];
  for (const name of chatNames) {
    const e = byChat.get(name) || null; const ts = open.filter((t) => tChat(t) === name);
    const newestTask = ts.map((t) => t.created).sort().pop() || "";
    let state = e ? e.state : "none";
    if (e && newestTask && Date.parse(newestTask) > Date.parse(e.iso) + 5 * 60e3 && state !== "holding" && state !== "stopped") state = "task-newer";
    const waiting = ts.length > 0;
    let lane = "";
    if (state === "holding") lane = "progress";
    else if (state === "stopped") lane = "blocked";
    else if (waiting && (state === "mockups" || state === "none" || state === "task-newer")) lane = "progress";
    chats.push({ name, lane, state, waiting, tasks: ts.map((t) => t.name), last: e ? e.iso : newestTask, lastLabel: e ? e.label : "", head: e ? clip(e.head, 260) : "", needs: e?.lines?.needs || "", handoff: (e ? files(e.head)[0] : "") || (ts[0] ? tFiles(ts[0])[0] : "") || "" });
  }
  chats.sort((a, b) => String(b.last).localeCompare(String(a.last)));
  const progress = chats.filter((c) => c.lane === "progress").map((c) => ({ ...c,
    line: c.state === "holding" ? "Holds the dashboard" : c.state === "none" || c.state === "task-newer" ? (c.waiting ? "Waiting on you · nothing logged" : "Nothing logged") : c.state === "mockups" ? (c.waiting ? "Mockups · waiting on you" : "Mockups") : c.waiting ? "Waiting on you" : "" }));

  // dashboard holder, or the last push
  let dash = { held: false };
  const holder = chats.find((c) => c.state === "holding");
  if (holder) dash = { held: true, chat: holder.name, since: holder.last };
  else {
    let best = null;
    for (const e of entries) { const m = String(e.head).match(/build (\d{4}-\d\d-\d\d\.\d+)(?! to)/g); if (!m) continue; const b = m.map((x) => x.replace("build ", "")).sort().pop(); if (/→|->/.test(e.head)) { const mm = e.head.match(/(\d{4}-\d\d-\d\d\.\d+)\s*(?:→|->)\s*(\d{4}-\d\d-\d\d\.\d+)/); if (mm) { if (!best || mm[2] > best.build) best = { build: mm[2], iso: e.iso, chat: e.chat }; continue; } } if (!best || b > best.build) best = { build: b, iso: e.iso, chat: e.chat }; }
    if (best) dash = { held: false, build: best.build, since: best.iso, chat: best.chat };
  }

  // ---- drift ----
  const drift = [];
  const nowNext = road.filter((i) => i.lane === "now" || i.lane === "next");
  const taskMatches = (row, t) => {
    const rf = files(row.text), tf = tFiles(t);
    if (rf.length && tf.some((f) => rf.includes(f))) return "same handoff doc";
    const n = shared(words(row.title), words(t.name)); if (n >= 2) return `${n} shared words`;
    return "";
  };
  const asked = (t) => /\b(pick|choose|verdict|keep, tune or off|yes or no|write [a-c]|[a-c], [a-c] or [a-c])\b/i.test(t.body || "") || /^(pick|judge|choose|decide)\b/i.test(t.name);
  const recentDone = done.filter((t) => { const d = doneDay(t); return d && d >= addDays(today, -14); });
  const noAnswer = [];
  for (const row of nowNext) {
    if (row.suggested) continue;
    const t = `${row.why} ${row.status}`;
    if (!/waiting|check|verdict/i.test(t)) continue;
    if (open.some((o) => taskMatches(row, o))) continue; // still legitimately waiting on an open task
    const hits = recentDone.map((d) => ({ d, how: taskMatches(row, d) })).filter((x) => x.how);
    if (!hits.length) continue;
    const { d, how } = hits.sort((a, b) => doneDay(b.d).localeCompare(doneDay(a.d)))[0];
    const when = doneDay(d) ? short(doneDay(d)) : "recently";
    if (asked(d) && !String(d.notes || "").trim()) {
      const it = { key: key12(`drift|noanswer|${norm(row.text)}`), kind: "done", sub: "noanswer", row: row.title, lane: row.lane, rowKey: row.key, task: d.name, taskUrl: d.url, how,
        what: `“${clip(d.name, 70)}” was ticked ${when} with nothing under Notes.`, action: "Write your answer in the doc", possible: false };
      drift.push(it); noAnswer.push(it);
    } else {
      drift.push({ key: key12(`drift|done|${norm(row.text)}`), kind: "done", sub: "done", row: row.title, lane: row.lane, rowKey: row.key, task: d.name, taskUrl: d.url, how,
        what: `Its Zone build task “${clip(d.name, 70)}” was ticked ${when}. The row still says it's waiting.`, action: /check|try/i.test(d.name) ? "Move to Shipped" : "Update the row", possible: false });
    }
  }
  // (3) a row that counts open checks
  for (const row of nowNext) {
    const m = `${row.why} ${row.status}`.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|\d+) zone build (?:checks?|tasks?) (?:are|is) open/i); if (!m) continue;
    const said = NUMW[m[1].toLowerCase()] || +m[1]; const rf = files(row.text);
    const openNow = open.filter((t) => rf.length && tFiles(t).some((f) => rf.includes(f)));
    if (openNow.length < said) drift.push({ key: key12(`drift|count|${norm(row.text)}`), kind: "stale", sub: "count", row: row.title, lane: row.lane, rowKey: row.key,
      what: `Says ${m[1].toLowerCase()} Zone build checks are open. ${openNow.length ? `${openNow.length} open now: ${openNow.map((t) => clip(t.name, 60)).join("; ")}.` : "None is open now."}`, action: "Update the status line", possible: false });
  }
  // (4) the Log's Current state heading
  if (current.heading) {
    const ds = [...String(current.heading).matchAll(/(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\w*,?\s+([A-Z][a-z]{2})\w*\s+(\d{1,2})(?:,\s*(\d{4}))?/g)].map((m) => docDate(`${m[1]} ${m[2]}${m[3] ? ", " + m[3] : ""}`, today)).filter(Boolean).sort();
    const last = ds.pop();
    if (last && dayDiff(today, last) > 7) drift.push({ key: key12(`drift|current|${norm(current.heading)}`), kind: "stale", sub: "current", row: "Build Log · Current state", lane: "log",
      what: `Still headed ${short(last)}, ${dayDiff(today, last)} days ago.${current.openItems ? ` Open between chats lists ${current.openItems} item${current.openItems === 1 ? "" : "s"}.` : ""}`, action: "Rewrite Current state", possible: false });
  }
  // (2) a recent Shipped row that covers a Now/Next row (possible)
  const ship14 = shipped.filter((s) => s.date && s.date >= addDays(today, -14));
  for (const row of nowNext) {
    if (row.suggested) continue; const rw = words(row.title); if (rw.size < 3) continue;
    const hit = ship14.find((s) => !/still to come/i.test(s.title) && shared(rw, words(s.title)) / rw.size >= 0.7);
    if (hit) drift.push({ key: key12(`drift|shipped|${norm(row.text)}|${hit.key}`), kind: "done", sub: "shipped", row: row.title, lane: row.lane, rowKey: row.key,
      what: `A Shipped row from ${hit.dateLabel} looks like the same thing: “${clip(hit.title, 90)}”`, action: "Remove the row if it's done", possible: true });
  }
  // (5) a LIVE Log entry with no Shipped row (possible)
  for (const e of recent) {
    if (!/\bLIVE\b/.test(e.head)) continue; const d = ymd(e.iso);
    const ew = words(String(e.head).replace(/^[^·]*·[^·]*·/, "").slice(0, 400));
    const ok = shipped.some((s) => s.date && Math.abs(dayDiff(s.date, d)) <= 1 && shared(ew, words(s.title)) >= 3);
    if (!ok) drift.push({ key: key12(`drift|liveentry|${norm(e.head).slice(0, 300)}`), kind: "stale", sub: "liveentry", row: `Log · ${e.label} · ${e.chat}`, lane: "log",
      what: `Marked LIVE, and no Shipped row from that day matches it.`, action: "Add a Shipped row if it shipped", possible: true });
  }
  const suggested = road.filter((i) => i.suggested && ["now", "next", "later"].includes(i.lane)).map((i) => {
    const d = i.fromDate ? docDate(i.fromDate, today) : ""; return { key: i.key, title: i.title, lane: i.lane, since: d ? short(d) : "", days: d ? dayDiff(today, d) : null };
  });

  // Blocked
  const blocked = [];
  for (const c of chats.filter((c) => c.lane === "blocked")) blocked.push({ key: key12(`blocked|chat|${c.name}`), title: c.name, why: isNothing(c.needs) ? "Stopped" : `Stopped · on you: ${clip(c.needs, 90)}`, src: "log", onYou: !isNothing(c.needs) });
  for (const it of noAnswer) blocked.push({ key: key12(`blocked|noanswer|${it.rowKey}`), title: it.row, why: `${it.task.replace(/:.*$/, "")}: ticked with nothing under Notes`, src: "drift", onYou: true });
  for (const i of road.filter((i) => ["now", "next", "later"].includes(i.lane) && (i.st === "hold" || i.st === "blocked"))) {
    const t = `${i.why} ${i.status}`; const m = t.match(/(on hold[^.]*|waits on [^.]*|blocked[^.]*)/i);
    blocked.push({ key: key12(`blocked|row|${i.key}`), title: i.title, why: m ? clip(m[1][0].toUpperCase() + m[1].slice(1), 90) : i.label, src: i.lane, onYou: false });
  }

  // Shipped, rolling 7 days
  const days = []; for (let n = 6; n >= 0; n--) { const d = addDays(today, -n); days.push({ date: d, label: String(+d.slice(8)), dow: dow(d), n: shipped.filter((s) => s.date === d).length }); }
  const week = shipped.filter((s) => s.date && s.date >= days[0].date);

  // handoff docs named in the window
  const handoffs = []; const seenF = new Set();
  for (const e of recent) for (const f of files(`${e.head} ${e.body}`)) if (!seenF.has(f)) { seenF.add(f); handoffs.push({ file: f, chat: e.chat, when: e.label }); }

  return {
    v: 1, at: new Date(now).toISOString(), today, weekend, doc_at: doc?.at || null, doc_revision: doc?.revision || "", northstar: doc?.northstar || "",
    moves: doc?.moves || [], moves_state: doc?.moves_state || "none", errors,
    tiles: { needs: { n: needs.length, items: needs }, progress: { n: progress.length, items: progress, dashboard: dash }, blocked: { n: blocked.length, items: blocked }, shipped: { n: week.length, days, items: week.slice(0, 8) } },
    drift: { behind: drift.filter((d) => !d.possible).length, possible: drift.filter((d) => d.possible).length, items: drift, suggested },
    roadmap: road.map(({ text, ...r }) => r), bugs, shipped, decisions, keep, chats: chats.slice(0, 20),
    log: recent.slice(0, 14).map((e) => ({ iso: e.iso, label: e.label, chat: e.chat, state: e.state, head: clip(e.head, 420), lines: e.lines })),
    current: { heading: current.heading || "", sections: (current.sections || []).slice(0, 12) }, handoffs: handoffs.slice(0, 30),
  };
}
