import { createClient } from "npm:@supabase/supabase-js@2";
import { segments, mp3Seconds, chapterTag } from "./chapters.ts";

// Zone Radio v8 (Oct 10): the morning script becomes one MP3 with chapters, published to a private (unlisted) podcast feed.
// v9: content-filter retries per chunk (as-is, plainer delivery, softened words) before any fallback.
// v10 (Oct 11): the feed uses cover-v2.png (Riso Zine art) once that file is in storage, otherwise the original cover.
// v11 (Oct 12): a chunk that stays filtered after its retries is split in half and voiced in pieces, down to the single
// sentence that trips the filter, which is skipped (and logged) so one line can't send the whole episode to the fallback voice.
// v12 (Oct 12): every morning's script is saved (private table zone_radio_scripts) before voicing, and { date, rebuild: true }
// re-voices a saved day from its stored script without re-running the brief.
// v13 (Oct 12): every Gemini request sets Google's adjustable safety thresholds to BLOCK_NONE (dangerous content, harassment,
// hate speech, sexual content). Google's baseline usage-guidelines check still applies and can't be turned off.
// v14 (Oct 15): full speaking volume (no whispering), "calmer" rather than "softer" Mindful Moment, shorter passages.
// v15 (Oct 15): the voice sometimes read its delivery note out loud (a long note on a passage confuses the model; the
// Mindful Moment's stacked note ran 100+ words). Delivery notes are now short (about 20 words; the Mindful Moment has its
// own instead of two stacked), and every voiced passage is timed against its word count: if the audio runs far longer
// than the words could take, it's redone with a minimal note and the shorter take is kept.
// v16 (Oct 16): reliability on bad mornings (budget, late short cuts, no new requests after the budget). ZONE_TTS_PARALLEL can change parallelism.
// v17 (Oct 16): two people. Every request may carry person ("claire" when absent). Each person has her own feed folder, feed title,
// host note, and saved scripts (zone_radio_scripts is keyed by person + date); the sound kit is shared. { person, check: true } re-voices a missing episode.
// v25 (Oct 26): Claire's delivery from voice samples (Blend 1); readings get a short same-volume note; voice and note overridable per person in
// zone_config (tts_voice_<person>, radio_style_<person>); every episode carries an Info (Xing) frame with its true length.
// v26 (Oct 31): Zone Radio · Us, the bedtime episode for two (person "us", its own private feed). Two co-hosts: lines starting "A: " and "B: "
// are voiced turn by turn, A with tts_voice_us_a / radio_style_us_a (Aoede), B with tts_voice_us_b / radio_style_us_b (Sulafat); the
// [[Wind down]] segment uses radio_style_us_wind. Scripts without A:/B: lines are voiced exactly as before. The OpenAI fallback drops the prefixes.
// v27 (Oct 31): the wind-down's breathing counts are slow on purpose, so passages voiced with the wind-down note skip the "ran long" redo
// (it was keeping the faster take, which rushed the breathing).
// v28 (Nov 21): an ElevenLabs host. When zone_config tts_engine_<person> is "eleven" and tts_eleven_voice_<person> holds a voice id (Claire:
// Papi, her own voice), every passage of that person's single-host show is voiced by ElevenLabs (Eleven v4, 44.1 kHz) with the 44.1 kHz copy
// of the sound kit (kit44/) and Aoede at 44.1 kHz for any passage ElevenLabs refuses (credits used up, rate limit, outage), so a morning is
// never silent and never mixes sample rates. Delete or blank the tts_engine row to go back to Aoede; no deploy needed. Victoria's and the Us
// show are unchanged. The ElevenLabs key is any secret whose name contains "eleven".
// New in v8: Aoede (Gemini 3.1 Flash TTS via Google Cloud Text-to-Speech, signed in as the zone-tts service account),
// the original sound kit (intro, a sting between segments, outro), fact-check fixes applied before voicing, and a
// time-guarded fallback to the previous OpenAI voice so a morning is never silent.
// POST { date, title, summary, script, fixes?: [{find, replace}], dry?: true, person? }   dry = build a sample, leave the feed alone
// POST { date, rebuild: true, person? }                                                   re-voice a saved script and republish that day
// POST { check: true, person?, date? }                                                    make sure today's episode exists (see v17)
const FEED = "REDACTED_FEED_FOLDER"; // Claire's secret folder name; the feed URL is only as private as this
const BUCKET = "zone-radio";
const KEEP = 14;
const TZ = "America/Chicago";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const pubIn = (feed: string, p: string) => `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${feed}/${p}`;
const pub = (p: string) => pubIn(FEED, p);
const GEMINI_MODEL = Deno.env.get("ZONE_TTS_MODEL") ?? "gemini-3.1-flash-tts-preview";
const GEMINI_VOICE = Deno.env.get("ZONE_TTS_VOICE") ?? "Aoede";
// delivery notes stay short: a long note on a passage can make the model read the note aloud
// v25: Claire's note is the "Blend 1" sample she chose (Oct 26); zone_config radio_style_claire overrides it without a deploy
const STYLE = "Public-radio calm with a light touch of dry humor: even, understated warmth, normal talking speed, never slow. Casual natural pronunciation, no punched consonants, no emphasis on every word. Full volume, never whisper or breathy.";
const STYLE_MINDFUL = "Same host, calmer and a little slower, warm and grounded, no jokes. Full, clear volume; never whisper, hushed or breathy.";
const STYLE_READING = "Same host, same full volume, a touch more even for a reading; never hushed, whispered or breathy."; // v25, appended to the host note on reading segments
const STYLE_PLAIN = "Warm, natural, conversational. Full, clear volume.";
const STYLE_MINIMAL = "Read naturally at full volume.";
const GEMINI_BUDGET_MS = 100000; // past this, give up on Gemini and fall back so the job finishes inside the time limit
const LATE_MS = 70000; // after this much voicing time, filtered passages get the short retry ladder and long reads aren't redone
const PARALLEL = Math.max(1, Math.min(12, Number(Deno.env.get("ZONE_TTS_PARALLEL") ?? 6) || 6)); // passages voiced at once
const CHUNK_BYTES = 1800; // shorter passages per request keep the delivery steady from start to finish
// Google's adjustable safety thresholds for Gemini TTS, turned all the way down (the baseline usage check still applies)
const RELAXED = { safetySettings: { settings: ["HARM_CATEGORY_DANGEROUS_CONTENT", "HARM_CATEGORY_HARASSMENT", "HARM_CATEGORY_HATE_SPEECH", "HARM_CATEGORY_SEXUALLY_EXPLICIT"].map((category) => ({ category, threshold: "BLOCK_NONE" })) } };
// previous engine, kept as the fallback
const VOICE = Deno.env.get("ZONE_VOICE") ?? "marin";
const INSTRUCTIONS = Deno.env.get("ZONE_VOICE_STYLE") ??
  "Warm, upbeat morning-radio host talking to one friend on her 5am drive to the gym. Easy confidence, a little playful, clear diction, natural unhurried pacing, a smile in the voice. Energizing but never overcaffeinated.";

