// zone-health v2 (Oct 21; v2: pushes via the zone_push SQL function): did this morning run? Checks both people's briefs, radios, the inbox rundown, the Gita, the Us build
// and Victoria's weather, writes the result to Us · Settings · Zone Health (JSON), and pushes a notification to Claire's phone
// through ntfy (topic in zone_config.zone_ntfy_topic) when something is missing. Quiet when all is well.
//   POST (x-zone-key) {notify?: true|false (default true), test?: true (sends a test push)}  -> { ok, checked, problems, summary }
//   pg_cron: 10:05 and 12:00 UTC (5:05am and 7:00am CDT).
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const HEALTH_PAGE = "400ef44532cf817fa14bd7bbe1fe10e1";
const US_WEEK_PAGE = "3ffef44532cf8183b142f35deea1fc68";
const VDB = "527e1637bdc64a7f9c905713893ea699";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const hourCT = () => Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("");
Deno.serve(async (req) => {
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: cfg } = await sb.from("zone_config").select("key,value").in("key", ["zone_job_key", "zone_ntfy_topic"]);
    const conf = Object.fromEntries((cfg || []).map((r: any) => [r.key, r.value]));
    if (!conf.zone_job_key || req.headers.get("x-zone-key") !== conf.zone_job_key) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    const NH = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
    let pushNote = "";
    // pushes go out through Postgres (zone_push -> ntfy): ntfy rate-limits Supabase's shared egress, Postgres has its own route
    const push = async (title: string, message: string, priority = 4) => {
      if (!conf.zone_ntfy_topic) { pushNote = "no topic"; return false; }
      const { data, error } = await sb.rpc("zone_push", { p_title: title, p_message: message, p_priority: priority, p_tags: priority >= 4 ? "warning" : "white_check_mark" });
      pushNote = error ? error.message : `ntfy ${data}`; return !error && Number(data) >= 200 && Number(data) < 300;
    };
    if (body?.test) { const ok = await push("The Zone", "Test from zone-health: notifications work.", 3); return json({ ok, test: true, note: pushNote }); }
    const day = today(); const h = hourCT(); const checked: Record<string, boolean | string> = {}; const problems: string[] = [];
    // Claire's brief + radio
    const { data: run } = await sb.from("zone_v2_runs").select("created_at, notes").eq("run_date", day).order("created_at", { ascending: false }).limit(1).maybeSingle();
    checked.claire_brief = !!run; if (!run) problems.push("Claire's brief didn't finish (no run logged)");
    const { data: radios } = await sb.from("zone_radio_scripts").select("person, saved_at").eq("date", day);
    const hasR = (p: string) => (radios || []).some((r: any) => r.person === p);
    checked.claire_radio = hasR("claire"); if (!hasR("claire")) problems.push("Claire's radio script is missing");
    checked.victoria_radio = hasR("victoria"); if (!hasR("victoria")) problems.push("Victoria's radio script is missing");
    // Gita stored for both
    const { data: gita } = await sb.from("zone_gita_days").select("person").eq("date", day);
    for (const p of ["claire", "victoria"]) { const ok = (gita || []).some((g: any) => g.person === p); checked[`${p}_gita`] = ok; if (!ok) problems.push(`${p === "claire" ? "Claire" : "Victoria"}'s Gita reading wasn't written`); }
    // inbox rundown (after 5:30am)
    if (h >= 5) { const { data: ib } = await sb.from("zone_inbox").select("account").eq("run_date", day).eq("account", "_triage").maybeSingle(); checked.inbox = !!ib; if (!ib) problems.push("The Inbox Rundown didn't run"); }
    // Victoria's brief: today's row has a Vibe
    try {
      const q = await fetch(`https://api.notion.com/v1/databases/${VDB}/query`, { method: "POST", headers: NH, body: JSON.stringify({ filter: { property: "Date", date: { equals: day } }, page_size: 1 }) });
      const row = (await q.json())?.results?.[0]; const vibe = row ? txt(row.properties?.Vibe) : ""; const wx = row ? txt(row.properties?.["Weather Now"]) : "";
      checked.victoria_brief = !!vibe; if (!vibe) problems.push(row ? "Victoria's brief is empty (writer missing)" : "Victoria's brief didn't run (no row today)");
      if (h >= 7) { checked.victoria_weather = !!wx; if (!wx) problems.push("Victoria's live weather hasn't updated"); }
    } catch { checked.victoria_brief = "unknown"; }
    // Us build (after 6am)
    if (h >= 6) { try { const p = await (await fetch(`https://api.notion.com/v1/pages/${US_WEEK_PAGE}`, { headers: NH })).json(); const v = txt(p.properties?.Value); const m = v.match(/"today":"(\d{4}-\d{2}-\d{2})"/) || v.match(/today\\?":\\?"(\d{4}-\d{2}-\d{2})/); checked.us = !!m && m[1] === day; if (!checked.us) problems.push("The Us tab's week hasn't been built today"); } catch { checked.us = "unknown"; } }
    const ok = problems.length === 0;
    const when = new Date().toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).toLowerCase();
    const summary = ok ? `All good at ${when}` : `${problems.length} problem${problems.length === 1 ? "" : "s"} at ${when}`;
    const out = { ok, date: day, at: new Date().toISOString(), when, checked, problems, summary };
    try { await fetch(`https://api.notion.com/v1/pages/${HEALTH_PAGE}`, { method: "PATCH", headers: NH, body: JSON.stringify({ properties: { Value: { rich_text: [{ text: { content: JSON.stringify(out).replace(/\\/g, "/") } }] }, Check: { rich_text: [{ text: { content: summary + (ok ? "" : ": " + problems.join("; ")) } }] } } }) }); } catch { /* best effort */ }
    let notified = false;
    if (!ok && body?.notify !== false) notified = await push(`The Zone: ${problems.length} thing${problems.length === 1 ? "" : "s"} to look at`, problems.map((p) => "• " + p).join("\n"));
    return json({ ...out, notified, note: pushNote });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
