// zone-route v2 (Nov 20; v1 Nov 3): routes mail into projects. Reads today's triaged mail (zone_inbox raw, the same text the morning triage read) and,
// for every rule in zone_config mail_routes [{ person, from, project, area }], creates a Note on that person's List for each matching
// message: Name = subject (or "Mail from …"), Kind Note, Area, Project, Source Inbox, Steps = "✉️ <gmail link>" so the project page can show
// "open the email". Each message is routed once (zone_config routed_mail keeps the ids). The mail body is not copied.
//   POST (x-zone-key) {}  -> { ok, routed: [{ person, project, subject }], skipped }
import { createClient } from "npm:@supabase/supabase-js@2";
const LISTS: Record<string, string> = { claire: "5cb2de36bcc44b5c805e17857a584a26", victoria: "96aded526f124090be036f2c40f48c75" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim(); const NH = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
    // v2 (Nov 20, Us projects): the rules come from active projects (zone_projects feeds.mail [{ from, area? }]); the note goes on the project owner's List under feeds.list_project.
    // The old zone_config mail_routes key is read only if that query fails. A sender is matched as plain text, any letter case (it was a regular expression in v1).
    let routes: any[] = []; const { data: ps, error: pe } = await sb.from("zone_projects").select("name,owner,feeds").eq("status", "active");
    if (!pe) { for (const p of ps || []) for (const m of (p.feeds?.mail || [])) if (m?.from) routes.push({ person: p.owner, from: String(m.from), project: p.feeds?.list_project || p.name, area: m.area || "Personal" }); }
    else { const { data: rr } = await sb.from("zone_config").select("value").eq("key", "mail_routes").maybeSingle(); try { routes = JSON.parse(rr?.value || "[]"); } catch { routes = []; } }
    if (!routes.length) return json({ ok: true, routed: [], skipped: "no routes" });
    const { data: dr } = await sb.from("zone_config").select("value").eq("key", "routed_mail").maybeSingle(); let done: string[] = []; try { done = JSON.parse(dr?.value || "[]"); } catch { done = []; }
    const { data: rows } = await sb.from("zone_inbox").select("raw,account,run_date").neq("account", "_triage").order("created_at", { ascending: false }).limit(8);
    const routed: any[] = [];
    for (const r of rows || []) { const raw = typeof r.raw === "string" ? r.raw : JSON.stringify(r.raw || "");
      for (const block of raw.split(/\n(?=ACCOUNT:)/)) { const id = (block.match(/\| ID:\s*([0-9a-f]+)\s*\|/i) || [])[1]; if (!id || done.includes(id)) continue; const from = (block.match(/FROM:\s*([^|]+)\|/) || [])[1]?.trim() || ""; const subject = (block.match(/SUBJECT:\s*([^|]+)\|/) || [])[1]?.trim() || "";
        for (const rule of routes) { if (!rule?.from || !from.toLowerCase().includes(String(rule.from).toLowerCase())) continue; const person = String(rule.person || "claire").toLowerCase(); const db = LISTS[person]; if (!db) continue;
          const name = (subject || `Mail from ${from.replace(/<[^>]+>/, "").trim()}`).slice(0, 120); const link = `https://mail.google.com/mail/u/${r.account}@gmail.com/#all/${id}`;
          const props: any = { Name: { title: [{ text: { content: name } }] }, Kind: { select: { name: "Note" } }, Area: { select: { name: rule.area || "Personal" } }, Status: { select: { name: "Open" } }, Source: { select: { name: "Inbox" } }, Project: { rich_text: [{ text: { content: String(rule.project).slice(0, 60) } }] }, Steps: { rich_text: [{ text: { content: `✉️ ${link}` } }] } };
          const w = await fetch("https://api.notion.com/v1/pages", { method: "POST", headers: NH, body: JSON.stringify({ parent: { database_id: db }, properties: props }) });
          if (w.ok) { done.push(id); routed.push({ person, project: rule.project, subject: name }); } else routed.push({ person, project: rule.project, subject: name, error: w.status }); break; } } }
    if (routed.length) await sb.from("zone_config").upsert({ key: "routed_mail", value: JSON.stringify(done.slice(-500)) }, { onConflict: "key" });
    return json({ ok: true, routed });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
