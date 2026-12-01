// zone-index: builds the dashboard's index so it never has to search Notion (searches are capped on her plan).
// POST { log: [Notion API pages from the Daily Log, newest first], list: [Notion API pages from the Zone List] }
// -> { rt: Notion rich_text array (the index JSON in 1,900-char pieces), check, rows, items }
// v17 (Nov 14): the finish ritual. Books also carry vd (Verdict: last 4 lines, YYYY-MM-DD|Person|text, up to 300 chars each) and
// ll (Loved Line: last 4 lines, same shape, up to 500 chars each). A person's vd line is the record that she finished the book. Additive only.
// v16 (Nov 2): the task model. List items also carry en (Energy: Light / Deep), es (Estimate Source: Guessed / Mine / Learned),
// ac (Actual minutes) and pv (Private: 1). Additive only.
// v3 (Oct 9): list items also carry Alice fields when set: own (Owner), as (Alice Status), au (Alice Updated),
// an (Alice Notes as an array of lines: first line + last 6 lines, each up to 220 chars; straight double quotes and backslashes
// are swapped for curly quotes / slashes so the JSON survives Notion's text escaping)
// v4 (Oct 9): each day row also carries w, the spots Birdie walked that day (from Birdie Walks "time|spot" lines), for
// Birdie's passport and the least-recent-spot suggestion. Additive only: everything from v3 is unchanged.
// v5 (Oct 10): Alice's desk, phase 2. List items also carry jt (Job Type), ao (Alice Options: up to 4 lines, 40 chars each),
// cr (Claire Reply: newest 3 lines), and out (Outcome: one line). Additive only.
// v6 (Oct 16): the task model. List items also carry f (Focus: the day it's one of her top 3). Additive only.
// v15 (Oct 24): the shelf. The function also queries the Zone Books database (NOTION_KEY) and adds books: [{ i, t (title),
// a (author), who, fmt, s (status), p (progress 0-100), r (rating), st (started), fn (finished), lr (last read), n (Nights: last 21
// lines), nt (Notes: last 12 lines), cv (cover url), ol (OLID), hh (household), cb (club), v (votes) }]. Additive only.
// v14 (Oct 22): sc (Scheduled start, full ISO).
// v13 (Oct 22): List v2 fields on list items: rp (Repeat), sz (Snooze Until), wo (Waiting On), ws (Waiting Since), pj (Project),
// est (Estimate minutes), st (Steps lines, up to 15), ld (Last Done). Additive only.
// v7 (Oct 18): Logbook records. The function itself queries the Zone Records database (NOTION_KEY) for the newest 200 rows
// and adds rec: [{ i (page id), n (record type), t (When start, ISO), x (note, first 80 chars) }], newest first. Additive only;
// if the query fails the index is built without rec, as before.
const RECORDS_DB = "b7ba7a8269b4486484bf3f8440a38978"; // The Zone · Zone Records
const BOOKS_DB = "36d3ae2751bb463cada25796aa5416fd"; // The Zone · Zone Books
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const text = (p: any) => (p?.title || p?.rich_text || []).map((t: any) => t?.plain_text || "").join("");
const safe = (l: string) => l.replace(/\\/g, "/").replace(/"([^"]*)"/g, "“$1”").replace(/"/g, "”");
const lines = (raw: string) => raw.split(/\r?\n+/).map((x) => x.trim()).filter(Boolean);
const noteLines = (raw: string) => { const l = lines(raw).map((x) => safe(x.length > 220 ? x.slice(0, 217) + "..." : x));
  return l.length <= 7 ? l : [l[0], ...l.slice(-6)]; };
