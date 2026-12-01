// zone-readings v3 (Nov 13, 2026; v3: audio is kept by what is read aloud, not by date, so a reading that waits several days is voiced once; reading and audio take a date; ?part=warm; v2: the engine key may also call state, reading and audio for a named person): everything new about the daily readings (Bhagavad Gita, Recovery Dharma) that the
// older functions don't do. zone-gita, zone-gitawrite and zone-recovery are unchanged; this function works around them.
//
// For the engine (header x-zone-key = zone_config.zone_job_key), run by pg_cron a few minutes BEFORE the 4:00-4:15am writes:
//   POST ?part=plan { person, date?, dry? }
//     Both books wait for her. Gita already waits (zone-gita reads "Gita Read"); here a reading she has not marked read is
//     REUSED from the day it was first written instead of being rewritten every morning (zone-gita ?part=publish with the
//     stored fields, so zone-gitawrite finds today already written and skips).
//     Recovery: the day number is one past the highest "Recovery Read" (counted from her restart point in
//     zone_config.recovery_restart, e.g. {"claire":{"n":3,"from":"2026-11-14"}}), never less than the restart number. The
//     day is pinned by a zone_recovery_written row for today (zone-recovery keeps a row's n), then either the earlier
//     writing of that day is reused or zone-recovery ?part=write { force } writes it. dry: say what would happen, change nothing.
//   Only writings made on or after CUT are reused, so readings written with the older, longer prompts are written fresh once.
//
// For the app (a Supabase Auth session of a person in zone_people, like zone-api):
//   POST ?part=state                -> where she is in each book, what she has read (with titles, words, dates, answers),
//                                      the Gita plan (chapter and verses of each of the 158 readings), which audio exists
//   POST ?part=reading { k, n }     -> one past reading in full (k: "gita" | "recovery"), as it was when she read it
//   POST ?part=audio   { k, n }     -> a signed link to that reading read aloud in her Zone Radio voice; made on first ask
//                                      and kept in the private bucket zone-readings (one file per distinct text)
//   POST ?part=warm { person }      -> (engine) makes today's audio for both books ahead of time, so Listen starts at once
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const BASE = `${SUPABASE_URL}/functions/v1`;
const TZ = "America/Chicago";
const CUT = "2026-11-14";
const OF = 158;
const BUCKET = "zone-readings";
const LOGS: Record<string, string> = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699" };
const READINGS: Record<string, string> = { claire: "408ef44532cf8125898bf5cbdb916013", victoria: "408ef44532cf81798862cf7ce428fabb" };
const BOOK_TITLE: Record<string, string> = { dharma: "Recovery Dharma", bigbook: "Alcoholics Anonymous" };
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-zone-key", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const anon = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const NKEY = () => (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
const todayCT = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const isDate = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("");
const un = (s: unknown) => String(s ?? "").replace(/¶/g, "\n").split(String.fromCharCode(8232)).join("\n");
class Refuse extends Error { constructor(public status: number, msg: string) { super(msg); } }

