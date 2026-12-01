// v5 (Nov 23, "Live roadmap 3b" chat): the parsed doc for the live roadmap page. Pure, no I/O; also tested in node.
// parseDoc(doc) -> { revision, title, northstar, tables: { inbox, bugs, now, next, later, carried, keep, decisions, shipped, parked } }
// Each table is { head: [header cells], rows: [[cell text, ...], ...] } with blank rows dropped. Tables are found by the heading above them,
// the same way plan.js finds the Inbox, so a renamed heading drops its table here too (the page then shows it empty, nothing breaks).
const norm = (s) => String(s || "").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
const runText = (els) => (els || []).map((e) => (e && e.textRun && e.textRun.content) || "").join("");
const cellText = (cell) => (cell.content || []).map((c) => c.paragraph ? runText(c.paragraph.elements) : "").join("").replace(/\n+$/, "").replace(/\s*\n\s*/g, " ").trim();
function keyFor(head) {
  const h = norm(head);
  if (h === "inbox") return "inbox"; if (h === "bugs") return "bugs"; if (h === "now") return "now"; if (h === "next") return "next"; if (h === "later") return "later";
  if (h.indexOf("carried") === 0) return "carried"; if (h.indexOf("lose") >= 0) return "keep"; if (h === "decisions") return "decisions";
  if (h === "shipped") return "shipped"; if (h === "parked") return "parked";
  return "";
}
function parseDoc(doc) {
  const content = (doc.body && doc.body.content) || (doc.tabs && doc.tabs[0] && doc.tabs[0].documentTab && doc.tabs[0].documentTab.body.content) || [];
  let head = "", afterNorth = false; const tables = {}; let northstar = "";
  for (const el of content) {
    if (el.paragraph) {
      const st = (el.paragraph.paragraphStyle && el.paragraph.paragraphStyle.namedStyleType) || ""; const text = runText(el.paragraph.elements).trim();
      if (st.indexOf("HEADING") === 0) { head = text; afterNorth = norm(text) === "north star"; continue; }
      if (afterNorth && text && !northstar) northstar = text.slice(0, 400);
      continue;
    }
    if (!el.table || !head) continue;
    const key = keyFor(head); if (!key || tables[key]) continue;
    const rows = (el.table.tableRows || []).map((r) => (r.tableCells || []).map((c) => cellText(c).slice(0, 2000)));
    if (!rows.length) continue;
    tables[key] = { head: rows[0], rows: rows.slice(1).filter((r) => r.some((c) => c)) };
  }
  return { revision: doc.revisionId || "", title: doc.title || "", northstar, tables };
}
// a doc trimmed to what parseDoc reads (for ?part=stash by hand, where the full Docs JSON is too large to send)
export { parseDoc, keyFor };
