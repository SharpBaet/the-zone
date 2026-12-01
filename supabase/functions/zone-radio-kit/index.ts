import * as lame from "npm:@breezystack/lamejs@1.2.7";
import { createClient } from "npm:@supabase/supabase-js@2";
import { renderOne } from "./kit.ts";
// zone-radio-kit v2 (Oct 10): renders Zone Radio's original sound kit (intro theme, transition sting, outro) and saves it
// next to the feed as kit/<part>.mp3. One part per call (?part=intro|sting|outro) to stay inside the CPU limit.
const FEED = "REDACTED_FEED_FOLDER", BUCKET = "zone-radio";
const URL_ = Deno.env.get("SUPABASE_URL")!; const sb = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
Deno.serve(async (req) => {
  const part = new URL(req.url).searchParams.get("part") || "";
  if (!["intro", "sting", "outro"].includes(part)) return new Response(JSON.stringify({ ok: false, error: "part must be intro, sting, or outro" }), { status: 400 });
  const bytes = renderOne(lame, part);
  const { error } = await sb.storage.from(BUCKET).upload(FEED + "/kit/" + part + ".mp3", bytes, { contentType: "audio/mpeg", upsert: true, cacheControl: "60" });
  return new Response(JSON.stringify({ ok: !error, part, bytes: bytes.length, error: error?.message, url: URL_ + "/storage/v1/object/public/" + BUCKET + "/" + FEED + "/kit/" + part + ".mp3" }), { headers: { "Content-Type": "application/json" } });
});
