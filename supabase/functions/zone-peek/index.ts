// zone-peek (Oct 25, throwaway): fetch an EPUB, list its files, return a snippet of one. x-zone-key. Delete after use.
import { createClient } from "npm:@supabase/supabase-js@2";
import { unzipSync, strFromU8 } from "npm:fflate@0.8.2";
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
  if (!k?.value || req.headers.get("x-zone-key") !== k.value) return new Response("no", { status: 401 });
  const b: any = await req.json().catch(() => ({}));
  const r = await fetch(b.url, { redirect: "follow" }); const buf = new Uint8Array(await r.arrayBuffer());
  const z = unzipSync(buf); const names = Object.keys(z);
  const f = b.file && z[b.file] ? strFromU8(z[b.file]) : "";
  return new Response(JSON.stringify({ files: names.slice(0, 80), snippet: f.slice(b.from || 0, (b.from || 0) + (b.len || 2500)) }), { headers: { "Content-Type": "application/json" } });
});