// v17: one entry per person. Claire's values are exactly what v16 used. v26: "us" is the shared bedtime show.
type Person = { key: string; feed: string; title: string; desc: string; style: string; fallbackStyle: string; guid: string; log?: string };
const PEOPLE: Record<string, Person> = {
  claire: { key: "claire", feed: FEED, title: "Zone Radio", desc: "Claire's private morning edition of The Zone.", style: STYLE, fallbackStyle: INSTRUCTIONS, guid: "zone-radio" },
  victoria: {
    key: "victoria", feed: "038a219ff048f64b370100742d310374a8f3ddde", // her secret folder name; never copy it into Notion or the Build Log
    title: "Zone Radio · Victoria", desc: "Victoria's private morning edition of The Zone.",
    style: "Victoria's quick, dry, funny friend hosting her morning show: straight to the point, warm, a little funny. Brisk pace. Full, clear volume; never whisper.",
    fallbackStyle: "Warm, quick morning-radio host talking to one friend. Straight to the point, a little funny, clear diction, natural pacing.",
    guid: "zone-radio-victoria", log: "527e1637bdc64a7f9c905713893ea699", // V · Daily Log
  },
  us: {
    key: "us", feed: "REDACTED_US_FEED_FOLDER", // the Us feed's secret folder name; never copy it into Notion or the Build Log
    title: "Zone Radio · Us", desc: "Claire and Victoria's bedtime edition of The Zone.",
    style: "Public-radio calm with a light touch of dry humor, co-hosting a bedtime show for two: even, understated warmth, normal talking speed. Full volume; never whisper, hushed or breathy.",
    fallbackStyle: "Warm, calm evening radio host talking to a couple at bedtime: unhurried, gentle, a little funny, clear diction.",
    guid: "zone-radio-us",
  },
};

type Chapter = { title: string; start: number };
type Ep = { date: string; title: string; summary: string; bytes: number; seconds: number; published: string; rev?: number; chapters?: Chapter[]; voice?: string };
type Stats = { safety: number; dropped: string[]; rereads: number; start: number; stopped: boolean; late: number; voice: string; rate: number; engine: "gemini" | "eleven"; elevenVoice: string; elevenName: string; eleven: number; elevenFallback: number; elevenErrors: string[] };
type Hosts = { A: { voice: string; style: string }; B: { voice: string; style: string }; wind: string } | null;
const isLate = (s: Stats) => Date.now() - s.start > LATE_MS;
const STOPPED = "Gemini voicing stopped (time budget used up)";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
// v25: per-person overrides kept in zone_config (a config row, not a deploy)
async function cfg(key: string): Promise<string> { const { data } = await sb.from("zone_config").select("value").eq("key", key).maybeSingle(); return String(data?.value || "").trim(); }

function chunkText(text: string, max = 2200): string[] {
  const out: string[] = [];
  let cur = "";
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ""; };
  for (const para of text.split(/\n\s*\n/)) {
    const pieces = para.length > max ? para.split(/(?<=[.!?])\s+/) : [para];
    for (const p of pieces) {
      if ((cur + "\n\n" + p).length > max) push();
      cur = cur ? cur + (pieces.length > 1 ? " " : "\n\n") + p : p;
    }
    if (cur.length > max * 0.8) push();
  }
  push();
  return out;
}
const bytesLen = (s: string) => new TextEncoder().encode(s).length;
const wordCount = (s: string) => (s.trim().match(/\S+/g) || []).length;
// v26: a segment's speaking turns. Lines that start "A: " or "B: " begin a turn; following lines without a prefix belong to it.
// A segment with no such lines is one turn with no speaker (the single-host shows are unchanged).
function turnsOf(text: string): { who: "" | "A" | "B"; text: string }[] {
  const lines = text.split("\n");
  if (!lines.some((l) => /^\s*[AB]:\s/.test(l))) return [{ who: "", text }];
  const out: { who: "" | "A" | "B"; text: string }[] = []; let cur: { who: "" | "A" | "B"; text: string } | null = null;
  for (const l of lines) {
    const m = l.match(/^\s*([AB]):\s*(.*)$/);
    if (m) { if (cur && cur.text.trim()) out.push(cur); cur = { who: m[1] as "A" | "B", text: m[2] }; }
    else if (cur) cur.text += l.trim() ? "\n" + l.trim() : "\n";
    else if (l.trim()) { cur = { who: "A", text: l.trim() }; }
  }
  if (cur && cur.text.trim()) out.push(cur);
  return out.map((t) => ({ who: t.who, text: t.text.trim() }));
}
const stripSpeakers = (text: string) => text.replace(/^\s*[AB]:\s*/gm, "");

