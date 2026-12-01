import { createClient } from "npm:@supabase/supabase-js@2";

// zone-gita v9 (Oct 20; v8/v9: ?part=stored returns plain text, not a JSON object): the six-month Bhagavad Gita devotional. (v2 previews; v3 escape-free JSON; v4 opening quotes + probe; v5 line breaks as ¶; v6 Victoria;
// v7 runs BEFORE the brief: publish always stores the day in zone_gita_days, writes Notion when the row exists, otherwise leaves it pending;
// ?part=stored returns the stored devotional for the brief and radio writers; ?part=attach writes a pending one to the row once the brief has created it.)
// Text: Annie Besant's translation (1922, public domain) verse by verse in zone_gita_verses; Edwin Arnold's
// The Song Celestial (1885, public domain) chapter by chapter in zone_gita_arnold; 158 readings in zone_gita_plan.
// The plan waits for her: the next reading is one past the highest "Gita Read" on her Daily Log. Sundays are a weekly review
// (once at least one reading is done). Nothing is written to a day before the plan's start date (a preview comes back instead).
// POST ?part=today   { person?, date? }            -> the reading (or the review) for that day, with its verses and Arnold's chapter
// POST ?part=publish { person?, date?, writer }    -> checks the writer's JSON, keeps only Arnold lines that really exist,
//                                                     and writes Gita (JSON) and Word on that day's Daily Log row
// Auth: x-zone-key must match zone_config.zone_job_key (the Make scenario sends it).
const TZ = "America/Chicago";
const OF = 158;
const PEOPLE: Record<string, { db: string; start: string }> = {
  claire: { db: "0d6ef44532cf82be900981656f36aaa5", start: "2026-10-19" },
  victoria: { db: "527e1637bdc64a7f9c905713893ea699", start: "2026-10-19" },
};
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const NK = Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "";
const NH = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const todayCT = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const dow = (d: string) => new Date(d + "T12:00:00Z").getUTCDay();
const addDays = (d: string, n: number) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const PARTS = ["", "Part one · the way of action", "Part two · the way of devotion", "Part three · the way of knowledge"];
const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("");