async function cfg(key: string): Promise<string> { const { data } = await admin.from("zone_config").select("value").eq("key", key).maybeSingle(); return String(data?.value || "").trim(); }
async function notion(path: string, init: RequestInit = {}, attempt = 1): Promise<any> {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 20000);
  let r: Response;
  try { r = await fetch(`https://api.notion.com/v1${path}`, { ...init, signal: ctl.signal, headers: { Authorization: `Bearer ${NKEY()}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" } }); }
  catch (e) { clearTimeout(timer); if (attempt < 3) return notion(path, init, attempt + 1); throw new Error(`notion ${path}: ${String((e as Error).message || e)}`); }
  clearTimeout(timer);
  if ((r.status === 429 || r.status >= 500) && attempt < 4) { await new Promise((res) => setTimeout(res, 700 * attempt)); return notion(path, init, attempt + 1); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`notion ${r.status}: ${d?.message || ""}`);
  return d;
}

// ---- what she has marked read, from her Daily Log (the app writes "Gita Read" / "Recovery Read" on the day's row)
type Mark = { date: string; gita: number; gitaCheck: string; rec: number; recBook: string; recCheck: string };
async function readMarks(person: string): Promise<Mark[]> {
  const db = LOGS[person]; if (!db) throw new Error(`unknown person ${person}`);
  const out: Mark[] = []; let cursor: string | undefined;
  for (let page = 0; page < 8; page++) {
    const d = await notion(`/databases/${db}/query`, { method: "POST", body: JSON.stringify({ filter: { or: [{ property: "Gita Read", rich_text: { is_not_empty: true } }, { property: "Recovery Read", rich_text: { is_not_empty: true } }] }, sorts: [{ property: "Date", direction: "descending" }], page_size: 50, start_cursor: cursor }) });
    for (const r of d.results || []) {
      const p = r.properties || {}; const date = p.Date?.date?.start ? String(p.Date.date.start).slice(0, 10) : ""; if (!date) continue;
      let recBook = "bigbook"; try { recBook = JSON.parse(txt(p.Recovery) || "{}").book || "bigbook"; } catch { /* keep */ }
      let recCheck = ""; try { recCheck = String(JSON.parse(txt(p["Practice Log"]) || "{}").recovery_check || ""); } catch { /* none */ }
      out.push({ date, gita: parseInt(txt(p["Gita Read"]), 10) || 0, gitaCheck: txt(p["Gita Check"]).trim(), rec: parseInt(txt(p["Recovery Read"]), 10) || 0, recBook, recCheck });
    }
    if (!d.has_more) break; cursor = d.next_cursor;
  }
  return out;
}
// her Readings row in Settings: "gita|on", "recovery|on|dharma" ... (the same row zone-gitawrite and zone-recovery read)
async function readingsRow(person: string): Promise<Record<string, string[]>> {
  const id = READINGS[person]; const out: Record<string, string[]> = {}; if (!id || !NKEY()) return out;
  try { const j = await notion(`/pages/${id}`); for (const l of txt(j.properties?.Value).split(/\n+/)) { const p = l.trim().split("|").map((x: string) => x.trim()); if (p[0]) out[p[0]] = p; } } catch { /* treated as all on */ }
  return out;
}
const isOn = (row: Record<string, string[]>, k: string) => !row[k] || (row[k][1] || "on") !== "off";
async function recoveryBook(row: Record<string, string[]>): Promise<string> { return (row.recovery && row.recovery[2]) || (await cfg("recovery_book")) || "bigbook"; }
async function restartFor(person: string): Promise<{ n: number; from: string } | null> {
  try { const o = JSON.parse((await cfg("recovery_restart")) || "{}")[person]; if (o && Number(o.n) >= 1 && isDate(o.from)) return { n: Number(o.n), from: o.from }; } catch { /* none */ }
  return null;
}
// the next recovery day: one past the highest day she marked read (since her restart point), never below the restart day
function nextRecovery(marks: Mark[], book: string, total: number, restart: { n: number; from: string } | null): number {
  let readN = 0; for (const m of marks) { if (!m.rec || m.recBook !== book) continue; if (restart && m.date < restart.from) continue; if (m.rec > readN) readN = m.rec; }
  return Math.max(1, Math.min(total, Math.max(restart ? restart.n : 1, readN + 1)));
}

// ---- part=plan (engine)
async function fn(path: string, key: string, body: unknown) {
  const r = await fetch(`${BASE}/${path}`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": key }, body: JSON.stringify(body) });
  const t = await r.text(); let d: any = t; try { d = JSON.parse(t); } catch { /* text */ } return { ok: r.ok, status: r.status, data: d };
}
async function plan(person: string, date: string, dry: boolean, key: string) {
  const log: string[] = []; const row = await readingsRow(person);
  // Gita: reuse the stored writing of a reading she has not finished
  if (!isOn(row, "gita")) log.push("gita: plan is off");
  else {
    const { data: have } = await admin.from("zone_gita_days").select("date").eq("person", person).eq("date", date).maybeSingle();
    if (have) log.push("gita: today already written");
    else {
      const t = await fn("zone-gita?part=today", key, { person, date });
      if (!t.ok) throw new Error(`gita today ${t.status}`);
      if (t.data?.review) log.push("gita: Sunday review, left to zone-gitawrite");
      else if (t.data?.preview) log.push("gita: before the start date");
      else {
        const { data: prevs } = await admin.from("zone_gita_days").select("date,gita").eq("person", person).gte("date", CUT).lt("date", date).order("date", { ascending: false }).limit(40);
        const prev = (prevs || []).find((r: any) => r.gita && !r.gita.review && Number(r.gita.n) === Number(t.data.n));
        if (!prev) log.push(`gita: day ${t.data.n} has no reusable writing, left to zone-gitawrite`);
        else if (dry) log.push(`gita: would reuse day ${t.data.n} as written on ${prev.date}`);
        else {
          const g = prev.gita; const writer = JSON.stringify({ title: un(g.title), word: un(g.word), echo: un(g.echo), reflection: un(g.reflection), try: un(g.try), sit: un(g.sit), journal: un(g.journal), check: un(g.check) });
          const pub = await fn("zone-gita?part=publish", key, { person, date, writer });
          if (!pub.ok) throw new Error(`gita publish ${pub.status}: ${JSON.stringify(pub.data).slice(0, 160)}`);
          log.push(`gita: day ${t.data.n} reused from ${prev.date}${pub.data?.wrote ? "" : " (stored; row not there yet)"}`);
        }
      }
    }
  }
  // Recovery: pin the day number, then reuse or write
  if (!isOn(row, "recovery")) log.push("recovery: plan is off");
  else {
    const book = await recoveryBook(row);
    const { count } = await admin.from("zone_recovery_days").select("n", { count: "exact", head: true }).eq("book", book); const total = count || 0;
    if (!total) throw new Error(`no plan for ${book}`);
    const { data: have } = await admin.from("zone_recovery_written").select("n,book,written").eq("person", person).eq("date", date).maybeSingle();
    let n = 0, written: any = null;
    if (have && have.book === book) { n = have.n; written = have.written; log.push(`recovery: today already pinned to day ${n}`); }
    else { n = nextRecovery(await readMarks(person), book, total, await restartFor(person)); log.push(`recovery: ${book} day ${n} of ${total}`); }
    if (written) log.push("recovery: today already written");
    else {
      const { data: prev } = await admin.from("zone_recovery_written").select("date,written").eq("person", person).eq("book", book).eq("n", n).gte("date", CUT).lt("date", date).not("written", "is", null).order("date", { ascending: false }).limit(1).maybeSingle();
      if (dry) log.push(prev ? `recovery: would reuse day ${n} as written on ${prev.date}` : `recovery: would write day ${n} fresh`);
      else {
        const { error } = await admin.from("zone_recovery_written").upsert({ person, date, book, n, written: prev ? prev.written : null });
        if (error) throw new Error(`recovery pin: ${error.message}`);
        const w = await fn("zone-recovery?part=write", key, prev ? { person, date } : { person, date, force: true });
        if (!w.ok || w.data?.ok === false) throw new Error(`recovery write ${w.status}: ${JSON.stringify(w.data).slice(0, 200)}`);
        if (!prev && Number(w.data?.n) !== n) throw new Error(`recovery wrote day ${w.data?.n}, expected ${n}`);
        log.push(prev ? `recovery: day ${n} reused from ${prev.date} · ${(w.data?.log || []).join(", ")}` : `recovery: day ${n} written · ${(w.data?.log || []).join(", ")}`);
      }
    }
  }
  return { ok: true, person, date, dry, log };
}

// ---- part=state (app)
async function state(person: string) {
  const today = todayCT(); const row = await readingsRow(person); const marks = await readMarks(person);
  // Gita
  const { data: gd } = await admin.from("zone_gita_days").select("date, n:gita->n, title:gita->>title, word:gita->>word, ref:gita->>ref, ch:gita->ch, review:gita->review").eq("person", person).order("date", { ascending: true }).limit(1000);
  const served = (gd || []).filter((r: any) => !r.review && r.n);
  const gRead: Record<number, any> = {};
  for (const m of [...marks].reverse()) { if (!m.gita) continue; const on = served.find((r: any) => r.date === m.date && Number(r.n) === m.gita) || [...served].reverse().find((r: any) => Number(r.n) === m.gita); gRead[m.gita] = { n: m.gita, date: m.date, check: m.gitaCheck || "", title: un(on?.title || ""), word: un(on?.word || ""), ref: on?.ref || "", ch: on?.ch || null }; }
  const gLast = served.length ? served[served.length - 1] : null; const gTodayRow = served.find((r: any) => r.date === today) || gLast;
  const gNow = gTodayRow ? Number(gTodayRow.n) : Math.min(OF, Math.max(0, ...Object.keys(gRead).map(Number)) + 1);
  const gSince = served.filter((r: any) => Number(r.n) === gNow).map((r: any) => r.date).sort()[0] || today;
  const { data: gp } = await admin.from("zone_gita_plan").select("n,ch,vstart,vend").order("n", { ascending: true });
  // Recovery
  const book = await recoveryBook(row); const restart = await restartFor(person);
  const { count } = await admin.from("zone_recovery_days").select("n", { count: "exact", head: true }).eq("book", book); const total = count || 0;
  const { data: rw } = await admin.from("zone_recovery_written").select("date, n, book, title:written->>title, word:written->>word, chapter:written->>chapter_title").eq("person", person).eq("book", book).order("date", { ascending: true }).limit(1000);
  const rServed = (rw || []).filter((r: any) => r.n);
  const rRead: Record<number, any> = {};
  for (const m of [...marks].reverse()) { if (!m.rec || m.recBook !== book) continue; const on = rServed.find((r: any) => r.date === m.date && r.n === m.rec) || [...rServed].reverse().find((r: any) => r.n === m.rec && r.title); rRead[m.rec] = { n: m.rec, date: m.date, check: m.recCheck || "", title: on?.title || "", word: on?.word || "", chapter: on?.chapter || "" }; }
  const rTodayRow = rServed.find((r: any) => r.date === today);
  const rNow = rTodayRow ? rTodayRow.n : nextRecovery(marks, book, total, restart);
  const rSince = rServed.filter((r: any) => r.n === rNow && (!restart || r.date >= restart.from)).map((r: any) => r.date).sort()[0] || today;
  // days below where she is now that she never marked read (they stay readable)
  const missed: any[] = []; for (let n = 1; n < rNow; n++) { if (rRead[n]) continue; const on = [...rServed].reverse().find((r: any) => r.n === n && r.title); missed.push({ n, title: on?.title || "", chapter: on?.chapter || "" }); }
  // audio already made
  let audio: string[] = []; try { const { data: files } = await admin.storage.from(BUCKET).list(person, { limit: 1000 }); audio = (files || []).map((f: any) => String(f.name).replace(/\.mp3$/, "")); } catch { audio = []; }
  return { ok: true, person, today, at: new Date().toISOString(),
    gita: { on: isOn(row, "gita"), n: gNow, of: OF, since: gSince, read: Object.values(gRead).sort((a: any, b: any) => a.n - b.n), plan: (gp || []).map((p: any) => [p.ch, p.vstart, p.vend]) },
    recovery: { on: isOn(row, "recovery"), book, book_title: BOOK_TITLE[book] || book, n: rNow, total, since: rSince, restart, read: Object.values(rRead).sort((a: any, b: any) => a.n - b.n), missed },
    shelf: (row.shelf && row.shelf[2] ? row.shelf[2].split(",").map((x) => x.trim()).filter(Boolean) : []), audio };
}

// ---- part=reading (app): one past reading in full
async function reading(person: string, k: string, n: number, date = ""): Promise<{ k: string; n: number; src: string; data: any }> {
  if (k === "gita") {
    const { data } = await admin.from("zone_gita_days").select("date,gita").eq("person", person).filter("gita->>n", "eq", String(n)).order("date", { ascending: false }).limit(60);
    const rows = (data || []).filter((r: any) => r.gita && !r.gita.review); if (!rows.length) throw new Refuse(404, "That reading hasn't come up yet");
    const marks = await readMarks(person); const m = marks.find((x) => x.gita === n);
    const pick = rows.find((r: any) => r.date === date) || (m && rows.find((r: any) => r.date === m.date)) || rows[0];
    return { k, n, src: pick.date, data: pick.gita };
  }
  if (k === "recovery") {
    const row = await readingsRow(person); const book = await recoveryBook(row);
    const { data } = await admin.from("zone_recovery_written").select("date,written").eq("person", person).eq("book", book).eq("n", n).not("written", "is", null).order("date", { ascending: false }).limit(40);
    const marks = await readMarks(person); const m = marks.find((x) => x.rec === n && x.recBook === book);
    const pick = (data || []).find((r: any) => r.date === date) || (m && (data || []).find((r: any) => r.date === m.date)) || (data || [])[0];
    if (pick) return { k, n, src: pick.date, data: pick.written };
    // never written for her: the book's own text for that day, without a reflection
    const { data: d } = await admin.from("zone_recovery_days").select("*").eq("book", book).eq("n", n).maybeSingle(); if (!d) throw new Refuse(404, "No such day in this book");
    const { data: ps } = await admin.from("zone_recovery_src").select("para").eq("book", book).gte("ord", d.start_ord).lte("ord", d.end_ord).order("ord");
    const { count } = await admin.from("zone_recovery_days").select("n", { count: "exact", head: true }).eq("book", book);
    return { k, n, src: "book", data: { book, book_title: BOOK_TITLE[book] || book, n, total: count || 0, chapter: d.chapter, chapter_title: d.chapter_title, ref: d.chapter_title, title: d.chapter_title, paras: (ps || []).map((x: any) => x.para), raw: true } };
  }
  throw new Refuse(400, "k must be gita or recovery");
}

// ---- part=audio (app): the reading read aloud, Gemini TTS through Google Cloud Text-to-Speech (as zone-radio does)
const GEMINI_MODEL = Deno.env.get("ZONE_TTS_MODEL") ?? "gemini-3.1-flash-tts-preview";
const STYLE = "Public-radio calm: even, understated warmth, normal talking speed, never slow. Casual natural pronunciation. Full volume, never whisper or breathy.";
const STYLE_READING = "Same full volume, a touch more even for a reading; never hushed, whispered or breathy.";
const STYLE_PLAIN = "Warm, natural, conversational. Full, clear volume.";
const RELAXED = { safetySettings: { settings: ["HARM_CATEGORY_DANGEROUS_CONTENT", "HARM_CATEGORY_HARASSMENT", "HARM_CATEGORY_HATE_SPEECH", "HARM_CATEGORY_SEXUALLY_EXPLICIT"].map((category) => ({ category, threshold: "BLOCK_NONE" })) } };
const b64url = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
function readSA(): any {
  let raw = (Deno.env.get("GOOGLE_SA_JSON") || "").trim(); if (!raw) throw new Error("GOOGLE_SA_JSON is not set");
  let v: any; for (let i = 0; i < 3; i++) { try { v = JSON.parse(raw); } catch { if (/^['"]/.test(raw)) { raw = raw.slice(1, -1); continue; } throw new Error("GOOGLE_SA_JSON is not valid JSON"); } if (typeof v === "string") { raw = v; continue; } break; }
  if (v?.type !== "service_account" || !v.private_key) throw new Error("GOOGLE_SA_JSON is not a service-account key file");
  return v;
}
let TOKEN: { at: string; exp: number } | null = null;
async function googleToken(sa: any): Promise<string> {
  if (TOKEN && TOKEN.exp > Date.now() + 60000) return TOKEN.at;
  const now = Math.floor(Date.now() / 1000), aud = sa.token_uri || "https://oauth2.googleapis.com/token";
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const data = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud, iat: now, exp: now + 3600 })}`;
  const pem = String(sa.private_key).replace(/\\n/g, "\n").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(data)));
  const r = await fetch(aud, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${data}.${b64url(sig)}` });
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) throw new Error(`Google sign-in failed: ${t.error_description || t.error || r.status}`);
  TOKEN = { at: t.access_token, exp: Date.now() + (t.expires_in || 3600) * 1000 };
  return TOKEN.at;
}
async function tts(sa: any, text: string, prompt: string, voice: string, attempt = 1): Promise<Uint8Array> {
  const at = await googleToken(sa);
  const r = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${at}`, "x-goog-user-project": sa.project_id },
    body: JSON.stringify({ input: { prompt, text }, voice: { languageCode: "en-US", name: voice, modelName: GEMINI_MODEL }, audioConfig: { audioEncoding: "MP3", sampleRateHertz: 24000 }, advancedVoiceOptions: RELAXED }) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || !out.audioContent) {
    if (attempt < 3 && (r.status === 429 || r.status >= 500)) { await new Promise((res) => setTimeout(res, 2500 * attempt)); return tts(sa, text, prompt, voice, attempt + 1); }
    throw new Error(`Google TTS ${r.status}: ${out?.error?.message || "no audio"}`);
  }
  return Uint8Array.from(atob(out.audioContent), (c) => c.charCodeAt(0));
}
const blocked = (e: unknown) => /usage guidelines|violat|safety|blocked|responsible ai/i.test(String((e as Error)?.message || e));
// a passage the content filter refuses is retried plainer, then halved down to the one sentence that trips it (skipped)
async function ttsSafe(sa: any, text: string, prompt: string, voice: string, dropped: string[], depth = 0): Promise<Uint8Array> {
  let last: unknown;
  for (const p of depth === 0 ? [prompt, prompt, STYLE_PLAIN] : [prompt, STYLE_PLAIN]) { try { return await tts(sa, text, p, voice); } catch (e) { last = e; if (!blocked(e)) throw e; } }
  const sentences = text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  if (sentences.length > 1 && depth < 5) { const mid = Math.ceil(sentences.length / 2); const a = await ttsSafe(sa, sentences.slice(0, mid).join(" "), prompt, voice, dropped, depth + 1); const b = await ttsSafe(sa, sentences.slice(mid).join(" "), prompt, voice, dropped, depth + 1); return concat([strip(a), strip(b)]); }
  dropped.push(text.slice(0, 120)); console.error(`zone-readings skipped a filtered line: ${String((last as Error)?.message || last).slice(0, 120)}`); return new Uint8Array(0);
}
// MP3 stitching (as zone-radio): drop ID3 tags and the Xing/Info header frame so joined pieces play as one stream
const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SR: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
function frameLen(b: Uint8Array, i: number): number {
  const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3; if (layer !== 1 || ver === 1) return 0;
  const bri = (b[i + 2] >> 4) & 15, sri = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1; const br = (ver === 3 ? BR1 : BR2)[bri], sr = SR[ver]?.[sri]; if (!br || !sr) return 0;
  return Math.floor(((ver === 3 ? 144 : 72) * br * 1000) / sr) + pad;
}
function hasTag(b: Uint8Array, start: number, end: number, tag: string) { outer: for (let i = start; i < end - tag.length; i++) { for (let k = 0; k < tag.length; k++) if (b[i + k] !== tag.charCodeAt(k)) continue outer; return true; } return false; }
function strip(b: Uint8Array): Uint8Array {
  if (b.length < 8) return b; let i = 0;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) i = 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f));
  while (i < b.length - 4 && !(b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0)) i++;
  const len = frameLen(b, i);
  if (len > 0 && (hasTag(b, i, i + Math.min(len, 200), "Xing") || hasTag(b, i, i + Math.min(len, 200), "Info") || hasTag(b, i, i + Math.min(len, 200), "VBRI"))) i += len;
  let end = b.length; if (end > 128 && b[end - 128] === 0x54 && b[end - 127] === 0x41 && b[end - 126] === 0x47) end -= 128;
  return b.subarray(i, end);
}
function concat(parts: Uint8Array[]): Uint8Array { const o = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; }
function mp3Seconds(b: Uint8Array): number {
  let i = 0, secs = 0;
  while (i < b.length - 4) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) { i++; continue; }
    const ver = (b[i + 1] >> 3) & 3, sri = (b[i + 2] >> 2) & 3; const sr = SR[ver]?.[sri]; const len = frameLen(b, i);
    if (len < 4 || !sr) { i++; continue; }
    secs += (ver === 3 ? 1152 : 576) / sr; i += len;
  }
  return secs;
}
const bytesLen = (s: string) => new TextEncoder().encode(s).length;
function chunks(text: string, max = 1800): string[] {
  const out: string[] = []; let cur = "";
  for (const para of text.split(/\n\s*\n/)) {
    const pieces = bytesLen(para) > max ? para.split(/(?<=[.!?])\s+/) : [para];
    for (const p of pieces) { const next = cur ? cur + (pieces.length > 1 ? " " : "\n\n") + p : p; if (bytesLen(next) > max && cur) { out.push(cur); cur = p; } else cur = next; }
  }
  if (cur.trim()) out.push(cur); return out;
}
async function pool<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const k = next++; out[k] = await f(items[k]); } }));
  return out;
}
// what is read aloud: the passage, then the word, the reflection and the try
function spoken(k: string, d: any): string {
  const parts: string[] = [];
  if (k === "gita") {
    parts.push(`${un(d.title)}.`, `The Bhagavad Gita. ${String(d.ref || "")}.`);
    for (const v of d.verses || []) { const s = un(v.s).trim(); parts.push(`${s ? s + " " : ""}${un(v.t)}`); }
  } else {
    parts.push(`${un(d.title)}.`, `${d.book_title || "Today’s reading"}, day ${d.n}.`);
    for (const p of d.paras || []) parts.push(un(p));
  }
  if (d.word) parts.push(`Today’s word: ${un(d.word)}.`);
  if (d.reflection) parts.push(un(d.reflection));
  if (d.try) parts.push(`Today, try this. ${un(d.try)}`);
  return parts.map((p) => p.trim()).filter(Boolean).join("\n\n");
}
async function sha(text: string): Promise<string> { const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))); return Array.from(d.slice(0, 8)).map((b) => b.toString(16).padStart(2, "0")).join(""); }
async function audio(person: string, k: string, n: number, date = "") {
  const r = await reading(person, k, n, date);
  const text = spoken(k, r.data); if (text.length < 40) throw new Refuse(404, "Nothing to read aloud for that day");
  const path = `${person}/${k}-${n}-${await sha(text)}.mp3`;
  const sign = async () => { const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(path, 6 * 3600); if (error || !data?.signedUrl) return ""; return data.signedUrl; };
  let url = await sign();
  if (url) return { ok: true, k, n, url, made: false };
  const sa = readSA(); const voice = (await cfg(`tts_voice_${person}`)) || "Aoede"; const prompt = `${(await cfg(`radio_style_${person}`)) || STYLE} ${STYLE_READING}`;
  const dropped: string[] = [];
  const voiced = await Promise.race([pool(chunks(text), 6, (c) => ttsSafe(sa, c, prompt, voice, dropped)), new Promise<Uint8Array[]>((_, rej) => setTimeout(() => rej(new Error("the voice took too long; try again in a minute")), 110000))]);
  const mp3 = concat(voiced.map(strip)); if (mp3.length < 2000) throw new Error("the voice returned no audio");
  try { await admin.storage.createBucket(BUCKET, { public: false }); } catch { /* exists */ }
  const { error } = await admin.storage.from(BUCKET).upload(path, mp3, { contentType: "audio/mpeg", upsert: true, cacheControl: "86400" });
  if (error) throw new Error(`storage: ${error.message}`);
  url = await sign(); if (!url) throw new Error("could not sign the audio link");
  return { ok: true, k, n, url, made: true, seconds: Math.round(mp3Seconds(mp3)), skipped_lines: dropped.length };
}

