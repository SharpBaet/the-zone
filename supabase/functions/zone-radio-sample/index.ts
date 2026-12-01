import { createClient } from "npm:@supabase/supabase-js@2";
// zone-radio-sample v4 (Oct 12): auditions for Zone Radio's sound. Gemini TTS via Google Cloud Text-to-Speech (MP3 out),
// signing in as the zone-tts service account (secret GOOGLE_SA_JSON). Test tool only; not part of the daily pipeline.
// POST { diagnose: true }                       safe facts about the secret (never the key itself)
// POST { name, prompt, text, voice?, speakers?, advanced? } one clip (advanced = advancedVoiceOptions passed through, e.g. safety settings)
// POST { name, prompt, voice, segments: [..] }  a mini-episode: intro, segment, sting, segment, ..., outro (kit from zone-radio-kit)
// POST { name, prompt, text, trials: n, advanced? } run the same clip n times and report how many were blocked (no audio saved)
const FEED = "REDACTED_FEED_FOLDER";
const BUCKET = "zone-radio";
const URL_ = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const b64url = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };

function readSA(): { sa?: any; problem?: string } {
  let raw = Deno.env.get("GOOGLE_SA_JSON");
  if (!raw) return { problem: "no secret named GOOGLE_SA_JSON was found" };
  raw = raw.trim();
  let v: any;
  for (let i = 0; i < 3; i++) { try { v = JSON.parse(raw); } catch { if (/^['"]/.test(raw)) { raw = raw.slice(1, -1); continue; } return { problem: `the secret exists (${raw.length} characters) but is not valid JSON; it should start with { and end with }` }; } if (typeof v === "string") { raw = v; continue; } break; }
  if (!v || typeof v !== "object") return { problem: "the secret is not a JSON object" };
  if (v.type !== "service_account") return { problem: `the JSON is not a service-account key file (type is ${JSON.stringify(v.type ?? null)})` };
  if (!v.private_key || !String(v.private_key).includes("PRIVATE KEY")) return { problem: "the file is missing its private_key" };
  if (!/gserviceaccount\.com$/.test(String(v.client_email || ""))) return { problem: "the file is missing a service-account client_email" };
  return { sa: v };
}
let TOKEN: { at: string; exp: number } | null = null;
async function accessToken(sa: any): Promise<string> {
  if (TOKEN && TOKEN.exp > Date.now() + 60000) return TOKEN.at;
  const now = Math.floor(Date.now() / 1000), aud = sa.token_uri || "https://oauth2.googleapis.com/token";
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const data = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud, iat: now, exp: now + 3600 })}`;
  const pem = String(sa.private_key).replace(/\\n/g, "\n").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(data)));
  const r = await fetch(aud, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${data}.${b64url(sig)}` });
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) throw new Error(`Google sign-in failed: ${t.error_description || t.error || r.status}`);
  TOKEN = { at: t.access_token, exp: Date.now() + (t.expires_in || 3600) * 1000 };
  return TOKEN.at;
}
async function ttsRaw(sa: any, b: any, text: string): Promise<{ ok: boolean; status: number; error?: string; audio?: string }> {
  const at = await accessToken(sa);
  const voice: Record<string, unknown> = { languageCode: "en-US", modelName: b.model || "gemini-3.1-flash-tts-preview" };
  if (Array.isArray(b.speakers) && b.speakers.length) voice.multiSpeakerVoiceConfig = { speakerVoiceConfigs: b.speakers.map((s: any) => ({ speakerAlias: s.alias, speakerId: s.voice })) };
  else voice.name = b.voice || "Aoede";
  const body: Record<string, unknown> = { input: { prompt: String(b.prompt || ""), text }, voice, audioConfig: { audioEncoding: "MP3", sampleRateHertz: 24000 } };
  if (b.advanced && typeof b.advanced === "object") body.advancedVoiceOptions = b.advanced;
  const r = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${at}`, "x-goog-user-project": sa.project_id }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || !out.audioContent) return { ok: false, status: r.status, error: out?.error?.message || JSON.stringify(out).slice(0, 300) };
  return { ok: true, status: r.status, audio: out.audioContent };
}
async function tts(sa: any, b: any, text: string): Promise<Uint8Array> {
  const r = await ttsRaw(sa, b, text);
  if (!r.ok || !r.audio) throw new Error(`Google TTS ${r.status}: ${r.error}`);
  return Uint8Array.from(atob(r.audio), (c) => c.charCodeAt(0));
}
const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SR: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
function frameLen(b: Uint8Array, i: number): number { const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3; if (layer !== 1 || ver === 1) return 0; const bri = (b[i + 2] >> 4) & 15, sri = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1; const br = (ver === 3 ? BR1 : BR2)[bri], sr = SR[ver]?.[sri]; if (!br || !sr) return 0; return Math.floor(((ver === 3 ? 144 : 72) * br * 1000) / sr) + pad; }
function hasTag(b: Uint8Array, s: number, e: number, tag: string) { outer: for (let i = s; i < e - tag.length; i++) { for (let k = 0; k < tag.length; k++) if (b[i + k] !== tag.charCodeAt(k)) continue outer; return true; } return false; }
function strip(b: Uint8Array): Uint8Array { let i = 0; if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) i = 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f)); while (i < b.length - 4 && !(b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0)) i++; const len = frameLen(b, i); if (len > 0 && (hasTag(b, i, i + Math.min(len, 200), "Xing") || hasTag(b, i, i + Math.min(len, 200), "Info") || hasTag(b, i, i + Math.min(len, 200), "VBRI"))) i += len; let end = b.length; if (end > 128 && b[end - 128] === 0x54 && b[end - 127] === 0x41 && b[end - 126] === 0x47) end -= 128; return b.subarray(i, end); }
async function kit(part: string): Promise<Uint8Array> { const { data, error } = await sb.storage.from(BUCKET).download(`${FEED}/kit/${part}.mp3`); if (error || !data) throw new Error(`kit ${part} missing`); return new Uint8Array(await data.arrayBuffer()); }
async function save(name: string, mp3: Uint8Array) { const path = `${FEED}/samples/${name}.mp3`; const { error } = await sb.storage.from(BUCKET).upload(path, mp3, { contentType: "audio/mpeg", upsert: true, cacheControl: "60" }); if (error) throw new Error(`storage: ${error.message}`); return `${URL_}/storage/v1/object/public/${BUCKET}/${path}`; }

Deno.serve(async (req) => {
  try {
    const b = await req.json().catch(() => ({}));
    const { sa, problem } = readSA();
    if (b.diagnose) { if (!sa) return json({ ok: false, problem }); let signin = "ok"; try { await accessToken(sa); } catch (e) { signin = String((e as Error).message); } return json({ ok: signin === "ok", secret: "valid service-account file", project: sa.project_id, account: String(sa.client_email).replace(/@.*/, "@…"), signin }); }
    if (!sa) return json({ ok: false, problem }, 500);
    const name = String(b.name || "sample").replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "sample";
    const t0 = Date.now();
    if (Number(b.trials) > 0) {
      const n = Math.min(Number(b.trials), 6);
      const results = await Promise.all(Array.from({ length: n }, () => ttsRaw(sa, b, String(b.text || ""))));
      const blocked = results.filter((r) => !r.ok).length;
      return json({ ok: true, trials: n, passed: n - blocked, blocked, errors: [...new Set(results.filter((r) => !r.ok).map((r) => `${r.status}: ${String(r.error).slice(0, 160)}`))], seconds: Math.round((Date.now() - t0) / 1000) });
    }
    if (Array.isArray(b.segments) && b.segments.length) {
      const [voices, intro, sting, outro] = await Promise.all([Promise.all(b.segments.map((s: string) => tts(sa, b, s))), kit("intro"), kit("sting"), kit("outro")]);
      const parts: Uint8Array[] = [strip(intro)];
      voices.forEach((v, i) => { parts.push(strip(v)); if (i < voices.length - 1) parts.push(strip(sting)); });
      parts.push(strip(outro));
      const mp3 = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { mp3.set(p, o); o += p.length; }
      return json({ ok: true, bytes: mp3.length, seconds_to_make: Math.round((Date.now() - t0) / 1000), url: await save(name, mp3) });
    }
    const mp3 = await tts(sa, b, String(b.text || ""));
    return json({ ok: true, bytes: mp3.length, seconds_to_make: Math.round((Date.now() - t0) / 1000), url: await save(name, mp3) });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
