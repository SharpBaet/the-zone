// zone-voice-test v5 (Nov 16; v5 round 2: mode library | add | design | create, and Eleven v4 settings; v3 finds the ElevenLabs key under any secret name with "eleven"; v2 adds newnote. g38 fails on Cloud TTS: 3.8 is only on the Gemini API for now): the blind voice test Claire asked for. Voices the same passages several ways and saves each as an MP3
// in the zone-radio bucket under a random folder (unlisted), so they can be compared side by side. It never touches a feed or the live radio.
//   POST (x-zone-key = zone_config.zone_job_key) { folder: "<random>", date?: "YYYY-MM-DD" (whose saved script to take passages from),
//         only?: ["current","g38","chirp","eleven"], eleven_voice?: "<voice id or name>", eleven_model?: "eleven_multilingual_v2" }
//   -> { ok, folder, files: [{ variant, path, seconds, bytes, error? }], eleven_voices?: [...] }
// Variants:
//   current  Gemini 3.1 Flash TTS (the live model), Aoede, today's live delivery notes (radio_style_claire; the Mindful Moment note on that passage)
//   g38      Gemini 3.8 Flash TTS, Aoede, a new note with positive words only (no "whisper", "hushed", "calm" or "soft" anywhere)
//   newnote  Gemini 3.1 Flash TTS (the live model), Aoede, the positive-words-only note (tests the prompt fix alone)
//   chirp    Chirp 3 HD Aoede (Google's fixed-voice model: no delivery note at all)
//   eleven   ElevenLabs (only when the ELEVENLABS_API_KEY secret is set)
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const BUCKET = "zone-radio";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const LIVE_MINDFUL = "Same host, calmer and a little slower, warm and grounded, no jokes. Full, clear volume; never whisper, hushed or breathy.";
const NEW_NOTE = "Morning radio host on mic in a bright studio: a clear, projected, conversational voice at a steady speaking level, warm and wry, natural talking pace. The same presence from the first word to the last.";
const RELAXED = { safetySettings: { settings: ["HARM_CATEGORY_DANGEROUS_CONTENT", "HARM_CATEGORY_HARASSMENT", "HARM_CATEGORY_HATE_SPEECH", "HARM_CATEGORY_SEXUALLY_EXPLICIT"].map((category) => ({ category, threshold: "BLOCK_NONE" })) } };
const noCues = (t: string) => t.replace(/\[(short|long) pause\]\s*/gi, "").replace(/\n{3,}/g, "\n\n").trim();

// --- MP3 helpers (same as zone-radio): drop ID3 tags and the Xing/Info frame so pieces join into one stream, and measure length
const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] } as Record<number, number[]>;
function frameLen(b: Uint8Array, i: number) { const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3; if (layer !== 1 || ver === 1) return 0; const br = (ver === 3 ? BR1 : BR2)[(b[i + 2] >> 4) & 15], sr = SR[ver]?.[(b[i + 2] >> 2) & 3]; if (!br || !sr) return 0; return Math.floor(((ver === 3 ? 144 : 72) * br * 1000) / sr) + ((b[i + 2] >> 1) & 1); }
function strip(b: Uint8Array) { let i = 0; if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) i = 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f)); while (i < b.length - 4 && !(b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0)) i++; const len = frameLen(b, i); const head = new TextDecoder("latin1").decode(b.subarray(i, i + Math.min(Math.max(len, 0), 200))); if (len > 0 && /Xing|Info|VBRI/.test(head)) i += len; return b.subarray(i); }
function seconds(b: Uint8Array) { let i = 0, s = 0; while (i < b.length - 4) { if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) { i++; continue; } const len = frameLen(b, i); if (len < 4) { i++; continue; } const ver = (b[i + 1] >> 3) & 3, sr = SR[ver][(b[i + 2] >> 2) & 3]; s += (ver === 3 ? 1152 : 576) / sr; i += len; } return s; }
const concat = (parts: Uint8Array[]) => { const o = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; };