// ---- access
async function signedInPerson(req: Request): Promise<string> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (!token) throw new Refuse(401, "Sign in to use the Zone app");
  const { data, error } = await anon.auth.getUser(token); const email = String(data?.user?.email || "").toLowerCase();
  if (error || !email) throw new Refuse(401, "Your session has expired. Sign in again.");
  const { data: who } = await admin.from("zone_people").select("person").eq("email", email).maybeSingle();
  if (!who?.person || !LOGS[who.person]) throw new Refuse(403, "This account isn't allowed into this Zone");
  return who.person;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const part = new URL(req.url).searchParams.get("part") || "";
  try {
    const body: any = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    // the engine (x-zone-key) names the person; the app's person comes from her session
    let person = ""; const jobKey = req.headers.get("x-zone-key");
    if (jobKey !== null || part === "plan") {
      const key = await cfg("zone_job_key"); if (!key || jobKey !== key) return json({ error: "not allowed" }, 401);
      person = String(body.person || "").toLowerCase(); if (!LOGS[person]) return json({ error: "unknown person" }, 400);
    } else person = await signedInPerson(req);
    if (part === "plan") {
      const date = isDate(body.date) ? body.date : todayCT();
      try { return json(await plan(person, date, !!body.dry, jobKey || "")); }
      catch (e) { const msg = String((e as Error).message || e); if (!body.dry) { try { await admin.rpc("zone_push", { p_title: "The Zone: reading plan failed", p_message: `${person} ${date}: ${msg}. The 4am writers still run, so a reading will be there, but it may be the wrong day.`, p_priority: 3, p_tags: "warning" }); } catch { /* */ } } return json({ ok: false, error: msg }, 500); }
    }
    if (part === "state") return json(await state(person));
    if (part === "warm") {
      if (jobKey === null) return json({ error: "not allowed" }, 401);
      const s = await state(person); const jobs: [string, number][] = []; if (s.gita.on && s.gita.n) jobs.push(["gita", s.gita.n]); if (s.recovery.on && s.recovery.n) jobs.push(["recovery", s.recovery.n]);
      const done = await Promise.allSettled(jobs.map(([k, n]) => audio(person, k, n, s.today)));
      return json({ ok: true, person, date: s.today, log: done.map((d, i) => `${jobs[i][0]} day ${jobs[i][1]}: ${d.status === "fulfilled" ? (d.value.made ? `made, ${d.value.seconds}s` : "already there") : String((d.reason as Error)?.message || d.reason).slice(0, 120)}`) });
    }
    const k = String(body.k || ""), n = parseInt(body.n, 10); if (!(n >= 1)) return json({ error: { message: "n must be a day number" } }, 400);
    const date = isDate(body.date) ? body.date : "";
    if (part === "reading") return json({ ok: true, ...(await reading(person, k, n, date)) });
    if (part === "audio") return json(await audio(person, k, n, date));
    return json({ error: { message: "unknown part" } }, 400);
  } catch (e) {
    const status = e instanceof Refuse ? e.status : 500; const msg = String((e as Error).message || e);
    if (status >= 500) console.error(`zone-readings ${part}: ${msg}`);
    return json({ error: { message: msg } }, status);
  }
});
