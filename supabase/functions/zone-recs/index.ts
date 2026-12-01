// zone-recs v1 (Oct 21): what the brief has already recommended, so it never repeats itself.
//   POST { person: "victoria" | "claire", days?: 21 }   header x-zone-key = zone_config.zone_job_key
// -> plain text (one past recommendation per line, newest first), or "none". Plain text so Make keeps it a string.
// Victoria: the 🍿 buzz line at the end of each day's World field. Claire: the ✨ Try this line in Episodes and any 🍿 line in World.
import { createClient } from "npm:@supabase/supabase-js@2";
const DB: Record<string, string> = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699" };
const TZ = "America/Chicago";
const out = (t: string, s = 200) => new Response(t, { status: s, headers: { "Content-Type": "text/plain; charset=utf-8" } });
const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("");
Deno.serve(async (req) => {
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!data?.value || req.headers.get("x-zone-key") !== data.value) return out("not allowed", 401);
    const body: any = await req.json().catch(() => ({}));
    const person = String(body?.person || "victoria").toLowerCase(); const db = DB[person]; if (!db) return out("none");
    const days = Math.min(60, Math.max(3, Number(body?.days) || 21));
    const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    const from = new Date(Date.parse(today + "T12:00:00Z") - days * 864e5).toISOString().slice(0, 10);
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    const r = await fetch(`https://api.notion.com/v1/databases/${db}/query`, { method: "POST", headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
      body: JSON.stringify({ filter: { and: [{ property: "Date", date: { on_or_after: from } }, { property: "Date", date: { before: today } }] }, sorts: [{ property: "Date", direction: "descending" }], page_size: 60 }) });
    if (!r.ok) return out("none");
    const j = await r.json(); const lines: string[] = []; const seen = new Set<string>();
    for (const row of j.results || []) {
      const d = row.properties?.Date?.date?.start || "";
      for (const f of ["World", "Episodes", "Woo"]) for (const l of txt(row.properties?.[f]).split(/\n+/)) {
        const s = l.trim(); if (!/^(🍿|✨)/u.test(s)) continue;
        const k = s.toLowerCase().replace(/[^a-z0-9 ]/g, "").slice(0, 60); if (seen.has(k)) continue; seen.add(k);
        lines.push(`${d} · ${s.slice(0, 220)}`);
      }
    }
    return out(lines.length ? lines.join("\n") : "none");
  } catch { return out("none"); }
});
