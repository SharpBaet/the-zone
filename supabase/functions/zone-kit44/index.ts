// zone-kit44 v1 (Sat Nov 21, 2026; "Zone Radio voice round 2" chat): one-job helper that puts a 44.1 kHz copy of the Zone Radio sound kit
// into storage for the ElevenLabs host (zone-radio v28). POST (x-zone-key = zone_config.zone_job_key) { path: "kit44/<name>.mp3", b64 }.
// It writes only to Claire's feed folder under kit44/. Nothing calls it on a schedule; it can be deleted once the kit is in place.
import { createClient } from "npm:@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const FEED = "REDACTED_FEED_FOLDER";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
Deno.serve(async (req) => {
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const path = String(body.path || "");
    if (!/^kit44\/(intro|sting|outro)\.mp3$/.test(path)) return json({ error: "path must be kit44/intro|sting|outro.mp3" }, 400);
    const bytes = Uint8Array.from(atob(String(body.b64 || "")), (c) => c.charCodeAt(0));
    if (bytes.length < 1000 || bytes.length > 2_000_000) return json({ error: "bad size" }, 400);
    const { error } = await sb.storage.from("zone-radio").upload(`${FEED}/${path}`, bytes, { contentType: "audio/mpeg", upsert: true, cacheControl: "3600" });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, path, bytes: bytes.length });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