async function rows(db: string, filter: unknown, sorts: unknown[] = [], size = 20) {
  const r = await fetch(`https://api.notion.com/v1/databases/${db}/query`, { method: "POST", headers: NH, body: JSON.stringify({ filter, sorts, page_size: size }) });
  const j = await r.json(); if (!r.ok) throw new Error(`notion ${r.status}: ${j?.message || ""}`); return j.results || [];
}
async function lastRead(db: string, before: string) {
  const rs = await rows(db, { and: [{ property: "Gita Read", rich_text: { is_not_empty: true } }, { property: "Date", date: { on_or_before: before } }] }, [{ property: "Date", direction: "descending" }], 30);
  let n = 0; for (const r of rs) { const v = parseInt(txt(r.properties?.["Gita Read"]), 10); if (v > n) n = v; } return n;
}
async function reading(n: number) {
  const { data: p } = await sb.from("zone_gita_plan").select("*").eq("n", n).maybeSingle();
  if (!p) throw new Error(`no reading ${n}`);
  const { data: vs } = await sb.from("zone_gita_verses").select("vstart,vend,speaker,text").eq("ch", p.ch).gte("vstart", p.vstart).lte("vstart", p.vend).order("vstart");
  const { data: ar } = await sb.from("zone_gita_arnold").select("text").eq("ch", p.ch).maybeSingle();
  const ref = `Chapter ${p.ch}, ${p.vstart === p.vend ? "verse " + p.vstart : `verses ${p.vstart}–${p.vend}`}`;
  return { n, of: OF, ch: p.ch, vstart: p.vstart, vend: p.vend, part: p.part, partName: PARTS[p.part], ref,
    verses: (vs || []).map((v: any) => ({ v: v.vstart === v.vend ? String(v.vstart) : `${v.vstart}–${v.vend}`, s: v.speaker || "", t: v.text })),
    arnold: String(ar?.text || "").replace(/\[FN#[^\]]*\]/g, "") };
}
async function today(person: string, date: string) {
  const P = PEOPLE[person]; if (!P) throw new Error("unknown person");
  const preview = date < P.start;
  const last = preview ? 0 : await lastRead(P.db, addDays(date, -1));
  if (!preview && last > 0 && dow(date) === 0) { // Sunday review of the last seven days
    const rs = await rows(P.db, { and: [{ property: "Date", date: { on_or_after: addDays(date, -7) } }, { property: "Date", date: { before: date } }, { property: "Gita Read", rich_text: { is_not_empty: true } }] }, [{ property: "Date", direction: "ascending" }], 10);
    const week: any[] = [];
    for (const r of rs) { let g: any = {}; try { g = JSON.parse(txt(r.properties?.Gita).replace(/\\/g, "")); } catch { /* */ } week.push({ date: r.properties?.Date?.date?.start, n: g.n || parseInt(txt(r.properties?.["Gita Read"]), 10), ref: g.ref || "", word: g.word || "", title: g.title || "", check: txt(r.properties?.["Gita Check"]) }); }
    const next = Math.min(OF, last + 1); const nx = await reading(next);
    return { person, date, review: true, done: last, of: OF, week, next: { n: next, ref: nx.ref } };
  }
  const n = Math.min(OF, last + 1);
  return { person, date, review: false, preview, ...(await reading(n)) };
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
async function publish(person: string, date: string, writer: unknown) {
  const P = PEOPLE[person]; if (!P) throw new Error("unknown person");
  const R: any = await today(person, date);
  let w: any = writer; if (typeof w === "string") { const s = w.replace(/```(json)?/g, "").trim(); w = JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1)); }
  const clip = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
  let g: any;
  if (R.review) g = { v: 1, review: true, date, done: R.done, of: OF, week: R.week, next: R.next, title: clip(w.title, 90), summary: clip(w.summary, 900), thread: clip(w.thread, 400), carry: clip(w.carry, 200), journal: clip(w.journal, 240), word: clip(w.word, 30), check: clip(w.check, 160) };
  else {
    // keep only Arnold lines that are really in his chapter (the writer must quote, not compose)
    const hay = norm(R.arnold); const echo = String(w.echo || "").split(/\n+/).map((l) => l.trim()).filter((l) => l && norm(l).length > 6 && hay.includes(norm(l))).slice(0, 10).join("\n");
    g = { v: 1, date, n: R.n, of: OF, ch: R.ch, vstart: R.vstart, vend: R.vend, part: R.part, partName: R.partName, ref: R.ref, verses: R.verses, echo,
      title: clip(w.title, 90), word: clip(w.word, 30), reflection: clip(w.reflection, 1400), try: clip(w.try, 260), sit: clip(w.sit, 200), journal: clip(w.journal, 240), check: clip(w.check, 160) };
  }
  if (!g.word) throw new Error("writer gave no word");
  // no backslash escapes anywhere in what Notion stores: line breaks become ¶ (Notion drops U+2028) and inner quotes become curly quotes,
  // so the dashboard can read it whatever escaping Notion's text export adds (it strips backslashes, then JSON.parse)
  const safe = (v: any): any => typeof v === "string" ? v.replace(/\r/g, "").replace(/\n/g, "¶").replace(/\\/g, "").replace(/"([^"]*)"/g, "“$1”").replace(/"(?=[A-Za-z0-9])/g, "“").replace(/"/g, "”").replace(/[\u0000-\u001f]/g, " ")
    : Array.isArray(v) ? v.map(safe) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, safe(x)])) : v;
  g = safe(g);
  const s = JSON.stringify(g); const chunks: any[] = []; for (let i = 0; i < s.length; i += 1900) chunks.push({ text: { content: s.slice(i, i + 1900) } });
  if (R.preview) { await sb.from("zone_gita_src").upsert({ name: `preview:${person}:${date}`, body: s, fetched_at: new Date().toISOString() }); return { ok: true, preview: true, wrote: false, bytes: s.length, gita: g }; } // kept for checking before the start date
  await sb.from("zone_gita_days").upsert({ person, date, gita: g, word: g.word, published_at: null }); // v7: stored first, so the brief and radio can use it
  const wrote = await attach(person, date);
  return { ok: true, wrote: wrote.wrote, pending: !wrote.wrote, person, date, n: g.n, review: !!g.review, word: g.word, echo_lines: g.echo ? g.echo.split("¶").length : 0, bytes: s.length };
}
// write a stored day to the Daily Log row (Gita + Word); a row that doesn't exist yet leaves it pending for the brief's attach step
async function attach(person: string, date: string) {
  const P = PEOPLE[person]; if (!P) throw new Error("unknown person");
  const { data: d } = await sb.from("zone_gita_days").select("gita,word,published_at").eq("person", person).eq("date", date).maybeSingle();
  if (!d) return { ok: false, wrote: false, reason: "nothing stored" };
  const rs = await rows(P.db, { property: "Date", date: { equals: date } }, [], 1);
  if (!rs[0]) return { ok: true, wrote: false, reason: "no row yet" };
  const s = JSON.stringify(d.gita); const chunks: any[] = []; for (let i = 0; i < s.length; i += 1900) chunks.push({ text: { content: s.slice(i, i + 1900) } });
  const r = await fetch(`https://api.notion.com/v1/pages/${rs[0].id}`, { method: "PATCH", headers: NH, body: JSON.stringify({ properties: { Gita: { rich_text: chunks }, Word: { rich_text: [{ text: { content: String(d.word || "") } }] } } }) });
  if (!r.ok) throw new Error(`notion write ${r.status}: ${(await r.text()).slice(0, 200)}`);
  await sb.from("zone_gita_days").update({ published_at: new Date().toISOString() }).eq("person", person).eq("date", date);
  return { ok: true, wrote: true, n: d.gita?.n, word: d.word };
}

Deno.serve(async (req) => {
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "unauthorized" }, 401);
    const part = new URL(req.url).searchParams.get("part") || "today";
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const person = String(body.person || "claire").toLowerCase();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || "") ? body.date : todayCT();
    if (part === "today") return json(await today(person, date));
    if (part === "publish") return json(await publish(person, date, body.writer));
    // v9: plain text (the devotional's JSON text, or none). Make only parses JSON objects; text stays a string in its data,
    // which its TransformToJSON step turns into the quoted string the writers' message fields need.
    if (part === "stored") { const { data: d } = await sb.from("zone_gita_days").select("gita").eq("person", person).eq("date", date).maybeSingle(); return new Response(d?.gita ? JSON.stringify(d.gita) : "none", { headers: { "Content-Type": "text/plain; charset=utf-8" } }); }
    if (part === "attach") return json(await attach(person, date));
    return json({ error: "unknown part" }, 400);
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
