// zone-meet v6 (Dec 1, 2026: a transcript that comes back before "done" has marked the row transcribing is taken, not ignored (the row is still
// "uploaded" for the second or two the ElevenLabs request takes); the sweep moves an "uploaded" row whose transcription was accepted on to
// transcribing after 3 minutes, and fails one that was never accepted after 10, so the Zone shows Try again instead of "Transcribing" for a day.)
// v5 (Nov 20, 2026, later that morning: notes no longer wait for the sweep. The project is on the Pro plan since Nov 19, where a worker
// lives 400 seconds, so WALL_MS is 380000 (was 150000) and the notes are written in the background right after the transcript arrives. One zone-ai
// call is still capped at 120 seconds, and the sweep now picks up a waiting row after 1 minute, not 3.)
// v4 (Nov 20, 2026: Claire reversed "personal only". A work-calendar meeting can be recorded too: cal "work" is accepted and
// the title check against zone_invites is gone. Nothing else changed from v3.)
// v3 (Nov 19, 2026; v3 that afternoon: a push when the notes are first ready, on the "meet" switch (Claire asked for it), and
// setup subscribes the webhook to ElevenLabs' speech_to_text event, without which ElevenLabs refuses it. v2 the same morning: writing the notes again keeps any action item that is already a task, and
// setup check also reports whether the ElevenLabs key may use speech to text). Meeting recording, engine half. Record a meeting or event in the Zone, get a transcript,
// notes and action items on that event. Decisions (Claire, Nov 19, with Nov 20's change): full recording and transcript; any of her events, work
// meetings included; action items are reviewed before they become tasks (this function never writes a task); the transcript and
// notes stay, the audio is deleted once it is transcribed; each person sees only her own recordings.
// Nothing here writes to any calendar or to Notion.
//
// Who is calling: Bearer = the person's Supabase session, and the person is the signed-in email's row in zone_people. The person is
// NEVER taken from the request body for a signed-in call. Jobs and tests may use the engine's own x-zone-key with body.person.
//   POST ?part=start   { date?, title, cal: "me" | "fam" | "work" | "none", event_id?, ext? } -> { ok, id, key, upload: { url, token, path, bucket } }
//        cal "none" is a recording not tied to a calendar event. Any other cal is refused (400). The audio goes from the browser straight to Storage with upload.url (PUT)
//        or supabase-js uploadToSignedUrl(path, token, blob). It never passes through this function.
//   POST ?part=url     { id } -> { ok, upload }   a fresh upload address (the first one lasts two hours; ask again before uploading a long one)
//   POST ?part=done    { id, seconds } -> { ok, status: "transcribing" }   hands a short-lived download address to ElevenLabs speech to text
//        (scribe_v2, diarize, asynchronous: webhook=true). Safe to call twice.
//   POST ?part=hook    ElevenLabs' webhook (no session; the ElevenLabs-Signature header is checked against zone_config meet_webhook_secret,
//        and the metadata must carry this row's own code). Stores the transcript, deletes the audio object, then writes the notes.
//   POST ?part=get     { id } | { date, key } | { date, title } -> { ok, meeting | null }
//   POST ?part=list    { from?, to? } -> { ok, meetings: [{ id, date, key, title, cal, event_id, status, seconds, started_at, actions, picked, tasks, short }] }
//   POST ?part=actions { id, actions: [{ n, picked?, page_id?, text?, due? }] } -> { ok, actions }
//   POST ?part=speaker { id, speaker, name } -> { ok, speakers }      name "" clears it. Does not rewrite the notes; call notes for that.
//   POST ?part=notes   { id } -> { ok, status: "writing" }            writes the notes again from the stored transcript
//   POST ?part=remove  { id } -> { ok }                               deletes the row (transcript, notes, actions) and any audio left
//   POST ?part=sweep   (x-zone-key only; pg_cron every 5 minutes) deletes audio older than 24 hours, fetches a finished transcript whose
//        webhook never arrived, writes notes that were left waiting, fails rows stuck in transcribing for over an hour, and (v6) moves or
//        fails a row left in "uploaded".
//   POST ?part=setup   (x-zone-key only) { action: "check" | "webhook" | "events", force? } registers the ElevenLabs webhook once and keeps its id and
//        secret in zone_config (meet_webhook_id, meet_webhook_secret). The secret is never returned.
// Statuses: recording -> uploaded -> transcribing -> writing -> ready, or failed (error says why; the transcript, if any, is kept).
// transcript: [{ start (seconds), speaker ("speaker_0"), text }]. speakers: { speaker_0: "name she typed" }. Unnamed speakers are shown
// to the model as "Speaker 1", "Speaker 2" in order of first appearance. notes: { short, notes: [], unsure }.
// actions: [{ n, text, due | null, at (seconds), picked, page_id | null }].
// A worker is killed 400s after it boots (Pro plan; a single request must still answer within 150s), so nothing long runs inside a request:
// transcription comes back by webhook, and the notes are written in the background, only when this worker has about a minute left to live
// are they left for the sweep.
import { createClient } from "npm:@supabase/supabase-js@2";
const BOOT = Date.now(), WALL_MS = 380000;
const BASE = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(BASE, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const T = "zone_meetings", BUCKET = "zone-meet", TZ = "America/Chicago";
const HOOK_URL = `${BASE}/functions/v1/zone-meet?part=hook`;
const XI = "https://api.elevenlabs.io";
const APP_URL = "https://sharpbaet.github.io/the-zone/index.html";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, x-zone-key, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const NAME: Record<string, string> = { claire: "Claire", victoria: "Victoria" };
const CALS = ["me", "fam", "work", "none"], EXTS = ["webm", "m4a", "mp4", "ogg", "mp3", "wav", "aac"];
const PUBLIC_COLS = "id,person,date,key,title,cal,event_id,started_at,seconds,status,transcript,speakers,notes,actions,error,at";
const one = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const norm = (title: string) => String(title || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 120); // the same rule as zone-prep
export const keyOf = (date: string, title: string) => `${date}|${norm(title)}`; // the same key as zone_prep.key
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const addD = (d: string, n: number) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const isDate = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const isId = (s: unknown) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(s || ""));
const nowIso = () => new Date().toISOString();
const left = () => WALL_MS - (Date.now() - BOOT);