// --- MP3 stitching: drop ID3 tags and the Xing/Info header frame so the joined file plays as one stream
const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] } as Record<number, number[]>;
function frameLen(b: Uint8Array, i: number): number {
  const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3;
  if (layer !== 1 || ver === 1) return 0; // Layer III only
  const bri = (b[i + 2] >> 4) & 15, sri = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1;
  const br = (ver === 3 ? BR1 : BR2)[bri], sr = SR[ver]?.[sri];
  if (!br || !sr) return 0;
  return Math.floor(((ver === 3 ? 144 : 72) * br * 1000) / sr) + pad;
}
function hasTag(b: Uint8Array, start: number, end: number, tag: string) {
  outer: for (let i = start; i < end - tag.length; i++) {
    for (let k = 0; k < tag.length; k++) if (b[i + k] !== tag.charCodeAt(k)) continue outer;
    return true;
  }
  return false;
}
function strip(b: Uint8Array): Uint8Array {
  if (b.length < 8) return b;
  let i = 0;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
    i = 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f));
  }
  while (i < b.length - 4 && !(b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0)) i++;
  const len = frameLen(b, i);
  if (len > 0 && (hasTag(b, i, i + Math.min(len, 200), "Xing") || hasTag(b, i, i + Math.min(len, 200), "Info") || hasTag(b, i, i + Math.min(len, 200), "VBRI"))) i += len;
  let end = b.length;
  if (end > 128 && b[end - 128] === 0x54 && b[end - 127] === 0x41 && b[end - 126] === 0x47) end -= 128; // ID3v1
  return b.subarray(i, end);
}
function concat(parts: Uint8Array[]): Uint8Array { const o = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; }
// v25: an Info (Xing) frame for the front of the stitched stream, so players read the true length instead of guessing it from
// the first frame's bitrate (the kit is 48 kbps, the voice 32 kbps). Shaped like the stream's first frame; counts include itself.
function countFrames(parts: Uint8Array[]): number { let n = 0; for (const b of parts) { let i = 0; while (i < b.length - 4) { if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) { i++; continue; } const len = frameLen(b, i); if (len < 4) { i++; continue; } n++; i += len; } } return n; }
function infoFrame(parts: Uint8Array[]): Uint8Array {
  const first = parts.find((p) => p.length > 4); if (!first) return new Uint8Array(0);
  let i = 0; while (i < first.length - 4 && !(first[i] === 0xff && (first[i + 1] & 0xe0) === 0xe0 && frameLen(first, i) >= 4)) i++;
  const len = frameLen(first, i); if (len < 4) return new Uint8Array(0);
  const ver = (first[i + 1] >> 3) & 3, mode = (first[i + 3] >> 6) & 3; const side = ver === 3 ? (mode === 3 ? 17 : 32) : (mode === 3 ? 9 : 17);
  const out = new Uint8Array(len); out.set(first.subarray(i, i + 4), 0); let p = 4 + side;
  const w32 = (v: number) => { out[p++] = (v >>> 24) & 255; out[p++] = (v >>> 16) & 255; out[p++] = (v >>> 8) & 255; out[p++] = v & 255; };
  for (const c of "Info") out[p++] = c.charCodeAt(0);
  const frames = countFrames(parts) + 1, bytes = parts.reduce((n, q) => n + q.length, 0) + len;
  w32(0x7); w32(frames); w32(bytes); for (let k = 0; k < 100; k++) out[p++] = Math.min(255, Math.floor(k * 2.55));
  return out;
}

// --- previous voice (OpenAI), kept as the fallback
async function ttsOpenAI(input: string, key: string, instructions = INSTRUCTIONS, attempt = 1): Promise<Uint8Array> {
  const r = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: VOICE, input, instructions, response_format: "mp3" }),
  });
  if (!r.ok) {
    if (attempt < 3 && (r.status === 429 || r.status >= 500)) { await new Promise((res) => setTimeout(res, 1500 * attempt)); return ttsOpenAI(input, key, instructions, attempt + 1); }
    throw new Error(`OpenAI ${r.status}: ${(await r.text()).slice(0, 300)}`);
  }
  return new Uint8Array(await r.arrayBuffer());
}

