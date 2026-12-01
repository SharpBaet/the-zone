// zone-voice v2 (Oct 26; v1 earlier today): voice samples for choosing Zone Radio's host. Gemini TTS (Google Cloud Text-to-Speech as the zone-tts
// service account) or, with engine: "openai", the OpenAI gpt-4o-mini-tts voices that zone-radio keeps as its backup. One short passage per
// voice, saved under samples/ in Claire's feed folder (the folder name stays server-side).
//   POST (x-zone-key) { voices: [...], engine?: "gemini"|"openai", text?, style?, model?, tag? } -> { samples: [{voice, url, seconds}], errors }
//   POST (x-zone-key) { probe: true } -> sample rate / version of intro, sting, outro and a fresh voice clip
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const BUCKET = "zone-radio"; const FEED = "REDACTED_FEED_FOLDER";
const MODEL = Deno.env.get("ZONE_TTS_MODEL") ?? "gemini-3.1-flash-tts-preview";
const STYLE = "Claire's funny, candid best friend hosting her morning show: dry, quick, warm, a little sardonic. Lively conversational pace. Full, clear volume; never whisper.";
const TEXT = "Morning. It's Monday, 72 and clear, and your first meeting is at nine, so you've got a real window before that. The Saints played Sunday; I'm not telling you what happened. Now, today's reading, from Recovery Dharma: we come to this practice because we've suffered, and we're looking for a way to stop. That's the whole pitch, honestly. Okay. Go drink some water.";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const b64url = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
function readSA(): any { let raw = (Deno.env.get("GOOGLE_SA_JSON") || "").trim(); if (!raw) throw new Error("GOOGLE_SA_JSON is not set"); let v: any; for (let i = 0; i < 3; i++) { try { v = JSON.parse(raw); } catch { if (/^['"]/.test(raw)) { raw = raw.slice(1, -1); continue; } throw new Error("GOOGLE_SA_JSON is not valid JSON"); } if (typeof v === "string") { raw = v; continue; } break; } return v; }
async function googleToken(sa: any): Promise<string> {
  const now = Math.floor(Date.now() / 1000), aud = sa.token_uri || "https://oauth2.googleapis.com/token";
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const data = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud, iat: now, exp: now + 3600 })}`;
  const pem = String(sa.private_key).replace(/\\n/g, "\n").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(data)));
  const r = await fetch(aud, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${data}.${b64url(sig)}` });
  const t = await r.json().catch(() => ({})); if (!r.ok || !t.access_token) throw new Error(`Google sign-in failed: ${t.error_description || t.error || r.status}`); return t.access_token;
}
async function ttsGemini(sa: any, at: string, text: string, prompt: string, voice: string, model: string): Promise<Uint8Array> {
  const r = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${at}`, "x-goog-user-project": sa.project_id },
    body: JSON.stringify({ input: { prompt, text }, voice: { languageCode: "en-US", name: voice, modelName: model }, audioConfig: { audioEncoding: "MP3", sampleRateHertz: 24000 } }) });
  const out = await r.json().catch(() => ({})); if (!r.ok || !out.audioContent) throw new Error(`Google TTS ${r.status}: ${out?.error?.message || "no audio"}`);
  return Uint8Array.from(atob(out.audioContent), (c) => c.charCodeAt(0));
}
async function ttsOpenAI(text: string, instructions: string, voice: string): Promise<Uint8Array> {
  const key = Deno.env.get("OPENAI_API_KEY") ?? Deno.env.get("OpenAI_api_key"); if (!key) throw new Error("OPENAI_API_KEY secret is not set");
  const r = await fetch("https://api.openai.com/v1/audio/speech", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: "gpt-4o-mini-tts", voice, input: text, instructions, response_format: "mp3" }) });
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return new Uint8Array(await r.arrayBuffer());
}
const SR: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
function probe(b: Uint8Array) { let i = 0; if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) i = 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f));
  const rates: Record<string, number> = {}; let frames = 0, secs = 0;
  while (i < b.length - 4) { if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) { i++; continue; } const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3, bri = (b[i + 2] >> 4) & 15, sri = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1; const br = (ver === 3 ? BR1 : BR2)[bri], sr = SR[ver]?.[sri]; if (layer !== 1 || ver === 1 || !br || !sr) { i++; continue; } const len = Math.floor(((ver === 3 ? 144 : 72) * br * 1000) / sr) + pad; if (len < 4) { i++; continue; } const k = `${ver === 3 ? "MPEG1" : "MPEG2"} ${sr}Hz ${br}kbps`; rates[k] = (rates[k] || 0) + 1; frames++; secs += (ver === 3 ? 1152 : 576) / sr; i += len; }
  return { bytes: b.length, frames, seconds: Math.round(secs * 10) / 10, rates }; }
Deno.serve(async (req) => {
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({})); const engine = body.engine === "openai" ? "openai" : "gemini";
    const text = String(body.text || TEXT), style = String(body.style || STYLE), model = String(body.model || MODEL), tag = body.tag ? `-${String(body.tag).replace(/[^a-z0-9]/gi, "").toLowerCase()}` : "";
    let sa: any = null, at = ""; if (engine === "gemini" || body.probe) { sa = readSA(); at = await googleToken(sa); }
    if (body.probe) { const out: any = {}; for (const part of ["intro", "sting", "outro"]) { const { data } = await sb.storage.from(BUCKET).download(`${FEED}/kit/${part}.mp3`); out[part] = data ? probe(new Uint8Array(await data.arrayBuffer())) : null; }
      try { out.voice = probe(await ttsGemini(sa, at, "Morning. It is Monday and the coffee is on.", STYLE, body.voice || "Aoede", model)); } catch (e) { out.voice = String((e as Error).message).slice(0, 120); } return json({ ok: true, ...out }); }
    const voices: string[] = Array.isArray(body.voices) ? body.voices.slice(0, 12) : ["Kore"];
    const samples: any[] = [], errors: any[] = [];
    for (const v of voices) { try { const mp3 = engine === "openai" ? await ttsOpenAI(text, style, v) : await ttsGemini(sa, at, text, style, v, model); const p = `samples/voice-${engine === "openai" ? "oa-" : ""}${v.toLowerCase()}${tag}.mp3`; const { error } = await sb.storage.from(BUCKET).upload(`${FEED}/${p}`, mp3, { contentType: "audio/mpeg", upsert: true, cacheControl: "60" }); if (error) throw new Error(error.message); samples.push({ voice: v, url: `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/${BUCKET}/${FEED}/${p}`, seconds: probe(mp3).seconds }); } catch (e) { errors.push({ voice: v, error: String((e as Error).message || e).slice(0, 200) }); } }
    return json({ ok: true, engine, samples, errors });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
