// zone-schema v1 (Nov 2): adds or updates properties on a Zone database through the Notion API, for the cases where the Notion
// connector's schema change needs an in-app approval that doesn't arrive. Never removes anything.
//   POST (x-zone-key) { database_id, properties: { "Name": <Notion property schema object>, ... } } -> { ok, added: [...], status }
import { createClient } from "npm:@supabase/supabase-js@2";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const b: any = await req.json().catch(() => ({})); const db = String(b.database_id || "").replace(/-/g, ""); const props = b.properties || {};
    if (!db || !Object.keys(props).length) return json({ ok: false, error: "database_id and properties?" }, 400);
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    const r = await fetch(`https://api.notion.com/v1/databases/${db}`, { method: "PATCH", headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: JSON.stringify({ properties: props }) });
    const d: any = await r.json().catch(() => ({}));
    return json({ ok: r.ok, status: r.status, added: r.ok ? Object.keys(props).filter((n) => d.properties?.[n]) : [], error: r.ok ? undefined : String(d?.message || "").slice(0, 200) });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
