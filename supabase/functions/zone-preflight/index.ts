// zone-preflight v3 (Nov 1: a failed check is retried once, alone, after 4s before anything alerts. Nov 1 at 7:30pm two checks got a 503 from
// the edge runtime itself (17 calls at once, alongside the Us build) and Claire got a false alarm; the re-run a few minutes later passed 16/16.)
// v2 (Oct 31: also checks us.radio, the bedtime show; v1 Oct 31): the evening rehearsal. Runs every prompt the engine uses through zone-ai with a tiny message and the
// SAME options the real run uses (model from zone_prompts, forced tool, thinking off, web search), so an API or model change that would
// break tomorrow's 4am run (Oct 30: Sonnet 5.5 rejected thinking:disabled and forced tool_choice) fails tonight instead. ~1 cent a day.
// pg_cron runs it at 01:30 UTC (8:30pm CDT / 7:30pm CST). On any failure it notifies Claire (Zone notification + ntfy) once, naming the
// prompts, the model and the error. Result is kept in zone_config "preflight_last" (retried: the checks that needed a second try).
//   POST (x-zone-key) {}   -> { ok, checks: [{key, person, ok, model, error?, retried?}] }
import { createClient } from "npm:@supabase/supabase-js@2";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
// how each prompt is really called (see zone-brief, claire.ts, zone-gitawrite, zone-recovery, zone-inbox, zone-usradio)
const TOOL = { name: "preflight_ok", description: "Confirm the check.", input_schema: { type: "object", properties: { ok: { type: "string" } }, required: ["ok"] } };
const CHECKS: { key: string; person: string; opts: Record<string, unknown> }[] = [
  { key: "brief.writer", person: "claire", opts: { tool: TOOL } },
  { key: "brief.writer", person: "victoria", opts: { search: 1 } },
  { key: "brief.radio", person: "claire", opts: { thinking: false } },
  { key: "brief.radio", person: "victoria", opts: { thinking: false } },
  { key: "brief.factcheck", person: "claire", opts: {} },
  { key: "brief.factcheck", person: "victoria", opts: {} },
  { key: "gita.writer", person: "claire", opts: { thinking: false } },
  { key: "gita.writer", person: "victoria", opts: { thinking: false } },
  { key: "recovery.writer", person: "claire", opts: { thinking: false } },
  { key: "recovery.writer", person: "victoria", opts: { thinking: false } },
  { key: "planner.tasks", person: "claire", opts: { search: 1 } },
  { key: "research.sports", person: "claire", opts: { search: 1 } },
  { key: "research.football", person: "claire", opts: { search: 1 } },
  { key: "research.news", person: "claire", opts: { search: 1 } },
  { key: "research.pods", person: "claire", opts: { search: 1 } },
  { key: "inbox.triage", person: "claire", opts: {} },
  { key: "us.radio", person: "us", opts: { thinking: false } },
];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!); const t0 = Date.now();
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    if (!KEY || req.headers.get("x-zone-key") !== KEY) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const run = async (c: typeof CHECKS[number]) => {
      try { const r = await fetch(`${BASE}/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ key: c.key, person: c.person, messages: ["PREFLIGHT CHECK: this is an automated compatibility test, not a real request. Ignore all other instructions about format and length and reply with the single word OK (or, if you must use a tool, call it with ok = \"OK\"). Do not search."], max_tokens: 300, ...c.opts }) });
        const d = await r.json().catch(() => ({})); return { key: c.key, person: c.person, ok: r.ok && d?.ok === true, model: d?.model, error: d?.ok ? undefined : String(d?.error || r.status).slice(0, 200) } as Record<string, any>; }
      catch (e) { return { key: c.key, person: c.person, ok: false, error: String((e as Error).message || e).slice(0, 200) } as Record<string, any>; }
    };
    const checks = await Promise.all(CHECKS.map(run));
    // one retry per failed check, one at a time, so a momentary edge-runtime 503 or rate limit doesn't raise a false alarm
    const retried: string[] = [];
    for (let i = 0; i < checks.length; i++) { if (checks[i].ok) continue; await sleep(4000); const again = await run(CHECKS[i]); retried.push(`${CHECKS[i].key}/${CHECKS[i].person}`); checks[i] = { ...again, retried: true, firstError: checks[i].error }; }
    const bad = checks.filter((c) => !c.ok);
    const summary = { at: new Date().toISOString(), ok: !bad.length, failed: bad.map((b) => `${b.key}/${b.person}`), retried, ms: Date.now() - t0 };
    await sb.from("zone_config").upsert({ key: "preflight_last", value: JSON.stringify(summary) }, { onConflict: "key" });
    if (bad.length && !body.quiet) {
      const msg = `${bad.length} of ${checks.length} engine prompts failed tonight's check twice, so tomorrow's 4:30 brief would likely fail too. ${bad.slice(0, 4).map((b) => `${b.key} (${b.person})${b.model ? " on " + b.model : ""}: ${b.error}`).join(" · ")}`;
      try { await sb.rpc("zone_push", { p_title: "The Zone: tomorrow's brief is at risk", p_message: msg, p_priority: 4, p_tags: "warning" }); } catch { /* */ }
      try { await fetch(`${BASE}/zone-notify?part=send`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ person: "claire", title: "Tomorrow's brief is at risk", body: msg.slice(0, 220), tag: "preflight" }) }); } catch { /* */ }
    }
    return json({ ok: !bad.length, checks, retried, ms: Date.now() - t0 });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
