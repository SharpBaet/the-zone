// zone-recovery v7 (Oct 31: straight double quotes in the reading break the app's read of the JSON once Notion escapes it, so every text field is
// stored with curly quotes; publish applies the same to older payloads, and { republish: true } rewrites the row even if it holds the same day;
// v6 Oct 29: honors each person's Readings row, on/off and book; v5 Oct 27: a Daily Log per person, Victoria added; v3/v4 Oct 25: Recovery Dharma, TOC-driven chapters; v2 Oct 25; v1 Oct 24): the daily recovery reading on Me and Today, serialized from a book a few paragraphs a day.
// v3: more than one book. zone_config.recovery_book picks the active one ('dharma' now; 'bigbook' to go back); every table row carries `book`.
//   bigbook — the 1938 original manuscript of Alcoholics Anonymous (public domain; silkworth.net "Original Manuscript" pages), 76 days
//   dharma  — Recovery Dharma, 2nd edition (Recovery Dharma Global, CC BY-NC 4.0; the free EPUB from recoverydharma.org/book)
// A reading's day numbers restart per book; "Recovery Read" on the Daily Log is matched to the book named in that row's Recovery JSON.
//   POST (x-zone-key) ?part=load    { book?, dry? } -> fetches the book, splits it into paragraphs, fills zone_recovery_src for that book (dry: just the report)
//   POST (x-zone-key) ?part=plan    { book? }       -> groups paragraphs into days of ~380-520 words (never across chapters), fills zone_recovery_days
//   POST (x-zone-key) ?part=today   { person, date?, book? } -> the next reading for that person
//   POST (x-zone-key) ?part=write   { person, date?, book?, force?, republish? } -> today + zone-ai recovery.writer (3 tries) + publish to the Daily Log row's Recovery
//                                     field as JSON { book, book_title, cite, n, total, chapter, chapter_title, title, word, reflection, try, journal, check, paras, ref };
//                                     if already written for the date, just publishes it (when the row exists and lacks it, or republish is set)
//   The person's Daily Log is found by Date (NOTION_KEY). pg_cron: zone-recovery-claire 9:15 UTC (write), zone-recovery-claire-publish 10:50 UTC;
//   zone-recovery-victoria 9:05 UTC (write), zone-recovery-victoria-publish 10:45 UTC (her brief lands at 4:15am CT).
import { createClient } from "npm:@supabase/supabase-js@2";
import { unzipSync, strFromU8 } from "npm:fflate@0.8.2";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const TZ = "America/Chicago";
// v5 (Oct 27): one Daily Log per person; Victoria reads the same book on her own day count
const LOGS: Record<string, string> = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699" };
// v6 (Oct 29): each person's Readings row (V · Settings / Zone Settings): "recovery|on|dharma" or "recovery|off"; off skips the write, the book overrides zone_config
const READINGS: Record<string, string> = { claire: "408ef44532cf8125898bf5cbdb916013", victoria: "408ef44532cf81798862cf7ce428fabb" };
async function readingPlan(person: string, key: string): Promise<{ on: boolean; book: string } | null> { const id = READINGS[person]; if (!id || !NKEY()) return null; try { const r = await fetch(`https://api.notion.com/v1/pages/${id}`, { headers: { Authorization: `Bearer ${NKEY()}`, "Notion-Version": "2022-06-28" } }); if (!r.ok) return null; const j = await r.json(); const line = text(j.properties?.Value).split(/\n+/).map((l: string) => l.trim().split("|")).find((p: string[]) => p[0] === "recovery"); if (!line) return null; return { on: (line[1] || "on").trim() !== "off", book: (line[2] || "").trim() }; } catch { return null; } }
const NKEY = () => (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
const BOOKS: Record<string, { title: string; cite: string; short: string }> = {
  bigbook: { title: "Alcoholics Anonymous", short: "Big Book", cite: "Alcoholics Anonymous, 1938 original manuscript (public domain)" },
  dharma: { title: "Recovery Dharma", short: "Recovery Dharma", cite: "Recovery Dharma, 2nd edition · Recovery Dharma Global · CC BY-NC 4.0" },
};
const DHARMA_EPUB = "https://drive.google.com/uc?export=download&id=1OGb6JdBBJixpYji5tCLJehQSmZb68qfN";
const SECTIONS: [number, string, string][] = [
  [0, "Foreword", "foreword"], [0, "The Doctor’s Opinion", "the-doctors-opinion-2"],
  [1, "Bill’s Story", "chapter-1-bills-story-2"], [2, "There Is a Solution", "chapter-2-there-is-a-solution-2"], [3, "More About Alcoholism", "chapter-3-more-about-alcoholism-2"],
  [4, "We Agnostics", "chapter-4-we-agnostics-2"], [5, "How It Works", "chapter-5-how-it-works-2"], [6, "Into Action", "chapter-6-into-action-2"],
  [7, "Working With Others", "chapter-7-working-with-others-2"], [9, "The Family Afterward", "chapter-9-the-family-afterward-2"], [11, "A Vision for You", "chapter-11-a-vision-for-you-2"],
];
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const unesc = (t: string) => t.replace(/&#8217;|&rsquo;/g, "\u2019").replace(/&#8216;|&lsquo;/g, "\u2018").replace(/&#8220;|&ldquo;/g, "\u201c").replace(/&#8221;|&rdquo;/g, "\u201d").replace(/&#8211;|&ndash;/g, "\u2013").replace(/&#8212;|&mdash;/g, "\u2014").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#039;|&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
const strip = (h: string) => unesc(h.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
// v7: curly quotes everywhere in the stored reading (pairs become “”, a stray one becomes ”), deep through arrays and objects
const smart = (s: string) => s.replace(/"([^"\n]*)"/g, "\u201c$1\u201d").replace(/"/g, "\u201d");
const smartAll = (v: any): any => typeof v === "string" ? smart(v) : Array.isArray(v) ? v.map(smartAll) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, smartAll(x)])) : v;
function paragraphs(html: string): string[] {
  const codes = [...html.matchAll(/<code[^>]*>([\s\S]*?)<\/code>/g)].map((m) => strip(m[1]).replace(/~/g, "")).filter((t) => t.length > 40);
  if (codes.length >= 3) return codes;
  const body = (html.match(/<article[\s\S]*?<\/article>/) || [html])[0];
  return [...body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => strip(m[1])).filter((t) => t.length > 60 && !/^(Tags:|Was this helpful|Related)/.test(t));
}
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
// Recovery Dharma: the EPUB's spine, in order; a heading starts a chapter, paragraphs follow
type Sec = { file: string; title: string; paras: string[] };
async function loadDharma(): Promise<Sec[]> {
  const r = await fetch(DHARMA_EPUB, { headers: { "User-Agent": "Mozilla/5.0 (The Zone reader)" }, redirect: "follow" });
  if (!r.ok) throw new Error(`epub ${r.status}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error(`not a zip (${buf.length} bytes; drive may have sent a page)`);
  const z = unzipSync(buf); const get = (p: string) => z[p] ? strFromU8(z[p]) : "";
  const opfPath = (get("META-INF/container.xml").match(/full-path="([^"]+)"/) || [])[1]; if (!opfPath) throw new Error("no container.xml");
  const opf = get(opfPath); const dir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
  const items: Record<string, string> = {}; for (const m of opf.matchAll(/<item\b[^>]*>/g)) { const id = (m[0].match(/\bid="([^"]+)"/) || [])[1], href = (m[0].match(/\bhref="([^"]+)"/) || [])[1]; if (id && href) items[id] = decodeURIComponent(href); }
  const spine = [...opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)].map((m) => items[m[1]]).filter(Boolean);
  // this EPUB is a converted PDF: no <p>/<h> tags, flat <div> blocks of <span>s. Chapters come from the table of contents (nav.xhtml, one entry per file).
  const tc = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\b(Ii|Iii|Iv)\./g, (m) => m.toUpperCase()).replace(/\bI\. /, "I. ");
  const nav = get(dir + "nav.xhtml") || get(Object.keys(z).find((k) => /nav\.xhtml$/.test(k)) || ""); const toc: Record<string, string> = {};
  for (const m of nav.matchAll(/<a\s+href="([^"#]+)(?:#[^"]*)?"[^>]*>([^<]+)<\/a>/g)) { const f = decodeURIComponent(m[1]); if (!toc[f]) toc[f] = tc(strip(m[2])); }
  const out: Sec[] = []; let title = "", stories = false;
  for (const href of spine) {
    const html = get(dir + href) || get(href); if (!html) continue;
    if (toc[href]) { let t = toc[href]; if (/^II\. /i.test(t)) stories = true; else if (/^III\. /i.test(t)) stories = false; else if (stories) t = `A story: ${t}`; title = t; }
    const body = (html.match(/<body[^>]*>([\s\S]*)<\/body>/i) || [, html])[1];
    const ps = [...body.matchAll(/<div[^>]*>([\s\S]*?)<\/div>/gi)].map((m) => strip(m[1])).filter((x) => x.length > 40 && x !== x.toUpperCase());
    out.push({ file: href, title: title || "(untitled)", paras: ps });
  }
  return out;
}
async function notionFind(date: string, key: string, logDb: string) {
  const r = await fetch(`https://api.notion.com/v1/databases/${logDb}/query`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, page_size: 1 }) });
  if (!r.ok) throw new Error(`notion query ${r.status}`); const j = await r.json(); return j.results?.[0] || null;
}
const rt = (t: string) => { const out: any[] = []; for (let i = 0; i < t.length; i += 1900) out.push({ text: { content: t.slice(i, i + 1900) } }); return out; };
const text = (p: any) => (p?.rich_text || []).map((t: any) => t.plain_text || "").join("");
function tidyJson(t: string) { const s0 = t.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""); try { JSON.parse(s0); return s0; } catch { /* fix */ } let out = "", inStr = false, esc = false; for (const ch of s0) { if (inStr) { if (esc) { esc = false; out += ch; continue; } if (ch === "\\") { esc = true; out += ch; continue; } if (ch === '"') { inStr = false; out += ch; continue; } if (ch === "\n") { out += "\\n"; continue; } if (ch === "\r") continue; if (ch === "\t") { out += "\\t"; continue; } out += ch; continue; } if (ch === '"') inStr = true; out += ch; } return out; }
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const url = new URL(req.url); const part = url.searchParams.get("part") || "today"; const log: string[] = [];
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    if (!KEY || req.headers.get("x-zone-key") !== KEY) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const { data: bk } = await sb.from("zone_config").select("value").eq("key", "recovery_book").maybeSingle();
    const planPerson = String(body.person || "claire").toLowerCase(); const plan = /^(today|write)$/.test(part) ? await readingPlan(planPerson, "recovery") : null;
    if (plan && !plan.on) return json({ ok: true, skipped: "plan is off", person: planPerson });
    const book = String(body.book || (plan && plan.book) || bk?.value || "bigbook"); const B = BOOKS[book]; if (!B) return json({ error: `unknown book ${book}` }, 400);
    if (part === "load") {
      let secs: Sec[] = [];
      if (book === "dharma") secs = await loadDharma();
      else for (const [ch, title, slug] of SECTIONS) { let html = ""; for (const s of [slug, slug.replace(/-2$/, "")]) { try { const r = await fetch(`https://silkworth.net/alcoholics-anonymous/${s}/`, { headers: { "User-Agent": "Mozilla/5.0 (The Zone reader)" } }); if (r.ok) { html = await r.text(); break; } } catch { /* next */ } } secs.push({ file: slug, title: `${ch}|${title}`, paras: html ? paragraphs(html) : [] }); }
      const skip = /^(contents|table of contents|preface|copyright|title page|cover|dedication|acknowledg|about this book|notes?$|index$|colophon|appendix|glossary|resources|inquiry questions|recovery dharma meeting format|meeting (format|guidelines)|II\. |III\. )/i;
      const report = secs.map((s) => ({ file: s.file, title: s.title, paragraphs: s.paras.length, words: s.paras.reduce((a, p) => a + words(p), 0), use: s.paras.length >= 3 && !skip.test(s.title) }));
      if (body.dry) return json({ ok: true, book, dry: true, report });
      await sb.from("zone_recovery_src").delete().eq("book", book); let ord = 0, ch = 0, lastTitle = "";
      for (const s of secs) { if (!(s.paras.length >= 3) || skip.test(s.title)) continue;
        let chapter: number, chapterTitle: string;
        if (book === "bigbook") { const [c, t] = s.title.split("|"); chapter = Number(c); chapterTitle = t; }
        else { if (s.title !== lastTitle) { ch++; lastTitle = s.title; } chapter = ch; chapterTitle = s.title; }
        const rows = s.paras.map((p) => ({ book, chapter, chapter_title: chapterTitle, ord: ++ord, para: p }));
        for (let i = 0; i < rows.length; i += 100) { const { error } = await sb.from("zone_recovery_src").insert(rows.slice(i, i + 100)); if (error) throw new Error(error.message); } }
      return json({ ok: true, book, paragraphs: ord, report });
    }
    if (part === "plan") {
      const { data: src } = await sb.from("zone_recovery_src").select("chapter,chapter_title,ord,para").eq("book", book).order("ord"); if (!src?.length) return json({ error: "no source; run ?part=load first" }, 400);
      await sb.from("zone_recovery_days").delete().eq("book", book); const days: any[] = []; let cur: any = null;
      for (const p of src) { const w = words(p.para);
        if (!cur || cur.chapter !== p.chapter || cur.words + w > 520 && cur.words >= 300) { if (cur) days.push(cur); cur = { book, n: days.length + 1, chapter: p.chapter, chapter_title: p.chapter_title, start_ord: p.ord, end_ord: p.ord, words: w }; }
        else { cur.end_ord = p.ord; cur.words += w; } }
      if (cur) days.push(cur);
      const merged: any[] = []; for (const d of days) { const prev = merged[merged.length - 1]; if (prev && prev.chapter === d.chapter && d.words < 160 && prev.words + d.words <= 620) { prev.end_ord = d.end_ord; prev.words += d.words; } else merged.push({ ...d, n: merged.length + 1 }); }
      for (let i = 0; i < merged.length; i += 100) { const { error } = await sb.from("zone_recovery_days").insert(merged.slice(i, i + 100)); if (error) throw new Error(error.message); }
      return json({ ok: true, book, days: merged.length, first: merged[0], last: merged[merged.length - 1] });
    }
    const person = String(body.person || "claire").toLowerCase(); const LOG_DB = LOGS[person]; if (!LOG_DB) return json({ error: `unknown person ${person}` }, 400); const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? body.date : new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    async function publish(payload0: any) {
      if (!NK) return "no Notion key"; const payload = smartAll(payload0); // v7
      const page = await notionFind(date, NK, LOG_DB); if (!page) return "no Daily Log row for the date yet";
      const cur = text(page.properties?.Recovery);
      if (cur && !body.force && !body.republish) { try { const c = JSON.parse(cur); if (c.n === payload.n && (c.book || "bigbook") === payload.book) return "already on the row"; } catch { /* rewrite it */ } }
      const r = await fetch(`https://api.notion.com/v1/pages/${page.id}`, { method: "PATCH", headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: JSON.stringify({ properties: { Recovery: { rich_text: rt(JSON.stringify(payload)) } } }) });
      return r.ok ? "published" : `notion ${r.status}`;
    }
    async function today() {
      const { count } = await sb.from("zone_recovery_days").select("n", { count: "exact", head: true }).eq("book", book); const total = count || 0; if (!total) throw new Error(`no plan for ${book}; run ?part=load then ?part=plan`);
      const { data: have } = await sb.from("zone_recovery_written").select("n,book").eq("person", person).eq("date", date).maybeSingle();
      let n = have && have.book === book ? have.n : 0;
      if (!n) { // the highest "Recovery Read" for this book in recent rows, else the last day written for it
        let readN = 0; if (NK) { try { const r = await fetch(`https://api.notion.com/v1/databases/${LOG_DB}/query`, { method: "POST", headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: JSON.stringify({ filter: { property: "Recovery Read", rich_text: { is_not_empty: true } }, sorts: [{ property: "Date", direction: "descending" }], page_size: 12 }) }); const j = await r.json();
          for (const p of j.results || []) { let rb = "bigbook"; try { rb = JSON.parse(text(p.properties?.Recovery) || "{}").book || "bigbook"; } catch { /* */ } if (rb !== book) continue; const v = parseInt(text(p.properties?.["Recovery Read"])); if (!isNaN(v)) readN = Math.max(readN, v); } } catch { /* */ } }
        const { data: last } = await sb.from("zone_recovery_written").select("n,date").eq("person", person).eq("book", book).order("date", { ascending: false }).limit(1).maybeSingle();
        const lastN = last && last.date < date ? last.n : 0; n = Math.min(total, Math.max(readN, lastN) + 1); }
      const { data: d } = await sb.from("zone_recovery_days").select("*").eq("book", book).eq("n", n).maybeSingle(); if (!d) throw new Error(`no day ${n} in ${book}`);
      const { data: ps } = await sb.from("zone_recovery_src").select("para").eq("book", book).gte("ord", d.start_ord).lte("ord", d.end_ord).order("ord");
      const ref = book === "bigbook" ? (d.chapter ? `Chapter ${d.chapter}, ${d.chapter_title}` : d.chapter_title) : d.chapter_title;
      return { book, book_title: B.title, cite: B.cite, n, total, chapter: d.chapter, chapter_title: d.chapter_title, paras: (ps || []).map((x: any) => x.para), date, ref };
    }
    if (part === "today") return json(await today());
    if (part === "write") {
      if (!body.force) { const { data: have } = await sb.from("zone_recovery_written").select("n,book,written").eq("person", person).eq("date", date).maybeSingle(); if (have && have.book === book) { if (have.written && body.republish) await sb.from("zone_recovery_written").update({ written: smartAll(have.written) }).eq("person", person).eq("date", date); const p = have.written ? await publish(have.written) : "nothing stored"; return json({ ok: true, skipped: "already written", book, n: have.n, log: [p] }); } }
      const t = await today(); log.push(`${book} day ${t.n} of ${t.total}`);
      const post = async (path: string, b: unknown) => { const r = await fetch(`${BASE}/${path}`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify(b) }); const tx = await r.text(); let d: any = tx; try { d = JSON.parse(tx); } catch { /* */ } return { ok: r.ok, status: r.status, data: d }; };
      let written: any = null;
      for (let attempt = 1; attempt <= 3 && !written; attempt++) { const ai = await post("zone-ai", { key: "recovery.writer", person, messages: [`READING:\n${JSON.stringify({ book: t.book, book_title: t.book_title, cite: t.cite, chapter: t.chapter, chapter_title: t.chapter_title, n: t.n, total: t.total, paras: t.paras })}`], thinking: false }); if (!ai.ok || !ai.data?.ok) { log.push(`write ${attempt} failed: ${String(ai.data?.error || ai.status).slice(0, 80)}`); continue; } try { written = JSON.parse(tidyJson(ai.data.text)); } catch (e) { log.push(`parse ${attempt}: ${String((e as Error).message).slice(0, 60)}`); } }
      if (!written) throw new Error("three tries, no reading");
      const payload = smartAll({ book: t.book, book_title: t.book_title, cite: t.cite, n: t.n, total: t.total, chapter: t.chapter, chapter_title: t.chapter_title, ref: t.ref, title: written.title, word: written.word, reflection: written.reflection, try: written.try, journal: written.journal, check: written.check, paras: t.paras });
      await sb.from("zone_recovery_written").upsert({ person, date, book, n: t.n, written: payload });
      log.push(await publish(payload));
      return json({ ok: true, person, date, book, n: t.n, title: written.title, log });
    }
    return json({ error: "unknown part" }, 400);
  } catch (e) { const msg = String((e as Error).message || e); log.push(`ERROR ${msg}`); try { await sb.rpc("zone_push", { p_title: "The Zone: recovery reading failed", p_message: log.join(" · "), p_priority: 3, p_tags: "warning" }); } catch { /* */ } return json({ ok: false, error: msg, log }, 500); }
});