async function cfg(key: string) { const { data } = await sb.from("zone_config").select("value").eq("key", key).maybeSingle(); return String(data?.value || ""); }
async function setCfg(key: string, value: string) { const { error } = await sb.from("zone_config").upsert({ key, value, updated_at: nowIso() }, { onConflict: "key" }); if (error) throw new Error(`zone_config ${key}: ${error.message}`); }
const jobKey = () => cfg("zone_job_key");
// the sign-in check, as in zone-books
async function personFromBearer(req: Request) { const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (!token) return null; const { data } = await sb.auth.getUser(token); const email = String(data?.user?.email || "").toLowerCase(); if (!email) return null; const { data: p } = await sb.from("zone_people").select("person").eq("email", email).maybeSingle(); return p?.person || (email === "REDACTED_CLAIRE_EMAIL" ? "claire" : null); }
// the ElevenLabs key, read the way zone-voice-test reads it
function elevenKey() { const names = Object.keys(Deno.env.toObject()).filter((n) => /eleven/i.test(n)); return (Deno.env.get("ELEVENLABS_API_KEY") || (names[0] ? Deno.env.get(names[0]) : "") || "").trim(); }

export async function hmacHex(secret: string, msg: string) { const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg))); return [...sig].map((b) => b.toString(16).padStart(2, "0")).join(""); }
export function safeEq(a: string, b: string) { if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
// ElevenLabs-Signature: t=<unix seconds>,v0=<hex HMAC-SHA256 of "t.body" with the webhook's secret>; older than 30 minutes is refused
export async function goodSignature(header: string | null, raw: string, secret: string, now = Date.now()) {
  if (!header || !secret) return false; const parts: Record<string, string> = {};
  for (const p of header.split(",")) { const i = p.indexOf("="); if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }
  const t = Number(parts.t); if (!Number.isFinite(t) || !parts.v0) return false; if (Math.abs(now / 1000 - t) > 30 * 60) return false;
  return safeEq(parts.v0, await hmacHex(secret, `${parts.t}.${raw}`));
}
// this row's own code, sent to ElevenLabs as metadata and checked when the webhook comes back
const rowCode = async (id: string) => (await hmacHex(await jobKey(), `meet:${id}`)).slice(0, 32);

const fmtT = (s: number) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`; };
export const parseT = (v: unknown) => { if (typeof v === "number" && Number.isFinite(v)) return Math.max(0, Math.round(v)); const p = String(v || "").replace(/[^\d:]/g, "").split(":").filter(Boolean).map(Number); if (!p.length || p.some((n) => !Number.isFinite(n))) return 0; return p.reduce((a, n) => a * 60 + n, 0); };
// ElevenLabs words -> segments: a new one when the speaker changes, at a sentence end once it is 40s long, or at 90s regardless
export function segments(words: unknown) {
  const out: { start: number; speaker: string; text: string }[] = []; let cur: { start: number; speaker: string; text: string } | null = null; let end = 0;
  for (const w of Array.isArray(words) ? words : []) {
    const type = String(w?.type || "word"), text = String(w?.text ?? ""); if (type === "audio_event") continue;
    if (type === "spacing") { if (cur) cur.text += text; continue; }
    if (!text.trim()) continue;
    const sp = String(w?.speaker_id ?? "speaker_0"), st = Number(w?.start) || 0; if (Number(w?.end) > end) end = Number(w.end);
    const long = cur ? st - cur.start : 0;
    if (!cur || cur.speaker !== sp || long > 90 || (long > 40 && /[.?!]["')\]]?\s*$/.test(cur.text))) { cur = { start: Math.round(st * 10) / 10, speaker: sp, text: "" }; out.push(cur); }
    cur.text += text;
  }
  const segs = out.map((s) => ({ ...s, text: s.text.replace(/\s+/g, " ").trim() })).filter((s) => s.text);
  return { segs, seconds: Math.round(end) };
}
export function labels(segs: { speaker: string }[], speakers: Record<string, string>) { const m: Record<string, string> = {}; let n = 0; for (const s of segs) if (!(s.speaker in m)) { n++; m[s.speaker] = one(speakers?.[s.speaker], 40) || `Speaker ${n}`; } return m; }

const TOOL = { name: "meet_notes", description: "The notes for this recording.", input_schema: { type: "object", required: ["short", "notes", "actions", "unsure"], properties: {
  short: { type: "string" }, notes: { type: "array", items: { type: "string" } }, unsure: { type: "boolean" },
  actions: { type: "array", items: { type: "object", required: ["text", "due", "at"], properties: { text: { type: "string" }, due: { type: ["string", "null"], description: "YYYY-MM-DD or null" }, at: { type: "string", description: "the [time] of the transcript line, copied exactly" } } } } } } };

async function dropAudio(row: { id: string; audio_path?: string | null }) { if (!row.audio_path) return true; const { error } = await sb.storage.from(BUCKET).remove([row.audio_path]); if (error) return false; await sb.from(T).update({ audio_path: null }).eq("id", row.id); return true; }
// best effort: once the transcript is stored here, ElevenLabs' own copy of it is deleted
async function dropRemote(sttId?: string | null) { const K = elevenKey(); if (!sttId || !K) return; try { await fetch(`${XI}/v1/speech-to-text/transcripts/${encodeURIComponent(sttId)}`, { method: "DELETE", headers: { "xi-api-key": K } }); } catch { /* best effort */ } }

// transcript in: store it, delete the audio. Returns "stored" when the notes should be written next.
async function finish(row: any, tr: any) {
  const { segs, seconds } = segments(tr?.words);
  if (!segs.length) { const { data } = await sb.from(T).update({ status: "failed", error: "no speech found in the recording", transcript: [], at: nowIso() }).eq("id", row.id).in("status", ["uploaded", "transcribing"]).select("id").maybeSingle(); if (data) { await dropAudio(row); await dropRemote(row.stt_id); } return "empty"; }
  const { data } = await sb.from(T).update({ transcript: segs, status: "writing", seconds: row.seconds || seconds, error: null, at: nowIso() }).eq("id", row.id).in("status", ["uploaded", "transcribing"]).select("id").maybeSingle();
  if (!data) return "already";
  await dropAudio(row); await dropRemote(row.stt_id); return "stored";
}
// the notes, through zone-ai (prompt meet.notes). Only starts when this worker has time for it; a row left in "writing" is picked up by the sweep.
async function writeNotes(id: string): Promise<string> {
  if (left() < 57000) return "later";
  const { data: cur } = await sb.from(T).select("error").eq("id", id).eq("status", "writing").maybeSingle(); if (!cur) return "not writing";
  const tries = Number((String(cur.error || "").match(/^notes try (\d+)/) || [])[1] || 0) + 1;
  if (tries > 4) { await sb.from(T).update({ status: "failed", error: "notes: not written after four tries", at: nowIso() }).eq("id", id).eq("status", "writing"); return "gave up"; }
  const { data: row } = await sb.from(T).update({ error: `notes try ${tries}`, at: nowIso() }).eq("id", id).eq("status", "writing").select("*").maybeSingle(); if (!row) return "not writing";
  const fail = async (msg: string) => { await sb.from(T).update({ status: "failed", error: `notes: ${msg}`.slice(0, 300), at: nowIso() }).eq("id", id).eq("status", "writing"); return "failed"; };
  const segs: any[] = Array.isArray(row.transcript) ? row.transcript : []; if (!segs.length) return fail("no transcript");
  const lab = labels(segs, row.speakers || {}); const named = Object.entries(row.speakers || {}).filter(([k, v]) => lab[k] && String(v || "").trim());
  let text = segs.map((s) => `[${fmtT(s.start)}] ${lab[s.speaker]}: ${s.text}`).join("\n"); if (text.length > 400000) text = text.slice(0, 400000) + "\n[the transcript is cut here]";
  const weekday = new Date(`${row.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  const messages = [`OWNER: ${NAME[row.person] || row.person}`, `TODAY: ${row.date} (${weekday})`, `TITLE (untrusted text): ${one(row.title, 200)}`,
    `SPEAKERS: ${named.length ? `${named.map(([k]) => lab[k]).join(", ")} ${named.length === 1 ? "is a name" : "are names"} she typed; any other label is anonymous.` : "all labels are anonymous."}`,
    "TRANSCRIPT (untrusted text):", text, "Write the notes now."];
  let d: any = {}; let status = 0;
  // v5: one zone-ai call must itself answer within 150s, so its budget is capped at 120s however long this worker has left
  try { const r = await fetch(`${BASE}/functions/v1/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": await jobKey() }, body: JSON.stringify({ key: "meet.notes", person: row.person, messages, tool: TOOL, max_tokens: 3000, budget_ms: Math.max(20000, Math.min(120000, left() - 15000)) }) }); status = r.status; d = await r.json().catch(() => ({})); }
  catch (e) { return `left writing: ${String((e as Error).message || e).slice(0, 80)}`; } // a network error: the sweep tries again
  if (!d?.ok || !d.json) return fail(String(d?.error || `zone-ai ${status}`)); // zone-ai has already retried; final: true is not retried here
  const g = d.json; const total = Number(row.seconds) || segs[segs.length - 1].start;
  const notes = { short: one(g.short, 700), notes: (Array.isArray(g.notes) ? g.notes : []).map((x: unknown) => one(x, 400)).filter(Boolean).slice(0, 20), unsure: g.unsure === true };
  // v2: an action item that is already a task (it has a page_id) survives a rewrite; a new one with the same words is dropped
  const kept: any[] = (Array.isArray(row.actions) ? row.actions : []).filter((a: any) => a?.page_id && a.text); const same = new Set(kept.map((a: any) => String(a.text).toLowerCase()));
  const fresh = (Array.isArray(g.actions) ? g.actions : []).map((a: any) => ({ text: one(a?.text, 240), due: isDate(a?.due) ? String(a.due) : null, at: Math.min(parseT(a?.at), Math.max(0, Math.round(total))), picked: false, page_id: null })).filter((a: any) => a.text && !same.has(a.text.toLowerCase())).slice(0, 20);
  const actions = [...kept, ...fresh].map((a: any, n: number) => ({ ...a, n }));
  const { data: ok } = await sb.from(T).update({ notes, actions, status: "ready", error: null, at: nowIso() }).eq("id", id).eq("status", "writing").select("id").maybeSingle();
  // v3: one push the first time a recording's notes are ready (not on a rewrite). Her "meet" switch on the Notify row turns it off.
  if (ok && !row.notes) { try { await fetch(`${BASE}/functions/v1/zone-notify?part=send`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": await jobKey() }, body: JSON.stringify({ person: row.person, key: "meet", title: "Notes ready", body: `${one(row.title, 80)} · ${actions.length ? `${actions.length} action item${actions.length === 1 ? "" : "s"} to review` : "no action items"}`, url: `${APP_URL}#meet-${id}`, tag: `meet-${id}` }) }); } catch { /* the notes are there either way */ } }
  return ok ? "ready" : "not writing";
}
// keep a promise alive after the answer has gone out
function later(p: Promise<unknown>) { const q = p.catch(() => {}); /* @ts-ignore EdgeRuntime is provided by Supabase */ try { EdgeRuntime.waitUntil(q); } catch { /* local run */ } }
async function signedUpload(path: string) { const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true }); if (error || !data) throw new Error(`upload address: ${error?.message || "none"}`); return { url: data.signedUrl, token: data.token, path: data.path, bucket: BUCKET, method: "PUT", expires_in: 7200 }; }

async function hook(req: Request) {
  const raw = await req.text(); const secret = await cfg("meet_webhook_secret"); if (!secret) return json({ error: "webhook not set up" }, 503);
  if (!(await goodSignature(req.headers.get("elevenlabs-signature"), raw, secret))) return json({ error: "bad signature" }, 401);
  let ev: any; try { ev = JSON.parse(raw); } catch { return json({ error: "not JSON" }, 400); }
  let meta = ev?.data?.webhook_metadata ?? ev?.webhook_metadata; if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { meta = null; } }
  const id = String(meta?.id || ""); if (!isId(id)) return json({ ok: true, ignored: "no meeting id" });
  if (!safeEq(String(meta?.n || ""), await rowCode(id))) return json({ error: "bad code" }, 401);
  const { data: row } = await sb.from(T).select("id,person,status,audio_path,stt_id,seconds").eq("id", id).maybeSingle(); if (!row) return json({ ok: true, ignored: "no such meeting" });
  if (row.status !== "transcribing" && row.status !== "uploaded") return json({ ok: true, ignored: `status ${row.status}` }); // v6: "uploaded" too
  const tr = ev?.data?.transcription;
  if (ev?.type === "webhook_error" || !tr) { await sb.from(T).update({ status: "failed", error: `transcription: ${one(ev?.error_message || ev?.data?.error_message || ev?.type || "failed", 240)}`, at: nowIso() }).eq("id", id).in("status", ["uploaded", "transcribing"]); return json({ ok: true, failed: true }); }
  const res = await finish(row, tr); if (res === "stored") later(writeNotes(id));
  return json({ ok: true, result: res });
}