// --- Google (same sign-in as zone-radio: the zone-tts service account)
const b64url = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
function readSA(): any { let raw = (Deno.env.get("GOOGLE_SA_JSON") || "").trim(); let v: any; for (let i = 0; i < 3; i++) { try { v = JSON.parse(raw); } catch { if (/^['"]/.test(raw)) { raw = raw.slice(1, -1); continue; } throw new Error("GOOGLE_SA_JSON is not valid JSON"); } if (typeof v === "string") { raw = v; continue; } break; } if (v?.type !== "service_account") throw new Error("GOOGLE_SA_JSON is not a service-account key"); return v; }
let TOKEN: { at: string; exp: number } | null = null;
async function googleToken(sa: any) {
  if (TOKEN && TOKEN.exp > Date.now() + 60000) return TOKEN.at;
  const now = Math.floor(Date.now() / 1000), aud = sa.token_uri || "https://oauth2.googleapis.com/token"; const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const data = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud, iat: now, exp: now + 3600 })}`;
  const pem = String(sa.private_key).replace(/\\n/g, "\n").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(data)));
  const r = await fetch(aud, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${data}.${b64url(sig)}` });
  const t = await r.json().catch(() => ({})); if (!r.ok || !t.access_token) throw new Error(`Google sign-in failed: ${t.error_description || t.error || r.status}`);
  TOKEN = { at: t.access_token, exp: Date.now() + (t.expires_in || 3600) * 1000 }; return TOKEN.at;
}
async function google(sa: any, input: Record<string, string>, voice: Record<string, string>, extra: Record<string, unknown> = {}, attempt = 1): Promise<Uint8Array> {
  const at = await googleToken(sa);
  const r = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${at}`, "x-goog-user-project": sa.project_id }, body: JSON.stringify({ input, voice: { languageCode: "en-US", ...voice }, audioConfig: { audioEncoding: "MP3", sampleRateHertz: 24000 }, ...extra }) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || !out.audioContent) { if (attempt < 3 && (r.status === 429 || r.status >= 500)) { await new Promise((res) => setTimeout(res, 3000 * attempt)); return google(sa, input, voice, extra, attempt + 1); } throw new Error(`Google TTS ${r.status}: ${out?.error?.message || "no audio"}`); }
  return Uint8Array.from(atob(out.audioContent), (c) => c.charCodeAt(0));
}
// --- ElevenLabs
async function elevenVoices(key: string) { const r = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": key } }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`ElevenLabs voices ${r.status}: ${d?.detail?.message || d?.detail || ""}`); return (d.voices || []).map((v: any) => ({ id: v.voice_id, name: v.name, labels: v.labels || {} })); }
async function eleven(key: string, voiceId: string, model: string, text: string): Promise<Uint8Array> {
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_64`, { method: "POST", headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" }, body: JSON.stringify({ text, model_id: model, voice_settings: /v4/.test(model) ? { stability: 0.5, similarity_boost: 0.75 } : { stability: 0.55, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true } }) });
  if (!r.ok) { const t = await r.text(); throw new Error(`ElevenLabs ${r.status}: ${t.slice(0, 200)}`); }
  return new Uint8Array(await r.arrayBuffer());
}

// v5 (round 2): the shared voice library, Voice Design, and Eleven v4
async function xi(key: string, path: string, init: RequestInit = {}) { const r = await fetch(`https://api.elevenlabs.io${path}`, { ...init, headers: { "xi-api-key": key, "Content-Type": "application/json", ...(init.headers || {}) } }); const t = await r.text(); let d: any; try { d = JSON.parse(t); } catch { d = t; } if (!r.ok) throw new Error(`ElevenLabs ${path.split("?")[0]} ${r.status}: ${typeof d === "string" ? d.slice(0, 200) : JSON.stringify(d?.detail || d).slice(0, 200)}`); return d; }
async function librarySearch(key: string, q: Record<string, string>) { const qs = new URLSearchParams({ page_size: "30", ...q }).toString(); const d = await xi(key, `/v1/shared-voices?${qs}`); return (d.voices || []).map((v: any) => ({ public_owner_id: v.public_owner_id, voice_id: v.voice_id, name: v.name, accent: v.accent, gender: v.gender, age: v.age, use_case: v.use_case, descriptive: v.descriptive, description: String(v.description || "").slice(0, 220), cloned_by_count: v.cloned_by_count, usage_character_count_1y: v.usage_character_count_1y, preview_url: v.preview_url })); }
async function addShared(key: string, owner: string, id: string, name: string) { const d = await xi(key, `/v1/voices/add/${owner}/${id}`, { method: "POST", body: JSON.stringify({ new_name: name }) }); return String(d.voice_id || id); }
async function design(key: string, description: string, text: string) { const d = await xi(key, `/v1/text-to-voice/design?output_format=mp3_44100_64`, { method: "POST", body: JSON.stringify({ voice_description: description, text, model_id: "eleven_multilingual_ttv_v2" }) }); return (d.previews || []).map((p: any) => ({ generated_voice_id: p.generated_voice_id, audio: p.audio_base_64 })); }
async function createFromPreview(key: string, name: string, description: string, gid: string) { const d = await xi(key, `/v1/text-to-voice`, { method: "POST", body: JSON.stringify({ voice_name: name, voice_description: description, generated_voice_id: gid }) }); return String(d.voice_id); }

Deno.serve(async (req) => {
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const folder = String(body.folder || ""); if (!/^[a-z0-9-]{16,64}$/.test(folder)) return json({ error: "folder must be 16 to 64 lowercase letters, digits or hyphens" }, 400);
    // v5 modes for round 2 (each needs the ElevenLabs key; none touches the radio)
    if (["library", "add", "design", "create"].includes(String(body.mode || ""))) {
      const names = Object.keys(Deno.env.toObject()).filter((n) => /eleven/i.test(n));
      const K = (Deno.env.get("ELEVENLABS_API_KEY") || (names[0] ? Deno.env.get(names[0]) : "") || "").trim(); if (!K) return json({ error: "no ElevenLabs key" }, 400);
      if (body.mode === "library") return json({ ok: true, voices: await librarySearch(K, body.query || {}) });
      if (body.mode === "add") return json({ ok: true, voice_id: await addShared(K, String(body.owner), String(body.voice_id), String(body.name || "Zone test voice")) });
      if (body.mode === "design") { const prev = await design(K, String(body.description), String(body.text)); const out = []; for (let i = 0; i < prev.length; i++) { const path = `${folder}/design-${i}.mp3`; await sb.storage.from(BUCKET).upload(path, Uint8Array.from(atob(prev[i].audio), (c) => c.charCodeAt(0)), { contentType: "audio/mpeg", upsert: true, cacheControl: "60" }); out.push({ generated_voice_id: prev[i].generated_voice_id, path }); } return json({ ok: true, previews: out }); }
      if (body.mode === "create") return json({ ok: true, voice_id: await createFromPreview(K, String(body.name), String(body.description), String(body.generated_voice_id)) });
    }
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? body.date : "2026-11-16";
    const { data: saved } = await sb.from("zone_radio_scripts").select("script").eq("person", "claire").eq("date", date).maybeSingle();
    if (!saved?.script) return json({ error: `no saved script for ${date}` }, 404);
    // two passages from that morning's real episode: the opening of Your day (everyday talk) and the Mindful Moment (where the whispering shows up)
    const seg = (name: string) => { const m = String(saved.script).match(new RegExp(`\\[\\[${name}\\]\\]\\s*([\\s\\S]*?)(?=\\n\\[\\[|$)`)); return m ? m[1].trim() : ""; };
    const day = seg("Your day").split(/\n\s*\n/).slice(0, 3).join("\n\n"), mindful = seg("Mindful Moment");
    if (!day || !mindful) return json({ error: "could not find Your day and Mindful Moment in that script" }, 422);
    const { data: st } = await sb.from("zone_config").select("value").eq("key", "radio_style_claire").maybeSingle(); const liveNote = String(st?.value || "").trim();
    const only: string[] = Array.isArray(body.only) && body.only.length ? body.only : ["current", "g38", "chirp", "eleven"];
    const sa = readSA();
    // v3: accept the key under any secret name containing "eleven" (ELEVENLABS_API_KEY preferred); only names are ever reported, never values
    const elevenNames = Object.keys(Deno.env.toObject()).filter((n) => /eleven/i.test(n));
    const EK = (Deno.env.get("ELEVENLABS_API_KEY") || (elevenNames[0] ? Deno.env.get(elevenNames[0]) : "") || "").trim();
    let elevenVoice = "", elevenList: any[] | undefined;
    if (only.includes("eleven") && EK) {
      elevenList = await elevenVoices(EK);
      const want = String(body.eleven_voice || "").toLowerCase();
      const pick = elevenList.find((v) => v.id.toLowerCase() === want || v.name.toLowerCase() === want) || elevenList.find((v) => /jessica|sarah|alice|matilda|lily/i.test(v.name)) || elevenList[0];
      elevenVoice = pick?.id || "";
    }
    const model38 = String(body.g38_model || "gemini-3.8-flash-tts");
    const variants: Record<string, () => Promise<{ audio: Uint8Array; label: string }>> = {
      current: async () => ({ label: "Gemini 3.1 Flash TTS · Aoede · today's delivery notes (live setup)", audio: concat([strip(await google(sa, { prompt: liveNote, text: day }, { name: "Aoede", modelName: "gemini-3.1-flash-tts-preview" }, { advancedVoiceOptions: RELAXED })), strip(await google(sa, { prompt: LIVE_MINDFUL, text: mindful }, { name: "Aoede", modelName: "gemini-3.1-flash-tts-preview" }, { advancedVoiceOptions: RELAXED }))]) }),
      g38: async () => ({ label: `Gemini 3.8 Flash TTS · Aoede · new note, positive words only (${model38})`, audio: concat([strip(await google(sa, { prompt: NEW_NOTE, text: day }, { name: "Aoede", modelName: model38 }, { advancedVoiceOptions: RELAXED })), strip(await google(sa, { prompt: NEW_NOTE, text: mindful }, { name: "Aoede", modelName: model38 }, { advancedVoiceOptions: RELAXED }))]) }),
      newnote: async () => ({ label: "Gemini 3.1 Flash TTS · Aoede · new note, positive words only (same model as live)", audio: concat([strip(await google(sa, { prompt: NEW_NOTE, text: day }, { name: "Aoede", modelName: "gemini-3.1-flash-tts-preview" }, { advancedVoiceOptions: RELAXED })), strip(await google(sa, { prompt: NEW_NOTE, text: mindful }, { name: "Aoede", modelName: "gemini-3.1-flash-tts-preview" }, { advancedVoiceOptions: RELAXED }))]) }),
      chirp: async () => ({ label: "Chirp 3 HD · Aoede · no delivery note (Google's fixed-voice model)", audio: concat([strip(await google(sa, { text: noCues(day) }, { name: "en-US-Chirp3-HD-Aoede" })), strip(await google(sa, { text: noCues(mindful) }, { name: "en-US-Chirp3-HD-Aoede" }))]) }),
      eleven: async () => { if (!EK) throw new Error("not run: the ELEVENLABS_API_KEY secret is not set"); const m = String(body.eleven_model || "eleven_multilingual_v2"); const name = elevenList?.find((v) => v.id === elevenVoice)?.name || elevenVoice; return { label: `ElevenLabs · ${name} · ${m}`, audio: concat([strip(await eleven(EK, elevenVoice, m, noCues(day))), strip(await eleven(EK, elevenVoice, m, noCues(mindful)))]) }; },
    };
    const files = await Promise.all(only.filter((v) => variants[v]).map(async (v) => {
      try { const { audio, label } = await variants[v](); const path = `${folder}/${v}.mp3`;
        const { error } = await sb.storage.from(BUCKET).upload(path, audio, { contentType: "audio/mpeg", upsert: true, cacheControl: "60" }); if (error) throw new Error(`storage: ${error.message}`);
        return { variant: v, label, path, seconds: Math.round(seconds(audio)), bytes: audio.length };
      } catch (e) { return { variant: v, error: String((e as Error).message || e) }; }
    }));
    return json({ ok: true, folder, date, chars: { day: day.length, mindful: mindful.length }, files, eleven_voices: elevenList?.slice(0, 40), eleven_secret_names: elevenNames });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
