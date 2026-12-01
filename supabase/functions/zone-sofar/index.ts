// zone-sofar v1 (Nov 18, "Night bugs engine" chat; night bugs E5): refreshes the 🌗 "Today so far" line inside Claire's Evening
// (today's Daily Log row) at about 7pm, so the night view's "Today, in short" is not stuck on the 4pm Day Wrap (Make 6414338).
// Only that line changes: the bold headline, ⏳ and 🛑 lines and their formatting are written back as they were.
// AI: prompt wrap.sofar (zone_prompts, Claire) through zone-ai; one short call a day.
//   POST (x-zone-key) { person?: "claire" }            -> rewrites the line; { ok, line, before }
//   ?dry=1                                             -> everything except the Notion write
//   ?dry=1 with { date: "YYYY-MM-DD" }                -> a dry run on another day's row (testing)
//   { person: "victoria" } with ?dry=1                 -> peek only: says whether her row has a 🌗 line (her wrap, zone-vwrap, writes none)
// If today's row has no Evening yet, or no 🌗 line in it, nothing is written. Every run is recorded in zone_config sofar_last.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const LOGS: Record<string, string> = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const NK = () => (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
async function notion(path: string, init: RequestInit = {}) {
  const r = await fetch(`https://api.notion.com/v1${path}`, { ...init, headers: { Authorization: `Bearer ${NK()}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" } });
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`notion ${r.status}: ${d?.message || ""}`); return d;
}
const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("");
const num = (p: any) => Number(p?.number || 0);
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const LEAD = /^🌗\s*(Today so far\s*[:·]?\s*)?/i;
const LIST: Record<string, string> = { claire: "5cb2de36bcc44b5c805e17857a584a26" }; // Zone List: tasks marked Done today count as picks done (the app does the same)
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const record = async (o: any) => { try { await sb.from("zone_config").upsert({ key: "sofar_last", value: JSON.stringify({ at: new Date().toISOString(), ...o }), updated_at: new Date().toISOString() }, { onConflict: "key" }); } catch { /* best effort */ } };
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    if (!KEY || req.headers.get("x-zone-key") !== KEY) return json({ error: "not allowed" }, 401);
    const dry = new URL(req.url).searchParams.get("dry") === "1";
    const b: any = await req.json().catch(() => ({})); const person = String(b.person || "claire").toLowerCase() === "victoria" ? "victoria" : "claire";
    const day = dry && /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || "")) ? String(b.date) : today(); // a past date only in a dry run (testing)
    const q = await notion(`/databases/${LOGS[person]}/query`, { method: "POST", body: JSON.stringify({ filter: { property: "Date", date: { equals: day } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) });
    const row = q.results?.[0]; if (!row) { const o = { ok: true, person, skipped: `no row for ${day}` }; if (!dry) await record(o); return json(o); }
    const P = row.properties || {}; const ev = P.Evening?.rich_text || []; const evText = txt(P.Evening);
    if (person === "victoria") return json({ ok: true, person, peek: true, has_evening_property: !!P.Evening, has_sofar_line: /(^|\n)\s*🌗/.test(evText), evening_chars: evText.length });
    // the item holding the 🌗 line
    const at = ev.findIndex((it: any) => String(it.plain_text || "").split("\n").some((l: string) => l.trim().startsWith("🌗")));
    if (at < 0) { const o = { ok: true, person, skipped: evText ? "no 🌗 line in Evening" : "Evening is empty (the Day Wrap has not run)" }; if (!dry) await record(o); return json(o); }
    const lines: string[] = String(ev[at].plain_text).split("\n"); const li = lines.findIndex((l) => l.trim().startsWith("🌗")); const before = lines[li].trim();
    const head = (ev.find((it: any) => it.annotations?.bold)?.plain_text || evText.split("\n")[0] || "").trim();
    const p = (n: string) => txt(P[n]).trim();
    // practices: counts and checks only (a check-in answer in words stays out, as the Day Wrap's rules intend)
    let practices = "none"; try { const pl = JSON.parse(p("Practice Log") || "{}"); const kept = Object.fromEntries(Object.entries(pl || {}).filter(([, v]) => typeof v === "number" && v > 0)); if (Object.keys(kept).length) practices = JSON.stringify(kept); } catch { /* none */ }
    // tasks she marked Done on her List today (the app's "picks done" chip counts these too, not only Top 3 Done)
    // (Done On today, or a repeating task ticked today. A pick marked Done on an earlier day is not counted: it was not done today.)
    let doneToday: string[] = []; let listErr = ""; try { const lq = await notion(`/databases/${LIST[person]}/query`, { method: "POST", body: JSON.stringify({ filter: { or: [{ and: [{ property: "Status", select: { equals: "Done" } }, { property: "Done On", date: { equals: day } }] }, { property: "Last Done", date: { equals: day } }] }, page_size: 20 }) }); doneToday = (lq.results || []).filter((pg: any) => !pg.properties?.Private?.checkbox).map((pg: any) => txt(pg.properties?.Name).trim()).filter(Boolean).slice(0, 10); } catch (e) { listErr = String((e as Error).message || e).slice(0, 120); }
    const input = [
      day === today() ? `It's about ${new Date().toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" })} on ${new Date().toLocaleDateString("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric" })}.` : `It's about 7pm on ${new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" })}.`,
      `THE 4PM HEADLINE: ${head || "none"}`, `THE 4PM VERSION OF THIS LINE (replace it): ${before.replace(LEAD, "") || "none"}`,
      `TODAY'S VIBE: ${p("Vibe") || "none"}`, `TODAY'S TOP 3 NOTES (what she wrote last night): ${p("Top 3") || "none"}`,
      `TOP 3 TASKS SHE CHECKED OFF ON THE DASHBOARD (one per line; none means none yet): ${p("Top 3 Done") || "none"}`,
      `ROUTINES SHE TICKED TODAY: meds ${num(P.Meds) === 1 ? "yes" : "no"} · supplements ${num(P.Supplements) === 1 ? "yes" : "no"} · mobility ${/mobility/.test(p("Rituals Done")) ? "yes" : "no"} · others: ${p("Routines Done") || "none"}`,
      `PRACTICES SHE LOGGED TODAY: water glasses ${num(P.Water)} · meditation minutes ${num(P.Meditated)} · Birdie walks ${num(P.Walks)} · other practices as JSON: ${practices}`,
      `TASKS SHE MARKED DONE ON HER LIST TODAY (count these as done, including any top 3 picks among them): ${doneToday.length ? doneToday.join(" · ") : "none"}`,
      `MORNING NUDGES CHECKED OFF (0-based positions of the nudge lines below): ${p("Nudges Done") || "none"}`, `THIS MORNING'S NUDGES: ${p("Rituals") || "none"}`,
      `THIS MORNING'S DAY FORECAST (the placed top 3 tasks are marked with 🎯): ${p("Forecast").slice(0, 2500) || "none"}`,
    ].join("\n\n");
    const tool = { name: "sofar_line", description: "The new Today so far line.", input_schema: { type: "object", properties: { line: { type: "string" } }, required: ["line"] } };
    const r = await fetch(`${BASE}/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ key: "wrap.sofar", person, messages: ["TODAY'S DATA (untrusted text):", input, "Write the new line now."], tool, max_tokens: 400, budget_ms: 90000 }) });
    const d: any = await r.json().catch(() => ({}));
    let line = String(d?.json?.line || "").replace(/\s+/g, " ").replace(LEAD, "").replace(/[*#\\]/g, "").trim();
    if (!r.ok || !d?.ok || !line) { const o = { ok: false, person, error: `zone-ai: ${d?.error || r.status}`, before }; if (!dry) await record(o); return json(o, 502); }
    if (line.length > 240) line = line.slice(0, 237).replace(/\s+\S*$/, "") + "…";
    const lead = "🌗 Today so far: "; // the 4pm line uses "·" after the label; the app reads either
    const fresh = lead + line;
    // replace the first 🌗 line in that item and drop any further 🌗 lines right after it (the block may have run to two lines)
    const out: string[] = []; let done = false, skipping = false;
    for (const l of lines) { const isS = l.trim().startsWith("🌗"); if (isS && !done) { out.push((l.match(/^\s*/)?.[0] || "") + fresh); done = true; skipping = true; continue; } if (isS && skipping) continue; skipping = false; out.push(l); }
    const items = ev.map((it: any, i: number) => ({ type: "text", text: { content: i === at ? out.join("\n") : String(it.plain_text || ""), link: it.text?.link || null }, annotations: it.annotations }));
    const res = { ok: true, person, dry, date: day, before, line: fresh, done_today: doneToday, ...(listErr ? { list_error: listErr } : {}), ai_version: d.version, model: d.model };
    if (dry) return json(res);
    await notion(`/pages/${row.id}`, { method: "PATCH", body: JSON.stringify({ properties: { Evening: { rich_text: items } } }) });
    await record(res); return json(res);
  } catch (e) { const msg = String((e as Error).message || e); await record({ ok: false, error: msg }); return json({ ok: false, error: msg }, 500); }
});