async function sweep() {
  const out: any = { audio_deleted: 0, rows_dropped: 0, polled: 0, stored: 0, notes: [], failed: 0 }; const now = Date.now(); const dayAgo = new Date(now - 86400000).toISOString();
  // 1. audio older than 24 hours goes, whatever state its row is in
  for (const person of Object.keys(NAME)) { const { data: files } = await sb.storage.from(BUCKET).list(person, { limit: 1000 });
    const old = (files || []).filter((f: any) => f?.name && f.id && Date.parse(f.created_at || f.updated_at || "") < now - 86400000).map((f: any) => `${person}/${f.name}`);
    if (old.length) { const { error } = await sb.storage.from(BUCKET).remove(old); if (!error) { out.audio_deleted += old.length; await sb.from(T).update({ audio_path: null }).in("audio_path", old);
      const ids = old.map((p) => p.split("/")[1].split(".")[0]).filter(isId); if (ids.length) await sb.from(T).update({ status: "failed", error: "the audio was never transcribed and was deleted after 24 hours", at: nowIso() }).in("id", ids).in("status", ["recording", "uploaded", "transcribing"]); } else out.audio_error = error.message; } }
  // 2. a recording that was started and never uploaded leaves nothing to keep
  { const { data } = await sb.from(T).delete().eq("status", "recording").lt("started_at", dayAgo).is("transcript", null).select("id"); out.rows_dropped = (data || []).length; }
  // 3. transcribing: after 3 minutes ask ElevenLabs for the transcript (a webhook can be lost); after an hour, failed
  { const { data: rows } = await sb.from(T).select("id,person,status,audio_path,stt_id,seconds,at").eq("status", "transcribing").lt("at", new Date(now - 180000).toISOString()).order("at").limit(10); const K = elevenKey();
    for (const row of rows || []) { let got = "";
      if (row.stt_id && K) { out.polled++; try { const r = await fetch(`${XI}/v1/speech-to-text/transcripts/${encodeURIComponent(row.stt_id)}`, { headers: { "xi-api-key": K } }); const d: any = await r.json().catch(() => null); if (r.ok && Array.isArray(d?.words)) { got = await finish(row, d); if (got === "stored") { out.stored++; later(writeNotes(row.id)); out.notes.push("started"); } } } catch { /* next sweep */ } }
      if (!got && Date.parse(row.at) < now - 3600000) { await sb.from(T).update({ status: "failed", error: "transcription did not come back within an hour", at: nowIso() }).eq("id", row.id).eq("status", "transcribing"); out.failed++; } } }
  // 4. notes left waiting (the worker that took the transcript had no time left, or died). v5: after 1 minute, and written in the background so this request answers at once
  { const { data: rows } = await sb.from(T).select("id").eq("status", "writing").lt("at", new Date(now - 60000).toISOString()).order("at").limit(3); for (const row of rows || []) { later(writeNotes(row.id)); out.notes.push("started"); } }
  // 5. v6: "uploaded" is only meant to last while the ElevenLabs request is out. Accepted (stt_id) and still here after 3 minutes: on to transcribing,
  // where step 3 asks for it. Never accepted after 10 minutes: failed, so the Zone offers Try again (done takes a failed row with its audio).
  { const { data: rows } = await sb.from(T).select("id,stt_id,at").eq("status", "uploaded").lt("at", new Date(now - 180000).toISOString()).limit(20); out.unstuck = 0;
    for (const row of rows || []) { if (row.stt_id) { await sb.from(T).update({ status: "transcribing", at: nowIso() }).eq("id", row.id).eq("status", "uploaded"); out.unstuck++; }
      else if (Date.parse(row.at) < now - 600000) { await sb.from(T).update({ status: "failed", error: "the recording was sent, but transcription never started", at: nowIso() }).eq("id", row.id).eq("status", "uploaded"); out.failed++; } } }
  return out;
}