// --- Aoede: Gemini TTS through Google Cloud Text-to-Speech, signed in as the zone-tts service account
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
async function ttsGemini(sa: any, text: string, prompt: string, voice = GEMINI_VOICE, attempt = 1, rate = 24000): Promise<Uint8Array> {
  const at = await googleToken(sa);
  const r = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${at}`, "x-goog-user-project": sa.project_id },
    body: JSON.stringify({ input: { prompt, text }, voice: { languageCode: "en-US", name: voice, modelName: GEMINI_MODEL }, audioConfig: { audioEncoding: "MP3", sampleRateHertz: rate }, advancedVoiceOptions: RELAXED }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || !out.audioContent) {
    if (attempt < 3 && (r.status === 429 || r.status >= 500)) { await new Promise((res) => setTimeout(res, 3000 * attempt)); return ttsGemini(sa, text, prompt, voice, attempt + 1, rate); }
    throw new Error(`Google TTS ${r.status}: ${out?.error?.message || "no audio"}`);
  }
  return Uint8Array.from(atob(out.audioContent), (c) => c.charCodeAt(0));
}
// "did she read extra?" check: Aoede speaks roughly 2.5 to 3.5 words a second. Audio far longer than the words could take
// (more than one second per two words, plus a few seconds of slack) means something else was read, usually the delivery note.
const readTooLong = (audio: Uint8Array, text: string) => { const w = wordCount(text); return w >= 4 && mp3Seconds(audio) > w / 2 + 5; };
async function ttsChecked(sa: any, text: string, prompt: string, stats: Stats, voice = stats.voice): Promise<Uint8Array> {
  if (stats.stopped) throw new Error(STOPPED);
  const first = await ttsGemini(sa, text, prompt, voice, 1, stats.rate);
  if (!readTooLong(first, text) || /wind-down/i.test(prompt)) return first; // v27: the wind-down is slow on purpose
  if (isLate(stats)) { stats.late++; return first; } // no time left for a redo: keep the take
  stats.rereads++;
  console.error(`zone-radio re-voiced a passage that ran long (${Math.round(mp3Seconds(first))}s for ${wordCount(text)} words): ${text.slice(0, 120)}`);
  try { const again = await ttsGemini(sa, text, STYLE_MINIMAL, voice, 1, stats.rate); return mp3Seconds(again) < mp3Seconds(first) ? again : first; } catch { return first; }
}
// --- v28: ElevenLabs host. Output is MP3 at 44.1 kHz, so an episode voiced this way uses the 44.1 kHz kit and 44.1 kHz Aoede for fallbacks.
const ELEVEN_MODEL = Deno.env.get("ZONE_ELEVEN_MODEL") ?? "eleven_v4";
const ELEVEN_PARALLEL = 3; // the Creator plan allows a few requests at once; the rest of the pool waits here
const ELEVEN_CHUNK_BYTES = 2400; // longer passages than Gemini's: ElevenLabs keeps its delivery steady and reads better with more context
function elevenKey(): string { const names = Object.keys(Deno.env.toObject()).filter((n) => /eleven/i.test(n)); return (Deno.env.get("ELEVENLABS_API_KEY") || (names[0] ? Deno.env.get(names[0]) : "") || "").trim(); }
const noCues = (t: string) => t.replace(/\[(short|long) pause\]\s*/gi, "").replace(/\n{3,}/g, "\n\n").trim(); // stage cues are for Gemini; v4 would read them as tags
let elevenBusy = 0; const elevenQueue: (() => void)[] = [];
async function elevenSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (elevenBusy >= ELEVEN_PARALLEL) await new Promise<void>((res) => elevenQueue.push(res));
  elevenBusy++;
  try { return await fn(); } finally { elevenBusy--; const next = elevenQueue.shift(); if (next) next(); }
}
async function ttsEleven(key: string, voiceId: string, text: string, attempt = 1): Promise<Uint8Array> {
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_64`, {
    method: "POST", headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: ELEVEN_MODEL, voice_settings: /v[34]/.test(ELEVEN_MODEL) ? { stability: 0.5, similarity_boost: 0.75 } : { stability: 0.55, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true } }),
  });
  if (!r.ok) {
    const t = (await r.text()).slice(0, 200);
    if (attempt < 3 && (r.status === 429 || r.status >= 500)) { await new Promise((res) => setTimeout(res, 2500 * attempt)); return ttsEleven(key, voiceId, text, attempt + 1); }
    throw new Error(`ElevenLabs ${r.status}: ${t}`);
  }
  const b = new Uint8Array(await r.arrayBuffer()); if (b.length < 500) throw new Error("ElevenLabs returned no audio"); return b;
}
// one passage: ElevenLabs first, Aoede (same sample rate) if it refuses, so credits running out mid-month degrades a morning instead of losing it
async function ttsElevenOrGemini(sa: any, key: string, text: string, prompt: string, stats: Stats): Promise<Uint8Array> {
  if (stats.stopped) throw new Error(STOPPED);
  try { const a = await elevenSlot(() => ttsEleven(key, stats.elevenVoice, noCues(text))); stats.eleven++; return a; }
  catch (e) { const msg = String((e as Error).message || e); stats.elevenFallback++; if (stats.elevenErrors.length < 3) stats.elevenErrors.push(msg); console.error(`zone-radio eleven passage fell back to Aoede: ${msg}`); return ttsGeminiSafe(sa, text, prompt, stats); }
}
// Google's content filter is inconsistent: the same chunk can pass or fail between attempts. So a filtered chunk is retried
// as-is, then with a plainer delivery note, then with its swear words softened. If it still won't pass, it's split in half and
// each half goes through the same process, narrowing down to the one sentence that trips the filter, which is skipped and logged.
const SOFTEN: [RegExp, string][] = [[/\bshit(ty|ting)?\b/gi, "crap"], [/\bbullshit\b/gi, "nonsense"], [/\bfuck(ing|ed|er|s)?\b/gi, "freaking"], [/\bdamn(ed)?\b/gi, "dang"], [/\bhell\b/gi, "heck"], [/\bass\b/gi, "butt"], [/\bbitch(es|y)?\b/gi, "jerk"], [/\bpiss(ed)?\b/gi, "ticked"]];
const soften = (t: string) => SOFTEN.reduce((s, [re, r]) => s.replace(re, r), t);
const blocked = (e: unknown) => /usage guidelines|violat|safety|blocked|responsible ai/i.test(String((e as Error)?.message || e));
async function ttsGeminiSafe(sa: any, text: string, prompt: string, stats: Stats, depth = 0, voice = stats.voice): Promise<Uint8Array> {
  if (stats.stopped) throw new Error(STOPPED);
  const late = isLate(stats); if (late && depth === 0) stats.late++;
  const tries: [string, string][] = depth === 0 && !late
    ? [[text, prompt], [text, prompt], [text, STYLE_PLAIN], [soften(text), STYLE_PLAIN]]
    : [[text, prompt], [soften(text), STYLE_PLAIN]];
  let last: unknown;
  for (let i = 0; i < tries.length; i++) {
    if (stats.stopped) throw new Error(STOPPED);
    try { return await ttsChecked(sa, tries[i][0], tries[i][1], stats, voice); }
    catch (e) { last = e; if (!blocked(e)) throw e; stats.safety++; }
  }
  // still filtered: voice it in two halves so one bad line can't sink the whole chunk
  const sentences = text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  if (sentences.length > 1 && depth < 6) {
    const mid = Math.ceil(sentences.length / 2);
    const a = await ttsGeminiSafe(sa, sentences.slice(0, mid).join(" "), prompt, stats, depth + 1, voice);
    const b = await ttsGeminiSafe(sa, sentences.slice(mid).join(" "), prompt, stats, depth + 1, voice);
    return concat([strip(a), strip(b)]);
  }
  stats.dropped.push(text.slice(0, 200));
  console.error(`zone-radio skipped a filtered line: ${text.slice(0, 300)}`);
  return new Uint8Array(0);
}
// Gemini takes up to ~4,000 bytes of text per call; shorter pieces keep the delivery steady. Split at paragraph, then sentence, boundaries
function geminiChunks(text: string, max = CHUNK_BYTES): string[] {
  const out: string[] = []; let cur = "";
  for (const para of text.split(/\n\s*\n/)) {
    const pieces = bytesLen(para) > max ? para.split(/(?<=[.!?])\s+/) : [para];
    for (const p of pieces) { const next = cur ? cur + (pieces.length > 1 ? " " : "\n\n") + p : p; if (bytesLen(next) > max && cur) { out.push(cur); cur = p; } else cur = next; }
  }
  if (cur.trim()) out.push(cur);
  return out;
}
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const k = next++; out[k] = await fn(items[k]); }
  }));
  return out;
}
const withTimeout = <T>(p: Promise<T>, ms: number, what: string) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} took longer than ${ms / 1000}s`)), ms))]);
// the sound kit is shared: it always comes from Claire's folder (read server-side, so her folder name never leaves the function)
async function kitPart(part: string, rate = 24000): Promise<Uint8Array | null> {
  const { data } = await sb.storage.from(BUCKET).download(`${FEED}/${rate === 44100 ? "kit44" : "kit"}/${part}.mp3`); // v28: the 44.1 kHz copy for ElevenLabs episodes
  return data ? strip(new Uint8Array(await data.arrayBuffer())) : null;
}
// fact-check fixes: exact find/replace pairs from the checker, applied only where the text is really there
function parseFixes(fixes: unknown): any[] {
  try { return Array.isArray(fixes) ? fixes : typeof fixes === "string" ? JSON.parse(fixes.replace(/```(json)?/g, "").trim() || "[]") : []; } catch { return []; }
}
function applyFixes(script: string, list: any[]): { script: string; applied: number } {
  let applied = 0;
  for (const f of list.slice(0, 20)) {
    const find = String(f?.find ?? ""), rep = String(f?.replace ?? "");
    if (find.length < 3 || /\[\[|\]\]/.test(find + rep) || !script.includes(find)) continue;
    script = script.replace(find, rep); applied++;
  }
  return { script, applied };
}

