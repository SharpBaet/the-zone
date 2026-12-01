// zone-kit v1 (Sun Nov 22, 2026; "Zone Radio music refresh" chat): helper for the Zone Radio sound kit. Sibling of zone-kit44 (left as is).
// Every call: POST with header x-zone-key = zone_config.zone_job_key. Nothing calls it on a schedule.
//   { action: "gen", kind: "music" | "sfx", name, prompt, ms, model? }  → ElevenLabs music (or sound effects) into kitlab/raw/<name>.mp3
//   { action: "put", path, b64 }  → path must be kit/ or kit44/ intro|sting|outro.mp3, or kitlab/<...>.mp3
//   { action: "backup" }          → server-side copy kit/* → kit-old/*, kit44/* → kit44-old/* (refuses if a backup already exists)
// All files live in Claire's feed folder (the sound kit is shared; zone-radio reads it from there).
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const FEED = "REDACTED_FEED_FOLDER";
const BUCKET = "zone-radio";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
function elevenKey(): string { const names = Object.keys(Deno.env.toObject()).filter((n) => /eleven/i.test(n)); return (Deno.env.get("ELEVENLABS_API_KEY") || (names[0] ? Deno.env.get(names[0]) : "") || "").trim(); }
const PARTS = ["intro", "sting", "outro"];

async function upload(path: string, bytes: Uint8Array) {
  const { error } = await sb.storage.from(BUCKET).upload(`${FEED}/${path}`, bytes, { contentType: "audio/mpeg", upsert: true, cacheControl: "60" });
  if (error) throw new Error(error.message);
}

Deno.serve(async (req) => {
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const action = String(body.action || "");

    if (action === "gen") {
      const key = elevenKey(); if (!key) return json({ error: "no ElevenLabs key" }, 500);
      const name = String(body.name || "");
      if (!/^[a-z0-9-]{1,48}$/.test(name)) return json({ error: "name must be a-z 0-9 -" }, 400);
      const prompt = String(body.prompt || "").slice(0, 4000);
      const ms = Math.round(Number(body.ms) || 0);
      if (!prompt) return json({ error: "prompt needed" }, 400);
      let r: Response;
      const t0 = Date.now();
      if (body.kind === "sfx") {
        const secs = Math.min(30, Math.max(0.5, ms / 1000 || 2));
        r = await fetch("https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128", {
          method: "POST", headers: { "xi-api-key": key, "Content-Type": "application/json" },
          body: JSON.stringify({ text: prompt, duration_seconds: secs, prompt_influence: 0.6 }),
        });
      } else {
        const model = ["music_v1", "music_v2", "music_v2_5"].includes(body.model) ? body.model : "music_v2_5";
        r = await fetch("https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128", {
          method: "POST", headers: { "xi-api-key": key, "Content-Type": "application/json" },
          body: JSON.stringify({ prompt, music_length_ms: Math.min(60000, Math.max(3000, ms || 10000)), model_id: model, force_instrumental: true }),
        });
      }
      if (!r.ok) return json({ error: `ElevenLabs ${r.status}: ${(await r.text()).slice(0, 400)}` }, 502);
      const bytes = new Uint8Array(await r.arrayBuffer());
      const path = `kitlab/raw/${name}.mp3`;
      await upload(path, bytes);
      return json({ ok: true, path, bytes: bytes.length, ms: Date.now() - t0, song_id: r.headers.get("song-id") });
    }

    if (action === "put") {
      const path = String(body.path || "");
      if (!/^(kit|kit44)\/(intro|sting|outro)\.mp3$/.test(path) && !/^kitlab\/[a-z0-9\-\/]{1,80}\.mp3$/.test(path)) return json({ error: "path not allowed" }, 400);
      const bytes = Uint8Array.from(atob(String(body.b64 || "")), (c) => c.charCodeAt(0));
      if (bytes.length < 1000 || bytes.length > 3_000_000) return json({ error: "bad size" }, 400);
      await upload(path, bytes);
      return json({ ok: true, path, bytes: bytes.length });
    }

    if (action === "backup") {
      const done: string[] = [];
      for (const [from, to] of [["kit", "kit-old"], ["kit44", "kit44-old"]]) {
        const { data: have } = await sb.storage.from(BUCKET).list(`${FEED}/${to}`);
        if (have && have.some((f) => PARTS.some((p) => f.name === `${p}.mp3`))) return json({ error: `${to}/ already holds a backup; not overwriting`, done }, 409);
        for (const p of PARTS) {
          const { error } = await sb.storage.from(BUCKET).copy(`${FEED}/${from}/${p}.mp3`, `${FEED}/${to}/${p}.mp3`);
          if (error) return json({ error: `${from}/${p}: ${error.message}`, done }, 500);
          done.push(`${to}/${p}.mp3`);
        }
      }
      return json({ ok: true, done });
    }

    return json({ error: "action must be gen, put or backup" }, 400);
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
