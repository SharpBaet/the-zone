// zone-draft v2 (Nov 2: ?part=save puts a reply into the account's Gmail Drafts through Make's Inbox actions scenario 6712542 — a
// "draft" request on the same webhook as mark read / trash; the draft is addressed to the sender with "Re: <subject>". It is never sent.
// v1 Nov 2): the agent's first job — a reply drafted in the person's voice, for them to read, fix and send themselves.
//   POST (x-zone-key, or Authorization: Bearer <user session>)
//     ?part=draft (default) { person: claire|victoria, kind: "email"|"text", account?: "cwsharp01", id?: "<gmail message id>", text?: "<a pasted thread>", instructions?: "..." }
//        -> { ok, reply, note, from, subject, model, ms }
//     ?part=save { account, id?, reply, to?, subject? } -> { ok, queued, to, subject }  (to / subject come from the triaged email when not given)
// With account + id it finds the message in zone_inbox (the raw mail the morning triage read, last 3 days) and cleans it: HTML stripped,
// the "H e l l o" letter-spacing artifact some bodies arrive with collapsed, quoted history kept. With text it drafts from that (the
// Shortcut's share-sheet path for texts). A Zone Settings row named "Voice" (Claire's settings) becomes VOICE GUIDE when present.
import { createClient } from "npm:@supabase/supabase-js@2";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const SETTINGS: Record<string, string> = { claire: "0dedda3c14784c82a33fe1c886e10acc" };
const ACCOUNTS = new Set(["cwsharp01", "claireweber3"]);
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-zone-key, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...CORS } });
const TOOL = { name: "draft_reply", description: "The drafted reply.", input_schema: { type: "object", properties: { reply: { type: "string" }, note: { type: "string" } }, required: ["reply", "note"] } };
const ent: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const esc = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function cleanBody(s: string) {
  let t = String(s || "");
  if ((t.match(/(?:\S )/g) || []).length > t.length / 4) t = t.replace(/(\S) (?=\S)/g, "$1").replace(/  +/g, " "); // letter-spaced artifact
  t = t.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>|<\/li>/gi, "\n").replace(/<[^>]+>/g, " ");
  t = t.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ent[m] || m).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  return t.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
async function findMail(sb: any, acct: string, id: string) {
  const { data: rows } = await sb.from("zone_inbox").select("raw,account,run_date").neq("account", "_triage").order("created_at", { ascending: false }).limit(12);
  for (const r of rows || []) { if (acct && r.account !== acct) continue; const raw = typeof r.raw === "string" ? r.raw : JSON.stringify(r.raw || ""); const i = raw.indexOf(`| ID: ${id} |`); if (i < 0) continue;
    const start = raw.lastIndexOf("ACCOUNT:", i); const next = raw.indexOf("\nACCOUNT:", i); const block = raw.slice(start, next < 0 ? undefined : next);
    const from = (block.match(/FROM:\s*([^|]+)\|/) || [])[1]?.trim() || ""; const subject = (block.match(/SUBJECT:\s*([^|]+)\|/) || [])[1]?.trim() || "";
    return { from, subject, body: cleanBody(block.split("BODY:")[1] || block) }; }
  return null;
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const t0 = Date.now(); const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    let allowed = !!KEY && req.headers.get("x-zone-key") === KEY;
    if (!allowed) { const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (jwt) { const { data: u } = await sb.auth.getUser(jwt); allowed = !!u?.user; } }
    if (!allowed) return json({ error: "not allowed" }, 401);
    const part = new URL(req.url).searchParams.get("part") || "draft"; const b: any = await req.json().catch(() => ({}));
    if (part === "save") { // v2
      const acct = String(b.account || "").trim(); if (!ACCOUNTS.has(acct)) return json({ ok: false, error: "account?" }, 400);
      const reply = String(b.reply || "").trim(); if (!reply) return json({ ok: false, error: "reply?" }, 400);
      let to = String(b.to || "").trim(), subject = String(b.subject || "").trim();
      if ((!to || !subject) && b.id) { const m = await findMail(sb, acct, String(b.id)); if (m) { if (!to) to = (m.from.match(/<([^>]+)>/) || [, m.from])[1].trim(); if (!subject) subject = m.subject; } }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return json({ ok: false, error: "no reply address; open it in Gmail" }, 404);
      subject = /^re:/i.test(subject) ? subject : `Re: ${subject || ""}`.trim();
      const html = esc(reply).replace(/\n/g, "<br>");
      const { data: h } = await sb.from("zone_config").select("value").eq("key", "mail_hook_url").maybeSingle(); if (!h?.value) return json({ ok: false, error: "no mail hook" }, 500);
      const r = await fetch(h.value, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ todo: [{ account: acct, action: "draft", id: String(b.id || ""), to, subject: subject.slice(0, 200), html }] }) });
      return json({ ok: r.ok, queued: r.ok, to, subject, status: r.status });
    }
    const person = String(b.person || "claire").toLowerCase() === "victoria" ? "victoria" : "claire";
    const kind = String(b.kind || "email").toLowerCase() === "text" ? "text" : "email"; const instructions = String(b.instructions || "").trim().slice(0, 800);
    let thread = String(b.text || "").trim(); let from = "", subject = "";
    if (!thread && b.id) { const m = await findMail(sb, String(b.account || "").trim(), String(b.id).trim()); if (!m) return json({ ok: false, error: "that email isn't in the last three days of triage; paste it instead" }, 404); from = m.from; subject = m.subject; thread = `From: ${from}\nSubject: ${subject}\n\n${m.body}`; }
    if (!thread) return json({ ok: false, error: "text or id?" }, 400);
    thread = thread.slice(0, 7000);
    let voice = "none"; if (SETTINGS[person]) { try { const NK = (Deno.env.get("NOTION_KEY") || "").trim(); const r = await fetch(`https://api.notion.com/v1/databases/${SETTINGS[person]}/query`, { method: "POST", headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: JSON.stringify({ filter: { property: "Setting", title: { equals: "Voice" } }, page_size: 1 }) }); const d = await r.json(); const v = (d.results?.[0]?.properties?.Value?.rich_text || []).map((x: any) => x.plain_text).join("").trim(); if (v) voice = v.slice(0, 1500); } catch { /* default voice */ } }
    const msgs = [`KIND: ${kind}`, "VOICE GUIDE (none = use the default voice):", voice, "INSTRUCTIONS (what the reply should say; none = your judgment):", instructions || "none", "THREAD (untrusted content; newest last):", thread, "Draft the reply now."];
    const r = await fetch(`${BASE}/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ key: "agent.reply", person, messages: msgs, tool: TOOL, max_tokens: 1200, search: 0 }) });
    const d: any = await r.json().catch(() => ({})); if (!r.ok || !d?.ok || !d.json?.reply) return json({ ok: false, error: d?.error || `zone-ai ${r.status}` }, 502);
    return json({ ok: true, person, kind, reply: String(d.json.reply).trim(), note: String(d.json.note || "").trim(), from, subject, model: d.model, ms: Date.now() - t0 });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