// builds the episode audio; returns stitched parts with each segment's time
// v26: hosts (the Us show) voices each A:/B: turn with that host's voice and note; the wind-down uses its own note
async function buildGemini(segs: { title: string; text: string }[], stats: Stats, style = STYLE, hosts: Hosts = null) {
  const sa = readSA();
  // v25: the Mindful Moment keeps its own note; readings get the host note plus a short same-volume note
  const noteFor = (title: string) => /mindful/i.test(title) ? STYLE_MINDFUL : /gita|reading|recovery|dharma|big book/i.test(title) ? `${style} ${STYLE_READING}` : style;
  const plan = segs.flatMap((s, si) => turnsOf(s.text).flatMap((t) => {
    let voice = stats.voice, prompt = noteFor(s.title);
    if (hosts && t.who) { const h = hosts[t.who]; voice = h.voice; prompt = /wind/i.test(s.title) && hosts.wind ? hosts.wind : h.style; }
    const eleven = stats.engine === "eleven" && !t.who; // v28: the single-host ElevenLabs show; the Us hosts stay on Gemini
    return geminiChunks(t.text, eleven ? ELEVEN_CHUNK_BYTES : CHUNK_BYTES).map((text) => ({ si, text, prompt, voice, eleven }));
  }));
  const EK = stats.engine === "eleven" ? elevenKey() : "";
  if (stats.engine === "eleven" && !EK) { console.error("zone-radio: tts_engine is eleven but no ElevenLabs key is set; voicing with Aoede"); stats.engine = "gemini"; stats.rate = 24000; }
  const voicing = pool(plan, PARALLEL, (c) => c.eleven && stats.engine === "eleven" ? ttsElevenOrGemini(sa, EK, c.text, c.prompt, stats) : ttsGeminiSafe(sa, c.text, c.prompt, stats, 0, c.voice));
  voicing.catch(() => {}); // if the budget runs out first, late failures from abandoned passages are expected, not crashes
  const [voices, intro, sting, outro] = await Promise.all([
    withTimeout(voicing, GEMINI_BUDGET_MS, "Gemini voicing").catch((e) => { stats.stopped = true; throw e; }),
    kitPart("intro", stats.rate), kitPart("sting", stats.rate), kitPart("outro", stats.rate),
  ]);
  const parts: Uint8Array[] = []; const segStart: number[] = new Array(segs.length).fill(0); let at = 0;
  const add = (p: Uint8Array) => { parts.push(p); at += mp3Seconds(p); };
  if (intro) add(intro);
  segs.forEach((_, si) => {
    segStart[si] = at;
    plan.forEach((c, k) => { if (c.si === si) add(strip(voices[k])); });
    if (sting && si < segs.length - 1) add(sting);
  });
  if (outro) add(outro);
  const voiceLabel = hosts ? `${hosts.A.voice} + ${hosts.B.voice} (Gemini)`
    : stats.engine === "eleven" ? `${stats.elevenName} (ElevenLabs)${stats.elevenFallback ? ` + ${stats.voice} on ${stats.elevenFallback} of ${plan.length} passages` : ""}`
    : `${stats.voice} (Gemini)`;
  return { parts, segStart, total: at, chunks: plan.length, voice: voiceLabel, music: !!(intro && sting && outro) };
}
async function buildOpenAI(segs: { title: string; text: string }[], instructions = INSTRUCTIONS) {
  const key = Deno.env.get("OPENAI_API_KEY") ?? Deno.env.get("OpenAI_api_key");
  if (!key) throw new Error("OPENAI_API_KEY secret is not set");
  const plan = segs.flatMap((s, si) => chunkText(stripSpeakers(s.text)).map((text) => ({ si, text })));
  const voiced = (await pool(plan, 8, (c) => ttsOpenAI(c.text, key, instructions))).map(strip);
  const parts: Uint8Array[] = []; const segStart: number[] = new Array(segs.length).fill(0); let at = 0;
  segs.forEach((_, si) => { segStart[si] = at; plan.forEach((c, k) => { if (c.si === si) { parts.push(voiced[k]); at += mp3Seconds(voiced[k]); } }); });
  return { parts, segStart, total: at, chunks: plan.length, voice: `${VOICE} (OpenAI fallback)`, music: false };
}