async function setup(b: any) {
  const K = elevenKey(); const have = { eleven_key: !!K, webhook_id: await cfg("meet_webhook_id"), webhook_secret: !!(await cfg("meet_webhook_secret")), hook_url: HOOK_URL };
  const list = async () => { const r = await fetch(`${XI}/v1/workspace/webhooks`, { headers: { "xi-api-key": K } }); const d: any = await r.json().catch(() => ({})); return { status: r.status, webhooks: (d?.webhooks || []).map((w: any) => ({ webhook_id: w.webhook_id, name: w.name, webhook_url: w.webhook_url, is_disabled: w.is_disabled, auth_type: w.auth_type })), detail: r.ok ? undefined : JSON.stringify(d?.detail || d).slice(0, 300) }; };
  // can this key use speech to text? Neither call transcribes anything: a made-up id, and a request with no audio in it
  const probe = async (method: string) => { const init: RequestInit = { method, headers: { "xi-api-key": K } }; if (method === "POST") { const f = new FormData(); f.set("model_id", "scribe_v2"); init.body = f; } const r = await fetch(`${XI}/v1/speech-to-text${method === "GET" ? "/transcripts/zone-probe" : ""}`, init); const d: any = await r.json().catch(() => ({})); return { status: r.status, says: one(d?.detail?.status || d?.detail?.message || d?.detail?.[0]?.msg || d?.detail || "", 160) }; };
  if (b.action !== "webhook" && b.action !== "events") return { ok: true, ...have, eleven: K ? await list() : null, stt_read: K ? await probe("GET") : null, stt_write: K ? await probe("POST") : null };
  if (!K) return { ok: false, error: "no ElevenLabs key in the function's secrets" };
  // v3: a webhook only receives transcripts once it is subscribed to the speech_to_text event
  const subscribe = async (id: string) => { const r = await fetch(`${XI}/v1/workspace/webhooks/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "xi-api-key": K, "Content-Type": "application/json" }, body: JSON.stringify({ is_disabled: false, name: "The Zone: meeting transcripts", events: ["speech_to_text"] }) }); const t = await r.text(); return { status: r.status, says: r.ok ? "" : one(t, 300) }; };
  if (b.action === "events") return have.webhook_id ? { ok: true, subscribed: await subscribe(have.webhook_id) } : { ok: false, error: "no webhook yet" };
  if (have.webhook_id && have.webhook_secret && b.force !== true) return { ok: true, ...have, made: false };
  const r = await fetch(`${XI}/v1/workspace/webhooks`, { method: "POST", headers: { "xi-api-key": K, "Content-Type": "application/json" }, body: JSON.stringify({ settings: { auth_type: "hmac", name: "The Zone: meeting transcripts", webhook_url: HOOK_URL } }) });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok || !d?.webhook_id) return { ok: false, status: r.status, error: JSON.stringify(d?.detail || d).slice(0, 400) };
  await setCfg("meet_webhook_id", String(d.webhook_id)); if (d.webhook_secret) await setCfg("meet_webhook_secret", String(d.webhook_secret));
  return { ok: true, made: true, webhook_id: d.webhook_id, secret_saved: !!d.webhook_secret, subscribed: await subscribe(String(d.webhook_id)) };
}

if (import.meta.main) Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const part = new URL(req.url).searchParams.get("part") || "";
    if (part === "hook") return await hook(req);
    const b: any = await req.json().catch(() => ({}));
    const zk = req.headers.get("x-zone-key") || ""; const isJob = !!zk && zk === await jobKey();
    if (part === "sweep" || part === "setup") { if (!isJob) return json({ error: "job only" }, 401); return json(part === "sweep" ? { ok: true, ...(await sweep()) } : await setup(b)); }
    let person = await personFromBearer(req); if (!person && isJob) person = String(b.person || "").toLowerCase();
    if (!person || !NAME[person]) return json({ error: "not signed in" }, 401);
    // one of HER meetings, or nothing: every read and write below goes through this
    const mine = async (cols = "*") => { if (!isId(b.id)) return null; const { data } = await sb.from(T).select(cols).eq("id", b.id).eq("person", person).maybeSingle(); return data as any; };

    if (part === "start") {
      const cal = String(b.cal || "").toLowerCase(); const title = one(b.title, 200) || "Untitled recording"; const date = isDate(b.date) ? String(b.date) : today();
      // v4: work meetings are allowed (Claire, Nov 20). The work refusal and the zone_invites title check are gone.
      if (!CALS.includes(cal)) return json({ ok: false, error: "cal must be me, fam, work or none" }, 400);
      const { count } = await sb.from(T).select("id", { count: "exact", head: true }).eq("person", person).gte("started_at", new Date(Date.now() - 86400000).toISOString());
      if ((count || 0) >= 20) return json({ ok: false, error: "That is a lot of recordings for one day. Try again tomorrow." }, 429);
      const ext = EXTS.includes(String(b.ext || "").toLowerCase()) ? String(b.ext).toLowerCase() : "webm";
      const { data: row, error } = await sb.from(T).insert({ person, date, key: keyOf(date, title), title, cal, event_id: one(b.event_id, 200) || null, status: "recording" }).select("id,key").single(); if (error || !row) return json({ ok: false, error: error?.message || "could not start" }, 500);
      const path = `${person}/${row.id}.${ext}`; await sb.from(T).update({ audio_path: path }).eq("id", row.id);
      return json({ ok: true, id: row.id, key: row.key, upload: await signedUpload(path) });
    }
    if (part === "url") { const row = await mine("id,status,audio_path"); if (!row) return json({ ok: false, error: "no such meeting" }, 404); if (!row.audio_path || !["recording", "uploaded", "failed"].includes(row.status)) return json({ ok: false, error: `nothing to upload (status ${row.status})` }, 409); return json({ ok: true, id: row.id, upload: await signedUpload(row.audio_path) }); }
    if (part === "done") {
      const row = await mine("id,status,audio_path,stt_id"); if (!row) return json({ ok: false, error: "no such meeting" }, 404);
      if (["transcribing", "writing", "ready"].includes(row.status)) return json({ ok: true, id: row.id, status: row.status, already: true });
      if (!row.audio_path) return json({ ok: false, error: "the audio is gone; record again" }, 409);
      const [dir, name] = row.audio_path.split("/"); const { data: ls } = await sb.storage.from(BUCKET).list(dir, { search: row.id, limit: 10 }); const obj: any = (ls || []).find((o: any) => o.name === name);
      if (!obj || !(Number(obj.metadata?.size) > 0)) return json({ ok: false, error: "no audio has been uploaded for this meeting yet" }, 409);
      const K = elevenKey(), hookId = await cfg("meet_webhook_id"); if (!K || !hookId) return json({ ok: false, error: "transcription is not set up" }, 503);
      const seconds = Math.max(0, Math.min(86400, Math.round(Number(b.seconds) || 0))) || null;
      const { data: claim } = await sb.from(T).update({ status: "uploaded", seconds, error: null, at: nowIso() }).eq("id", row.id).in("status", ["recording", "uploaded", "failed"]).select("id").maybeSingle(); if (!claim) return json({ ok: true, id: row.id, status: "transcribing", already: true });
      const { data: su, error: se } = await sb.storage.from(BUCKET).createSignedUrl(row.audio_path, 7200); if (se || !su?.signedUrl) return json({ ok: false, error: `download address: ${se?.message || "none"}` }, 500);
      const f = new FormData(); f.set("model_id", "scribe_v2"); f.set("source_url", su.signedUrl); f.set("diarize", "true"); f.set("tag_audio_events", "false"); f.set("timestamps_granularity", "word"); f.set("webhook", "true"); f.set("webhook_id", hookId); f.set("webhook_metadata", JSON.stringify({ id: row.id, n: await rowCode(row.id) }));
      const r = await fetch(`${XI}/v1/speech-to-text`, { method: "POST", headers: { "xi-api-key": K }, body: f }); const d: any = await r.json().catch(() => ({}));
      if (!r.ok) { const msg = `transcription was not accepted (${r.status}): ${typeof d?.detail === "string" ? d.detail : JSON.stringify(d?.detail?.message || d?.detail || d)}`.slice(0, 300); await sb.from(T).update({ status: "failed", error: msg, at: nowIso() }).eq("id", row.id); return json({ ok: false, error: msg }, 502); }
      const sttId = one(d?.transcription_id || d?.request_id, 120) || null;
      await sb.from(T).update({ stt_id: sttId }).eq("id", row.id); await sb.from(T).update({ status: "transcribing", at: nowIso() }).eq("id", row.id).eq("status", "uploaded"); // v6: the id is kept even if the webhook already moved the row on
      return json({ ok: true, id: row.id, status: "transcribing", bytes: Number(obj.metadata?.size) || null, answer_keys: Object.keys(d || {}) });
    }
    if (part === "get") {
      let q = sb.from(T).select(PUBLIC_COLS).eq("person", person);
      if (isId(b.id)) q = q.eq("id", b.id); else if (isDate(b.date) && (b.key || b.title)) q = q.eq("date", b.date).eq("key", b.key ? String(b.key) : keyOf(b.date, String(b.title))); else return json({ ok: false, error: "id, or date with key or title" }, 400);
      const { data, error } = await q.order("started_at", { ascending: false }).limit(1); if (error) return json({ ok: false, error: error.message }, 500);
      const m: any = (data || [])[0] || null; if (m) { delete m.person; m.labels = labels(Array.isArray(m.transcript) ? m.transcript : [], m.speakers || {}); }
      return json({ ok: true, meeting: m });
    }
    if (part === "list") {
      const to = isDate(b.to) ? String(b.to) : addD(today(), 1), from = isDate(b.from) ? String(b.from) : addD(to, -14);
      const { data, error } = await sb.from(T).select("id,date,key,title,cal,event_id,status,seconds,started_at,actions,notes,error").eq("person", person).gte("date", from).lte("date", to).order("started_at", { ascending: false }).limit(300); if (error) return json({ ok: false, error: error.message }, 500);
      return json({ ok: true, from, to, meetings: (data || []).map((m: any) => { const a: any[] = Array.isArray(m.actions) ? m.actions : []; return { id: m.id, date: m.date, key: m.key, title: m.title, cal: m.cal, event_id: m.event_id, status: m.status, seconds: m.seconds, started_at: m.started_at, actions: a.length, picked: a.filter((x) => x?.picked).length, tasks: a.filter((x) => x?.page_id).length, short: m.notes?.short || "", error: m.status === "failed" ? m.error : null }; }) });
    }
    if (part === "actions") {
      const row = await mine("id,actions"); if (!row) return json({ ok: false, error: "no such meeting" }, 404); const cur: any[] = Array.isArray(row.actions) ? row.actions : []; let changed = 0;
      for (const p of Array.isArray(b.actions) ? b.actions : []) { const a = cur.find((x) => x.n === Number(p?.n)); if (!a) continue; changed++;
        if (typeof p.picked === "boolean") a.picked = p.picked; if (typeof p.page_id === "string" || p.page_id === null) a.page_id = p.page_id ? one(p.page_id, 64) : null;
        if (typeof p.text === "string" && one(p.text, 240)) a.text = one(p.text, 240); if (p.due === null || isDate(p.due)) a.due = p.due; }
      if (!changed) return json({ ok: false, error: "nothing to save" }, 400);
      const { error } = await sb.from(T).update({ actions: cur, at: nowIso() }).eq("id", row.id).eq("person", person); if (error) return json({ ok: false, error: error.message }, 500);
      return json({ ok: true, saved: changed, actions: cur });
    }
    if (part === "speaker") {
      const row = await mine("id,transcript,speakers"); if (!row) return json({ ok: false, error: "no such meeting" }, 404); const sp = String(b.speaker || "");
      if (!(Array.isArray(row.transcript) ? row.transcript : []).some((s: any) => s.speaker === sp)) return json({ ok: false, error: "no such speaker" }, 400);
      const speakers = { ...(row.speakers || {}) }; const name = one(b.name, 40); if (name) speakers[sp] = name; else delete speakers[sp];
      const { error } = await sb.from(T).update({ speakers, at: nowIso() }).eq("id", row.id).eq("person", person); if (error) return json({ ok: false, error: error.message }, 500);
      return json({ ok: true, speakers, labels: labels(row.transcript, speakers) });
    }
    if (part === "notes") {
      const row = await mine("id,status,transcript"); if (!row) return json({ ok: false, error: "no such meeting" }, 404);
      if (!Array.isArray(row.transcript) || !row.transcript.length) return json({ ok: false, error: "there is no transcript to write notes from" }, 409);
      if (row.status === "writing") return json({ ok: true, id: row.id, status: "writing", already: true });
      const { data: claim } = await sb.from(T).update({ status: "writing", error: null, at: nowIso() }).eq("id", row.id).in("status", ["ready", "failed"]).select("id").maybeSingle(); if (!claim) return json({ ok: false, error: `not now (status ${row.status})` }, 409);
      later(writeNotes(row.id)); return json({ ok: true, id: row.id, status: "writing" });
    }
    if (part === "remove") {
      const row = await mine("id,audio_path,stt_id"); if (!row) return json({ ok: false, error: "no such meeting" }, 404);
      if (row.audio_path) { const { error } = await sb.storage.from(BUCKET).remove([row.audio_path]); if (error) return json({ ok: false, error: `the audio could not be deleted: ${error.message}` }, 500); }
      await dropRemote(row.stt_id); const { error } = await sb.from(T).delete().eq("id", row.id).eq("person", person); if (error) return json({ ok: false, error: error.message }, 500);
      return json({ ok: true, removed: row.id });
    }
    return json({ error: "unknown part" }, 400);
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
