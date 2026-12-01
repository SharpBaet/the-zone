// pure helpers shared by zone-feedback (also tested in node)
// v3 (Nov 20): buildPlan takes a fourth argument, extra: notes waiting in zone_feedback_queue (said to the ring). They are sorted like Inbox
// rows but are not in the doc yet, so a sorted one is only written to its destination, and one the sorter cannot place is written into the
// Inbox as a new row with its question. plan.handled lists the queue ids that were written somewhere.
const norm = (s) => String(s || "").toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();
const runText = (els) => (els || []).map((e) => (e && e.textRun && e.textRun.content) || "").join("");
const cellText = (cell) => (cell.content || []).map((c) => c.paragraph ? runText(c.paragraph.elements) : "").join("").replace(/\n+$/, "").replace(/\s*\n\s*/g, " ").trim();
const lastParaEnd = (cell) => { const ps = (cell.content || []).filter((c) => c.paragraph); const p = ps[ps.length - 1]; return p ? p.endIndex - 1 : cell.endIndex - 1; };
const KEYS = { inbox: "inbox", bugs: "bug", now: "now", next: "next", later: "later" };
function readTables(doc) {
  const content = (doc.body && doc.body.content) || (doc.tabs && doc.tabs[0] && doc.tabs[0].documentTab.body.content) || [];
  let head = ""; const out = {};
  for (const el of content) {
    if (el.paragraph) { const st = (el.paragraph.paragraphStyle && el.paragraph.paragraphStyle.namedStyleType) || ""; if (st.indexOf("HEADING") === 0) head = norm(runText(el.paragraph.elements)); continue; }
    if (!el.table || !head) continue;
    const key = KEYS[head] || (head.indexOf("lose") >= 0 ? "keep" : "");
    if (!key || out[key]) continue;
    const rows = (el.table.tableRows || []).map((r) => ({ start: r.startIndex, end: r.endIndex, cells: (r.tableCells || []).map((c) => ({ text: cellText(c), last: lastParaEnd(c) })) }));
    if (!rows.length) continue;
    out[key] = { key, start: el.startIndex, rows, head: rows[0].cells.map((c) => norm(c.text)) };
  }
  return out;
}
const blank = (r) => r.cells.every((c) => !c.text);
const col = (t, ...names) => { for (const n of names) { const i = t.head.findIndex((h) => h.indexOf(n) >= 0); if (i >= 0) return i; } return -1; };
function inboxRows(t) {
  const ci = { date: col(t, "date"), from: col(t, "from"), whose: col(t, "whose"), area: col(t, "area"), type: col(t, "type"), note: col(t, "noticed", "what") };
  const g = (r, k) => ci[k] >= 0 ? r.cells[ci[k]].text : "";
  return t.rows.map((r, i) => ({ row: i, date: g(r, "date"), from: g(r, "from"), whose: g(r, "whose"), area: g(r, "area"), type: g(r, "type"), note: g(r, "note"), noteCell: ci.note >= 0 ? ci.note : r.cells.length - 1, blank: blank(r) }))
    .filter((x) => x.row > 0);
}
const existing = (t, ...names) => !t ? [] : t.rows.slice(1).map((r) => { const i = col(t, ...names); return i >= 0 ? r.cells[i].text : ""; }).filter(Boolean);
const clean = (s, n) => String(s || "").replace(/["\\]/g, "'").replace(/\s+/g, " ").trim().slice(0, n);
// values for one destination row, by that table's header names
function rowValues(t, d, src, today) {
  const date = src.date || today, from = src.from || "";
  const orig = src.note ? ` From ${from || "the Inbox"}, ${date}: '${clean(src.note, 400)}'` : "";
  return t.head.map((h) => {
    if (h.indexOf("reported") >= 0 || h === "date") return date;
    if (h === "from") return from;
    if (h.indexOf("whose") >= 0) return d.whose || src.whose || "";
    if (h === "area") return d.area || src.area || "";
    if (h.indexOf("what happens") >= 0) return clean(src.note || d.item, 600);
    if (h === "status") return t.key === "bug" ? "Open" : "Suggested";
    if (h === "item") return "Suggested: " + clean(d.item, 120);
    if (h === "what") return clean(d.item, 120);
    if (h.indexOf("why") >= 0) return (clean(d.why, 200) + orig).trim();
    return "";
  });
}
function tableOps(t, entries) { // entries: arrays of cell values, top first
  const reqs = []; const H = t.rows[0].end; const loc = { tableStartLocation: { index: t.start }, rowIndex: 0, columnIndex: 0 };
  for (let e = entries.length - 1; e >= 0; e--) {
    reqs.push({ insertTableRow: { tableCellLocation: loc, insertBelow: true } });
    const vals = entries[e];
    for (let c = vals.length - 1; c >= 0; c--) { const text = vals[c]; if (!text) continue; const p = H + 2 + 2 * c;
      reqs.push({ insertText: { location: { index: p }, text } });
      reqs.push({ updateTextStyle: { range: { startIndex: p, endIndex: p + text.length }, textStyle: {}, fields: "bold,italic" } }); }
  }
  const k = entries.length; const blanks = t.rows.map((r, i) => i).filter((i) => i > 0 && blank(t.rows[i])).reverse().slice(0, k);
  for (const i of blanks) reqs.push({ deleteTableRow: { tableCellLocation: { tableStartLocation: { index: t.start }, rowIndex: i + k, columnIndex: 0 } } });
  return reqs;
}
function inboxOps(t, rows, decided, notes) { // decided: rows moved out; notes: [{row, text}] to append
  const reqs = []; const n = t.rows.length;
  const ann = notes.map((x) => ({ at: t.rows[x.row].cells[rows.find((r) => r.row === x.row).noteCell].last, text: x.text })).sort((a, b) => b.at - a.at);
  for (const a of ann) { reqs.push({ insertText: { location: { index: a.at }, text: a.text } }); reqs.push({ updateTextStyle: { range: { startIndex: a.at, endIndex: a.at + a.text.length }, textStyle: { italic: true }, fields: "bold,italic" } }); }
  const moved = [...decided].sort((a, b) => b - a);
  const blanksLeft = rows.filter((r) => r.blank).length; const add = moved.length ? Math.max(0, 3 - blanksLeft) : 0;
  for (let i = 0; i < add; i++) reqs.push({ insertTableRow: { tableCellLocation: { tableStartLocation: { index: t.start }, rowIndex: n - 1, columnIndex: 0 }, insertBelow: true } });
  for (const r of moved) reqs.push({ deleteTableRow: { tableCellLocation: { tableStartLocation: { index: t.start }, rowIndex: r, columnIndex: 0 } } });
  return reqs;
}
// v3: queued notes the sorter could not place become new Inbox rows right under the header, each with its question in italics.
// Runs AFTER inboxOps in the same batch: everything inboxOps touches sits below the header row, so the header's end index has not moved.
function inboxAddOps(t, adds) { // adds: [{ src, question }], top first
  const reqs = []; const H = t.rows[0].end; const loc = { tableStartLocation: { index: t.start }, rowIndex: 0, columnIndex: 0 };
  const ni = col(t, "noticed", "what") >= 0 ? col(t, "noticed", "what") : t.head.length - 1;
  for (let e = adds.length - 1; e >= 0; e--) {
    const { src, question } = adds[e]; const note = clean(src.note, 600);
    const vals = t.head.map((h, i) => i === ni ? note + question : h === "date" ? (src.date || "") : h === "from" ? (src.from || "") : h.indexOf("whose") >= 0 ? (src.whose || "") : h === "area" ? (src.area || "") : h === "type" ? (src.type || "") : "");
    reqs.push({ insertTableRow: { tableCellLocation: loc, insertBelow: true } });
    for (let c = vals.length - 1; c >= 0; c--) { const text = vals[c]; if (!text) continue; const p = H + 2 + 2 * c;
      reqs.push({ insertText: { location: { index: p }, text } });
      reqs.push({ updateTextStyle: { range: { startIndex: p, endIndex: p + text.length }, textStyle: {}, fields: "bold,italic" } });
      if (c === ni) reqs.push({ updateTextStyle: { range: { startIndex: p + note.length, endIndex: p + text.length }, textStyle: { italic: true }, fields: "bold,italic" } }); }
  }
  return reqs;
}
function buildPlan(doc, decisions, today, extra) {
  const T = readTables(doc); const inbox = T.inbox; if (!inbox) return { error: "no Inbox table" };
  const rows = inboxRows(inbox); const byRow = Object.fromEntries(rows.map((r) => [r.row, r]));
  for (const x of extra || []) byRow[x.row] = x;
  const nowRoom = Math.max(0, 3 - (T.now ? T.now.rows.slice(1).filter((r) => !blank(r)).length : 0));
  const dest = { bug: [], keep: [], now: [], next: [], later: [] }; const moved = []; const notes = []; const adds = []; const handled = []; let nowUsed = 0; const counts = {}; const seen = new Set();
  for (const d of decisions) {
    if (seen.has(d.row)) continue; seen.add(d.row);
    const src = byRow[d.row]; if (!src || src.blank || /\[Sorter:/i.test(src.note)) continue;
    let a = String(d.action || "stay"); if (a === "now" && nowUsed >= nowRoom) a = "next";
    if (a !== "stay" && !T[a]) a = "stay";
    if (a === "stay") {
      const text = ` [Sorter: ${clean(d.question || "Can you say a bit more about this?", 160)}]`;
      if (src.virtual) { adds.push({ src, question: text }); handled.push(src.qid); } else notes.push({ row: d.row, text });
      counts.stay = (counts.stay || 0) + 1; continue;
    }
    if (a === "now") nowUsed++;
    dest[a].push(rowValues(T[a], d, src, today)); counts[a] = (counts[a] || 0) + 1;
    if (src.virtual) handled.push(src.qid); else moved.push(d.row);
  }
  const groups = [];
  for (const k of Object.keys(dest)) if (dest[k].length) groups.push({ start: T[k].start, reqs: tableOps(T[k], dest[k]) });
  if (moved.length || notes.length || adds.length) groups.push({ start: inbox.start, reqs: [...inboxOps(inbox, rows, moved, notes), ...inboxAddOps(inbox, adds)] });
  groups.sort((a, b) => b.start - a.start);
  const requests = groups.flatMap((g) => g.reqs);
  return { requests, counts, moved: moved.length, notes: notes.length, handled };
}
function pending(doc) { const T = readTables(doc); if (!T.inbox) return { T, rows: [] }; return { T, rows: inboxRows(T.inbox).filter((r) => !r.blank && !/\[Sorter:/i.test(r.note)) }; }
export { readTables, inboxRows, buildPlan, pending, existing, blank, clean };