// --- cover art: the Riso Zine square (cover-v2.png) is used once it's in storage; until then, the original cover.png
const COVER_NEW = "cover-v2.png", COVER_OLD = "cover.png";

const npt = (s: number) => { const t = Math.max(0, Math.round(s * 1000)); const h = Math.floor(t / 3600000), m = Math.floor(t / 60000) % 60, sec = Math.floor(t / 1000) % 60, ms = t % 1000; return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(ms).padStart(3, "0")}`; };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

function rss(eps: Ep[], cover: string, P: Person = PEOPLE.claire) {
  const pp = (p: string) => pubIn(P.feed, p);
  const items = eps.map((e) => `
    <item>
      <title>${esc(e.title)}</title>
      <description>${esc(e.summary)}</description>
      <itunes:summary>${esc(e.summary)}</itunes:summary>
      <enclosure url="${pp(`episodes/${e.date}.mp3`)}${e.rev ? `?r=${e.rev}` : ""}" length="${e.bytes}" type="audio/mpeg"/>
      <guid isPermaLink="false">${P.guid}-${e.date}${e.rev ? `-r${e.rev}` : ""}</guid>
      <pubDate>${new Date(e.published).toUTCString()}</pubDate>
      <itunes:duration>${e.seconds}</itunes:duration>
      <itunes:explicit>true</itunes:explicit>
      <itunes:episodeType>full</itunes:episodeType>${e.chapters && e.chapters.length > 1 ? `
      <podcast:chapters url="${pp(`chapters/${e.date}.json`)}${e.rev ? `?r=${e.rev}` : ""}" type="application/json+chapters"/>
      <psc:chapters version="1.2">${e.chapters.map((c) => `
        <psc:chapter start="${npt(c.start)}" title="${esc(c.title)}"/>`).join("")}
      </psc:chapters>` : ""}
    </item>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:psc="http://podlove.org/simple-chapters">
  <channel>
    <title>${P.title}</title>
    <link>https://claude.ai</link>
    <description>${P.desc}</description>
    <language>en-us</language>
    <itunes:author>The Zone</itunes:author>
    <itunes:summary>${P.desc}</itunes:summary>
    <itunes:image href="${pp(cover)}"/>
    <image><url>${pp(cover)}</url><title>${P.title}</title><link>https://claude.ai</link></image>
    <itunes:category text="Society &amp; Culture"/>
    <itunes:explicit>true</itunes:explicit>
    <itunes:type>episodic</itunes:type>
    <itunes:block>Yes</itunes:block>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>${items}
  </channel>
</rss>`;
}

async function up(path: string, body: Uint8Array | string, type: string, cache: string, feed = FEED) {
  const data = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const { error } = await sb.storage.from(BUCKET).upload(`${feed}/${path}`, data, { contentType: type, upsert: true, cacheControl: cache });
  if (error) throw new Error(`storage ${path}: ${error.message}`);
}

// --- v17: today's date and time in Central, the episode list, and the Radio field of a person's Daily Log
const todayCT = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const clockCT = (d = new Date()) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(d).replace(/[\u202f\u00a0]/g, " ").replace(" AM", "am").replace(" PM", "pm");
async function episodes(P: Person): Promise<Ep[]> {
  const { data: idx } = await sb.storage.from(BUCKET).download(`${P.feed}/episodes.json`);
  if (!idx) return [];
  try { return JSON.parse(await idx.text()); } catch { return []; }
}
async function noteRadio(P: Person, date: string, note: string) {
  if (!P.log) return "no log";
  const key = Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "";
  if (!key) return "no notion key";
  const h = { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
  try {
    const q = await fetch(`https://api.notion.com/v1/databases/${P.log}/query`, { method: "POST", headers: h, body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, page_size: 1 }) }).then((r) => r.json());
    const row = q?.results?.[0]; if (!row) return "no row";
    const r = await fetch(`https://api.notion.com/v1/pages/${row.id}`, { method: "PATCH", headers: h, body: JSON.stringify({ properties: { Radio: { rich_text: [{ text: { content: note.slice(0, 1900) } }] } } }) });
    return r.ok ? "noted" : `notion ${r.status}`;
  } catch (e) { return String((e as Error).message || e); }
}

