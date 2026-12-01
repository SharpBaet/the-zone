// zone-site v1 (Oct 29): publishes the Zone app to Supabase Storage (bucket zone-app, public), replacing Netlify (paused after its usage limit).
// The bundle is a JSON of { build, files: { path: { gz (base64 gzip), sha256, bytes, type } } } made in the build chat and attached to the
// "The Zone · app files" artifact. x-zone-key required.
//   POST { url }              -> fetches the bundle from that URL and writes every file (gunzipped) to the bucket; returns what landed
//   POST { files: {...} }     -> same, with the bundle inline (for small updates)
//   POST { check: true }      -> lists what is in the bucket
import { createClient } from "npm:@supabase/supabase-js@2";
const BUCKET = "zone-app";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
async function gunzip(b64: string): Promise<Uint8Array> { const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); const ds = new DecompressionStream("gzip"); const stream = new Blob([bytes]).stream().pipeThrough(ds); return new Uint8Array(await new Response(stream).arrayBuffer()); }
async function sha256(b: Uint8Array): Promise<string> { const h = await crypto.subtle.digest("SHA-256", b); return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join(""); }
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    if (body.check) { const { data } = await sb.storage.from(BUCKET).list("", { limit: 100 }); const { data: ic } = await sb.storage.from(BUCKET).list("icons", { limit: 100 }); return json({ ok: true, files: (data || []).map((f) => `${f.name} ${f.metadata?.size ?? ""}`), icons: (ic || []).map((f) => `${f.name} ${f.metadata?.size ?? ""}`) }); }
    let bundle: any = body.files ? body : null;
    if (!bundle && body.url) { const r = await fetch(body.url, { headers: { Accept: "application/json" } }); if (!r.ok) return json({ ok: false, error: `fetch ${r.status}`, hint: await r.text().then((t) => t.slice(0, 200)) }, 502); bundle = await r.json(); }
    if (!bundle?.files) return json({ error: "no files" }, 400);
    const out: any[] = [];
    for (const [path, f] of Object.entries<any>(bundle.files)) {
      const bytes = await gunzip(f.gz); const sum = await sha256(bytes); if (f.sha256 && sum !== f.sha256) { out.push({ path, error: "checksum mismatch" }); continue; }
      const cache = path === "sw.js" || path === "index.html" || path.endsWith(".webmanifest") ? "60" : "86400";
      const { error } = await sb.storage.from(BUCKET).upload(path, bytes, { contentType: f.type || "application/octet-stream", upsert: true, cacheControl: cache });
      out.push({ path, bytes: bytes.length, ok: !error, error: error?.message });
    }
    return json({ ok: out.every((x) => x.ok), build: bundle.build, out, url: `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/${BUCKET}/index.html` });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
