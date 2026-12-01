// zone-size v3 (Nov 2: Victoria too — her own task.size prompt and examples from V · List; v2: the app can call it with a signed-in user's
// Bearer token; v1 Nov 2): the engine's guess for how big a task is. Runs the task.size prompt (Haiku) through zone-ai with a forced tool and,
// as few-shot examples, up to 24 of that person's own corrected sizes from their List (Estimate Source = Mine or Learned), nearest in words
// to the new title first. So the guess learns from corrections.
//   POST (x-zone-key, or Authorization: Bearer <user session>) { title, person?: claire|victoria, area?, kind?, project?, steps?, page_id? }
//   -> { ok, est, energy, area, kind, why, examples, ms }   (est in minutes: 5 15 30 45 60 90 120 180 240)
// With page_id: also writes Estimate (only if blank), Energy (if blank), Estimate Source = Guessed (if Estimate was blank), and Area / Kind only
// if blank, to that List page. Never overwrites a size the person set.
import { createClient } from "npm:@supabase/supabase-js@2";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const LISTS: Record<string, string> = { claire: "5cb2de36bcc44b5c805e17857a584a26", victoria: "96aded526f124090be036f2c40f48c75" };
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-zone-key, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...CORS } });
const SIZES = [5, 15, 30, 45, 60, 90, 120, 180, 240];
const snap = (n: number) => SIZES.reduce((a, b) => Math.abs(b - n) < Math.abs(a - n) ? b : a, 30);
const TOOL = { name: "size_task", description: "Give the size of one task.", input_schema: { type: "object", properties: {
  est: { type: "integer", description: "minutes: one of 5, 15, 30, 45, 60, 90, 120, 180, 240" }, energy: { type: "string", enum: ["Light", "Deep"] },
  area: { type: "string", enum: ["Work", "Personal", "Home", "Birdie", "Us"] }, kind: { type: "string", enum: ["To-do", "Reminder", "Note", "Thought", "Idea"] },
  why: { type: "string", description: "at most eight words" } }, required: ["est", "energy", "area", "kind", "why"] } };
const words = (s: string) => new Set(String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
const rt = (p: any) => (p?.rich_text || p?.title || []).map((x: any) => x.plain_text).join("");
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const t0 = Date.now(); const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    let allowed = !!KEY && req.headers.get("x-zone-key") === KEY;
    if (!allowed) { const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (jwt) { const { data: u } = await sb.auth.getUser(jwt); allowed = !!u?.user; } }
    if (!allowed) return json({ error: "not allowed" }, 401);
    const b: any = await req.json().catch(() => ({})); const person = LISTS[String(b.person || "").toLowerCase()] ? String(b.person).toLowerCase() : "claire";
    const title = String(b.title || "").trim().slice(0, 300); if (!title) return json({ ok: false, error: "title?" }, 400);
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    const NH = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
    let examples: any[] = [];
    if (LISTS[person] && NK) { try {
      const r = await fetch(`https://api.notion.com/v1/databases/${LISTS[person]}/query`, { method: "POST", headers: NH, body: JSON.stringify({ page_size: 100, filter: { or: [{ property: "Estimate Source", select: { equals: "Mine" } }, { property: "Estimate Source", select: { equals: "Learned" } }] }, sorts: [{ timestamp: "last_edited_time", direction: "descending" }] }) });
      if (r.ok) { const d = await r.json(); const W = words(title);
        examples = (d.results || []).map((pg: any) => { const p = pg.properties || {}; return { n: rt(p.Name), est: Number(p.Estimate?.number || 0), energy: p.Energy?.select?.name || "", area: p.Area?.select?.name || "", actual: Number(p.Actual?.number || 0) }; })
          .filter((e: any) => e.n && e.est > 0).map((e: any) => ({ ...e, score: [...words(e.n)].filter((w) => W.has(w)).length })).sort((a: any, b: any) => b.score - a.score).slice(0, 24); }
    } catch { /* no examples */ } }
    const who = person === "victoria" ? "Victoria's" : "Claire's";
    const ctx = [`TASK: ${title}`, b.area ? `AREA (given): ${b.area}` : "", b.kind ? `KIND (given): ${b.kind}` : "", b.project ? `PROJECT: ${String(b.project).slice(0, 80)}` : "", b.steps ? `STEPS:\n${String(b.steps).slice(0, 600)}` : "",
      examples.length ? `EXAMPLES (${who} own sizes for other tasks):\n${examples.map((e: any) => `- ${e.n} → ${e.est} min${e.energy ? ", " + e.energy : ""}${e.area ? ", " + e.area : ""}${e.actual ? " (took " + e.actual + ")" : ""}`).join("\n")}` : ""].filter(Boolean).join("\n\n");
    const r = await fetch(`${BASE}/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ key: "task.size", person, messages: [ctx], tool: TOOL, max_tokens: 400, search: 0 }) });
    const d: any = await r.json().catch(() => ({})); if (!r.ok || !d?.ok || !d.json) return json({ ok: false, error: d?.error || `zone-ai ${r.status}` }, 502);
    const g = d.json; const out: any = { ok: true, person, est: snap(Number(g.est) || 30), energy: g.energy === "Deep" ? "Deep" : "Light", area: b.area || g.area || "Personal", kind: b.kind || g.kind || "To-do", why: String(g.why || "").slice(0, 80), examples: examples.length, model: d.model, ms: 0 };
    if (b.page_id && NK) {
      const pr = await fetch(`https://api.notion.com/v1/pages/${String(b.page_id).replace(/-/g, "")}`, { headers: NH }); const pg: any = pr.ok ? await pr.json() : null; const p = pg?.properties || {};
      const props: any = {}; const blankEst = !(p.Estimate?.number > 0);
      if (p.Estimate && blankEst) { props.Estimate = { number: out.est }; if (p["Estimate Source"]) props["Estimate Source"] = { select: { name: "Guessed" } }; }
      if (p.Energy && !p.Energy?.select) props.Energy = { select: { name: out.energy } };
      if (p.Area && !p.Area?.select) props.Area = { select: { name: out.area } };
      if (p.Kind && !p.Kind?.select) props.Kind = { select: { name: out.kind } };
      if (Object.keys(props).length) { const w = await fetch(`https://api.notion.com/v1/pages/${String(b.page_id).replace(/-/g, "")}`, { method: "PATCH", headers: NH, body: JSON.stringify({ properties: props }) }); out.written = w.ok ? Object.keys(props) : `write failed ${w.status}`; }
    }
    out.ms = Date.now() - t0; return json(out);
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