Deno.serve(async (req) => {
  try {
    if (req.method === "GET") return json({ ok: true, feed: pub("feed.xml") });
    if (req.method !== "POST") return json({ error: "POST only" }, 405);

    const body = await req.json();
    let { date, title, summary, script: rawScript, fixes, dry, rebuild } = body;
    const P = PEOPLE[String(body.person || "claire").toLowerCase()];
    if (!P) return json({ error: "unknown person" }, 400);

    // v17 check: is today's episode on this person's feed? If not, re-voice the saved script (below) or say why not.
    let checking = false;
    if (body.check) {
      date = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? date : todayCT();
      const have = (await episodes(P)).find((e) => e.date === date);
      if (have) { const note = `✅ on the feed · ${clockCT(new Date(have.published))}`; return json({ ok: true, person: P.key, date, status: "ok", note, radio_field: await noteRadio(P, date, note) }); }
      const { data: saved } = await sb.from("zone_radio_scripts").select("saved_at").eq("person", P.key).eq("date", date).maybeSingle();
      if (!saved) { const note = `⚠️ missing at ${clockCT()}: no saved script to re-voice`; return json({ ok: true, person: P.key, date, status: "missing", note, radio_field: await noteRadio(P, date, note) }); }
      if (Date.now() - Date.parse(saved.saved_at) < 8 * 60000) return json({ ok: true, person: P.key, date, status: "still voicing" }); // saved moments ago: the first build is still running
      rebuild = true; rawScript = undefined; checking = true;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) return json({ error: "date must be YYYY-MM-DD" }, 400);
    // rebuild: re-voice a saved day from its stored script (already fact-checked, so no fixes are applied again)
    let fromStore = false;
    if (rebuild && !rawScript) {
      const { data: saved, error } = await sb.from("zone_radio_scripts").select("title,summary,script").eq("person", P.key).eq("date", date).maybeSingle();
      if (error || !saved) return json({ error: `no saved script for ${date}` }, 404);
      rawScript = saved.script; title = title || saved.title; summary = summary || saved.summary; fixes = []; fromStore = true;
    }
    if (typeof rawScript !== "string" || rawScript.trim().length < 200) return json({ error: "script too short" }, 400);
    if (rawScript.length > 40000) return json({ error: "script too long" }, 400);
    const fixList = parseFixes(fixes);
    const { script, applied } = applyFixes(rawScript, fixList);

    // [[Segment]] marker lines start chapters; they are never read aloud. No markers means one plain episode.
    const segs = segments(script.trim());
    const epTitle = String(title || `${P.title} · ${date}`).slice(0, 180);

    // save the script before voicing, so a failed or fallback episode can be re-voiced later without re-running the brief
    let saved = false;
    if (!dry && !fromStore) {
      const { error } = await sb.from("zone_radio_scripts").upsert({ person: P.key, date, title: epTitle, summary: String(summary || ""), script, raw_script: rawScript, fixes: fixList, fixes_applied: applied, saved_at: new Date().toISOString() }, { onConflict: "person,date" });
      if (error) console.error(`zone-radio could not save the script for ${P.key} ${date}: ${error.message}`); else saved = true;
    }
    // v25: per-person voice and delivery note from zone_config, else the built-in ones
    const voice = (await cfg(`tts_voice_${P.key}`)) || GEMINI_VOICE;
    const style = (await cfg(`radio_style_${P.key}`)) || P.style;
    // v28: ElevenLabs host for a single-host show, from zone_config (tts_engine_<person> = "eleven", tts_eleven_voice_<person> = voice id, tts_eleven_name_<person> = label)
    const engineCfg = (await cfg(`tts_engine_${P.key}`)).toLowerCase();
    const elevenVoice = (await cfg(`tts_eleven_voice_${P.key}`));
    const elevenName = (await cfg(`tts_eleven_name_${P.key}`)) || "ElevenLabs voice";
    const engine: "gemini" | "eleven" = engineCfg === "eleven" && elevenVoice && P.key !== "us" ? "eleven" : "gemini";
    // v26: the Us show's two hosts
    const hosts: Hosts = P.key === "us" ? {
      A: { voice: (await cfg("tts_voice_us_a")) || "Aoede", style: (await cfg("radio_style_us_a")) || P.style },
      B: { voice: (await cfg("tts_voice_us_b")) || "Sulafat", style: (await cfg("radio_style_us_b")) || P.style },
      wind: (await cfg("radio_style_us_wind")) || "",
    } : null;

    const job = async () => {
      const t0 = Date.now();
      const stats: Stats = { safety: 0, dropped: [], rereads: 0, start: Date.now(), stopped: false, late: 0, voice: hosts ? hosts.A.voice : voice, rate: engine === "eleven" ? 44100 : 24000, engine, elevenVoice, elevenName, eleven: 0, elevenFallback: 0, elevenErrors: [] };
      let built, fallbackReason = "";
      try { built = await buildGemini(segs, stats, style, hosts); }
      catch (e) { fallbackReason = String((e as Error).message || e); console.error(`zone-radio gemini failed ${P.key} ${date}: ${fallbackReason}`); built = await buildOpenAI(segs, P.fallbackStyle); }
      const { parts, segStart, total } = built;
      const chapters: Chapter[] = segs.map((s, i) => ({ title: s.title, start: segStart[i] }));
      const tag = chapters.length > 1
        ? chapterTag(epTitle, chapters.map((c, i) => ({ title: c.title, start: c.start, end: i + 1 < chapters.length ? chapters[i + 1].start : total })))
        : new Uint8Array();
      const info = infoFrame(parts); // v25: true length up front
      const audioBytes = parts.reduce((n, p) => n + p.length, 0);
      const mp3 = new Uint8Array(tag.length + info.length + audioBytes);
      mp3.set(tag, 0); mp3.set(info, tag.length);
      let o = tag.length + info.length; for (const p of parts) { mp3.set(p, o); o += p.length; }
      const report = { date, person: P.key === "claire" ? undefined : P.key, voice: built.voice, music: built.music, chunks: built.chunks, safety_retries: stats.safety, skipped_lines: stats.dropped.length, long_reads_redone: stats.rereads, late_short_cuts: stats.late, parallel: PARALLEL, engine: stats.engine, sample_rate: stats.rate, eleven_passages: stats.engine === "eleven" ? stats.eleven : undefined, eleven_fallbacks: stats.engine === "eleven" ? stats.elevenFallback : undefined, eleven_errors: stats.elevenErrors.length ? stats.elevenErrors : undefined, chapters: chapters.length, seconds: Math.round(total), bytes: mp3.length, info_frame: info.length, fixes_applied: applied, script_saved: saved || fromStore, rebuilt: fromStore || undefined, fallback: fallbackReason || undefined, build_seconds: Math.round((Date.now() - t0) / 1000) };

      if (dry) { await up(`samples/dry-${date}.mp3`, mp3, "audio/mpeg", "60", P.feed); return { ...report, skipped: stats.dropped, url: pubIn(P.feed, `samples/dry-${date}.mp3`), chapter_starts: chapters.map((c) => `${c.title} @ ${Math.round(c.start)}s`) }; }

      await up(`episodes/${date}.mp3`, mp3, "audio/mpeg", "3600", P.feed);
      if (chapters.length > 1) {
        await up(`chapters/${date}.json`, JSON.stringify({ version: "1.2.0", chapters: chapters.map((c) => ({ startTime: Math.round(c.start * 10) / 10, title: c.title })) }), "application/json+chapters", "3600", P.feed);
      }

      // cover: the Riso Zine art once it's in storage, otherwise the original. A new person's feed gets its own copy of it.
      let cover = COVER_OLD;
      try {
        let { data: coverList } = await sb.storage.from(BUCKET).list(P.feed, { search: COVER_NEW });
        if (P.feed !== FEED && !coverList?.some((f) => f.name === COVER_NEW)) {
          await sb.storage.from(BUCKET).copy(`${FEED}/${COVER_NEW}`, `${P.feed}/${COVER_NEW}`);
          ({ data: coverList } = await sb.storage.from(BUCKET).list(P.feed, { search: COVER_NEW }));
        }
        if (coverList?.some((f) => f.name === COVER_NEW)) cover = COVER_NEW;
      } catch { cover = COVER_OLD; }

      // episode index
      let eps: Ep[] = await episodes(P);
      const prevRev = eps.find((e) => e.date === date);
      const rev = prevRev ? (prevRev.rev || 0) + 1 : 0;
      eps = eps.filter((e) => e.date !== date);
      eps.unshift({
        date,
        title: epTitle,
        summary: String(summary || (P.key === "us" ? "Your evening edition of The Zone, for two." : "Your morning edition of The Zone.")).slice(0, 900),
        bytes: mp3.length,
        seconds: Math.round(total) || Math.round(mp3.length / 4000),
        published: new Date().toISOString(),
        rev,
        chapters: chapters.length > 1 ? chapters.map((c) => ({ title: c.title, start: Math.round(c.start * 10) / 10 })) : undefined,
        voice: built.voice,
      });
      eps.sort((a, b) => (a.date < b.date ? 1 : -1));
      const old = eps.slice(KEEP);
      eps = eps.slice(0, KEEP);
      if (old.length) await sb.storage.from(BUCKET).remove(old.flatMap((e) => [`${P.feed}/episodes/${e.date}.mp3`, `${P.feed}/chapters/${e.date}.json`]));

      await up("episodes.json", JSON.stringify(eps), "application/json", "60", P.feed);
      await up("feed.xml", rss(eps, cover, P), "application/rss+xml", "60", P.feed);
      const radioField = P.log ? await noteRadio(P, date, `${checking ? "🔁 re-voiced" : "✅ on the feed"} · ${clockCT()}${built.voice.includes("OpenAI") ? " · backup voice" : ""}`) : undefined;
      console.log(`zone-radio ok ${JSON.stringify({ ...report, cover, radio_field: radioField })}`);
      return report;
    };
    if (dry) return json({ ok: true, ...(await job()) });
    const bg = job().catch((e) => console.error(`zone-radio failed ${P.key} ${date}: ${String((e as Error).message || e)}`));
    // @ts-ignore EdgeRuntime is provided by Supabase
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(bg); else await bg;
    return json({ ok: true, accepted: true, date, person: P.key === "claire" ? undefined : P.key, rebuilt: fromStore || undefined, status: checking ? "re-voicing" : undefined, script_saved: saved || fromStore, fixes_applied: applied, chapters: segs.length > 1 ? segs.map((s) => s.title) : [], feed: P.key === "claire" ? pub("feed.xml") : undefined }, 202);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