const walkSpots = (raw: string) => [...new Set(raw.split(/\r?\n+/).map((l) => (l.split("|")[1] || "").trim()).filter(Boolean).map((s) => safe(s.slice(0, 60))))];
const nkey = () => (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
async function records(): Promise<any[]> {
  const key = nkey(); if (!key) return [];
  const out: any[] = []; let cursor: string | undefined;
  try {
    for (let page = 0; page < 2; page++) {
      const r = await fetch(`https://api.notion.com/v1/databases/${RECORDS_DB}/query`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
        body: JSON.stringify({ sorts: [{ property: "When", direction: "descending" }], page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) });
      if (!r.ok) break; const j = await r.json();
      for (const p of j.results || []) { const pr = p.properties || {}; const n = safe(text(pr.Name).trim().slice(0, 60)); const t = pr.When?.date?.start || ""; if (!n || !t) continue;
        const x: any = { i: String(p.id || "").replace(/-/g, ""), n, t }; const note = text(pr.Note).trim(); if (note) x.x = safe(note.split(/\r?\n/)[0].slice(0, 80)); out.push(x); }
      if (!j.has_more) break; cursor = j.next_cursor;
    }
  } catch { /* the index is built without rec */ }
  return out;
}
async function books(): Promise<any[]> {
  const key = nkey(); if (!key) return [];
  const out: any[] = []; let cursor: string | undefined;
  try {
    for (let page = 0; page < 3; page++) {
      const r = await fetch(`https://api.notion.com/v1/databases/${BOOKS_DB}/query`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
        body: JSON.stringify({ sorts: [{ timestamp: "last_edited_time", direction: "descending" }], page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }) });
      if (!r.ok) break; const j = await r.json();
      for (const p of j.results || []) { const pr = p.properties || {}; const t = safe(text(pr.Title).trim().slice(0, 120)); if (!t) continue;
        const x: any = { i: String(p.id || "").replace(/-/g, ""), t, s: pr.Status?.select?.name || "Next" };
        const a = safe(text(pr.Author).trim().slice(0, 80)); if (a) x.a = a;
        const who = pr.Who?.select?.name || ""; if (who) x.who = who; const fmt = pr.Format?.select?.name || ""; if (fmt) x.fmt = fmt;
        if (typeof pr.Progress?.number === "number") x.p = pr.Progress.number; if (typeof pr.Rating?.number === "number") x.r = pr.Rating.number;
        const st = (pr.Started?.date?.start || "").slice(0, 10); if (st) x.st = st; const fn = (pr.Finished?.date?.start || "").slice(0, 10); if (fn) x.fn = fn; const lr = (pr["Last Read"]?.date?.start || "").slice(0, 10); if (lr) x.lr = lr;
        const n = lines(text(pr.Nights)).slice(-21).map((o) => safe(o.slice(0, 60))); if (n.length) x.n = n;
        const nt = lines(text(pr.Notes)).slice(-12).map((o) => safe(o.slice(0, 240))); if (nt.length) x.nt = nt;
        const cv = String(pr.Cover?.url || "").trim(); if (cv) x.cv = cv; const ol = text(pr.OLID).trim(); if (ol) x.ol = safe(ol.slice(0, 40));
        if (pr.Household?.checkbox) x.hh = 1; if (pr.Club?.checkbox) x.cb = 1; const v = safe(text(pr.Votes).trim().slice(0, 80)); if (v) x.v = v;
        // v17: the finish ritual, one line per reader
        const vd = lines(text(pr.Verdict)).slice(-4).map((o) => safe(o.slice(0, 300))); if (vd.length) x.vd = vd;
        const ll = lines(text(pr["Loved Line"])).slice(-4).map((o) => safe(o.slice(0, 500))); if (ll.length) x.ll = ll;
        out.push(x); }
      if (!j.has_more) break; cursor = j.next_cursor;
    }
  } catch { /* the index is built without books */ }
  return out;
}
Deno.serve(async (req) => {
  try {
    const { log, list } = await req.json();
    const rows = (Array.isArray(log) ? log : []).map((r: any) => { const x: any = { d: r?.properties?.Date?.date?.start?.slice(0, 10) || "", id: String(r?.id || "").replace(/-/g, "") };
      const w = walkSpots(text(r?.properties?.["Birdie Walks"])); if (w.length) x.w = w; return x; }).filter((r: any) => r.d && r.id);
    const items = (Array.isArray(list) ? list : []).map((r: any) => { const p = r?.properties || {}; const x: any = {
      id: String(r?.id || "").replace(/-/g, ""), n: text(p.Name), k: p.Kind?.select?.name || "To-do", a: p.Area?.select?.name || "", s: p.Status?.select?.name || "Open",
      due: (p.Due?.date?.start || "").slice(0, 10), star: !!p.Star?.checkbox, c: r?.created_time || "", done: (p["Done On"]?.date?.start || "").slice(0, 10), src: p.Source?.select?.name || "" };
      const own = p.Owner?.select?.name || ""; if (own) x.own = own;
      const as = p["Alice Status"]?.select?.name || ""; if (as) x.as = as;
      const an = noteLines(text(p["Alice Notes"])); if (an.length) x.an = an;
      const au = (p["Alice Updated"]?.date?.start || "").slice(0, 10); if (au) x.au = au;
      const jt = p["Job Type"]?.select?.name || ""; if (jt) x.jt = jt;
      const ao = lines(text(p["Alice Options"])).slice(0, 4).map((o) => safe(o.slice(0, 40))); if (ao.length) x.ao = ao;
      const cr = lines(text(p["Claire Reply"])).slice(0, 3).map((o) => safe(o.slice(0, 220))); if (cr.length) x.cr = cr;
      const out = text(p.Outcome).trim(); if (out) x.out = safe(out.split(/\r?\n/)[0].slice(0, 220));
      const f = (p.Focus?.date?.start || "").slice(0, 10); if (f) x.f = f;
      // v13 (Oct 22, List v2): repeats, snooze, waiting on, project, estimate, steps, last done
      const rp = text(p.Repeat).trim(); if (rp) x.rp = safe(rp.slice(0, 60));
      const sz = (p["Snooze Until"]?.date?.start || "").slice(0, 10); if (sz) x.sz = sz;
      const wo = text(p["Waiting On"]).trim(); if (wo) x.wo = safe(wo.slice(0, 80));
      const ws = (p["Waiting Since"]?.date?.start || "").slice(0, 10); if (ws) x.ws = ws;
      const pj = text(p.Project).trim(); if (pj) x.pj = safe(pj.slice(0, 60));
      if (typeof p.Estimate?.number === "number") x.est = p.Estimate.number;
      const st = lines(text(p.Steps)).slice(0, 15).map((o) => safe(o.slice(0, 120))); if (st.length) x.st = st;
      const ld = (p["Last Done"]?.date?.start || "").slice(0, 10); if (ld) x.ld = ld;
      const sc = p.Scheduled?.date?.start || ""; if (sc) x.sc = sc; // v14: when Schedule it put it on her calendar
      // v16 (Nov 2, the task model): energy, where the estimate came from, actual minutes, private
      const en = p.Energy?.select?.name || ""; if (en) x.en = en;
      const es = p["Estimate Source"]?.select?.name || ""; if (es) x.es = es;
      if (typeof p.Actual?.number === "number") x.ac = p.Actual.number;
      if (p.Private?.checkbox) x.pv = 1;
      return x; }).filter((x: any) => x.id && x.n);
    const [rec, bks] = await Promise.all([records(), books()]);
    const at = new Date().toISOString();
    const payload: any = { at, rows, list: items }; if (rec.length) payload.rec = rec; if (bks.length) payload.books = bks;
    const body = JSON.stringify(payload);
    const rt = []; for (let i = 0; i < body.length && rt.length < 90; i += 1900) rt.push({ text: { content: body.slice(i, i + 1900) } });
    const when = new Date().toLocaleString("en-US", { timeZone: "America/Chicago", weekday: "short", hour: "numeric", minute: "2-digit" });
    return json({ rt, rows: rows.length, items: items.length, records: rec.length, books: bks.length, check: `Updated ${when} · ${rows.length} days · ${items.length} list items${rec.length ? ` · ${rec.length} records` : ""}${bks.length ? ` · ${bks.length} books` : ""}` });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
