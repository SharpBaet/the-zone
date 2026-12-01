import { createClient } from "npm:@supabase/supabase-js@2";
// zone-publish: turns the writer's brief + the computed facts into ready-to-send payloads (no AI).
//   POST ?part=page   -> the Notion "create page" body for today's Daily Log row (&mode=patch -> properties only)
//   POST ?part=events -> an array of Google Calendar import bodies (as strings) for the top 3 tasks
//   add &from_run=<id> to rebuild from a stored run instead of the posted brief
// The schedule block (timeline, top 3 placements, Birdie), the mobility moves, the week agenda, and the calendar events always come from the facts, never the writer.
const DB = "0d6ef44532cf82be900981656f36aaa5";
const SECTIONS = ["forecast", "weather", "mindful", "sports", "horizon", "rituals", "episodes", "world", "sunday"];
const CIRCLED = ["\u2460", "\u2461", "\u2462", "\u2463", "\u2464", "\u2465"];
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
function chunks(s: string, n = 1900) { const out: string[] = []; for (let i = 0; i < s.length && out.length < 90; i += n) out.push(s.slice(i, i + n)); return out; }
function rt(text: string) { return chunks(str(text)).map((c) => ({ text: { content: c } })); }
function pxml(s: string, name: string) { const m = s.match(new RegExp(`<parameter name=\"${name}\">([\\s\\S]*?)(?:</parameter>|<parameter name=|$)`)); return m ? m[1].trim() : ""; }
function sec(brief: any, key: string) {
  const flatH = brief?.[`${key}_headline`], flatB = brief?.[`${key}_body`];
  if (flatH !== undefined || flatB !== undefined) return { headline: str(flatH), body: str(flatB) };
  const v = brief?.[key];
  if (v && typeof v === "object") return { headline: str(v.headline), body: str(v.body) };
  if (typeof v === "string") {
    const t = v.trim();
    if (t.startsWith("{")) { try { const o = JSON.parse(t); return { headline: str(o.headline), body: str(o.body) }; } catch { /* fall through */ } }
    if (t.includes("<parameter name=")) return { headline: pxml(t, "headline"), body: pxml(t, "body") };
    return { headline: "", body: t };
  }
  return { headline: "", body: "" };
}
function section(s: { headline: string; body: string }) {
  const h = s.headline.trim(), b = s.body.trim();
  if (!h && !b) return [{ text: { content: " " } }];
  return [...(h ? [{ text: { content: h }, annotations: { bold: true } }] : []), ...(h && b ? [{ text: { content: "\n" } }] : []), ...rt(b)];
}
// replace any move list the writer produced with the routine library's moves, right after the mobility line
function withMoves(body: string, moves: string[]) {
  if (!moves || !moves.length) return body;
  const line = moves.map((m, i) => `${CIRCLED[i] || "•"} ${m}`).join(" ");
  const lines = body.split("\n").filter((l) => !/[\u2460-\u2473]/.test(l));
  const at = lines.findIndex((l) => l.trim().startsWith("\u{1F938}"));
  if (at === -1) return body;
  lines.splice(at + 1, 0, line);
  return lines.join("\n");
}
// the week agenda for the Ahead tab, built only from code-computed facts: one row per item, "YYYY-MM-DD|when|title|kind"
const GAME_ICON: Record<string, string> = { "wnba": "🏀", "nba": "🏀", "men's college basketball": "🏀", "women's college basketball": "🏀", "ncaab": "🏀", "ncaaw": "🏀", "nfl": "🏈", "college football": "🏈", "sec": "🏈", "ncaaf": "🏈", "cfb": "🏈", "mlb": "⚾", "nhl": "🏒", "nwsl": "⚽", "mls": "⚽", "premier league": "⚽", "epl": "⚽" };
function weekRows(facts: any, date: string) {
  if (!facts) return "";
  const y0 = Number(date.slice(0, 4)), m0 = Number(date.slice(5, 7));
  const iso = (md: string) => { const [m, d] = md.split("/").map(Number); const y = m < m0 - 6 ? y0 + 1 : y0; return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`; };
  const out: string[] = [];
  for (const w of (Array.isArray(facts.week_events) ? facts.week_events : [])) {
    const m = String(w).match(/^\w{3}\s+(\d{1,2}\/\d{1,2})\s*·\s*(.*?)\s*·\s*(.+)$/);
    if (m) out.push(`${iso(m[1])}|${m[2]}|${m[3].replace(/\|/g, "/").trim()}|event`);
  }
  for (const t of (facts.sports_schedule_verified?.teams || [])) {
    const g = t?.next_game; if (!g?.date) continue;
    const m = String(g.date).match(/^\w{3}\s+(\d{1,2}\/\d{1,2})(?:\s+(.+))?$/); if (!m) continue;
    const d = iso(m[1]); if (d < date) continue;
    const short = String(t.team || "").split(" ").slice(-1)[0];
    const title = `${GAME_ICON[String(t.league || "").toLowerCase()] || "🏆"} ${short} ${g.home_away === "home" ? "vs" : "at"} ${g.opponent}${g.tv ? ` · ${g.tv}` : ""}`;
    out.push(`${d}|${str(m[2]).replace(/\s*CT$/, "")}|${title.replace(/\|/g, "/")}|game`);
  }
  // work load per day (busy blocks from the work calendar; back-to-back meetings come through as one block)
  for (const w of (Array.isArray(facts.work_week) ? facts.work_week : [])) {
    if (!w?.date || !w.blocks) continue;
    const hrs = Math.round(Number(w.minutes || 0) / 30) / 2;
    out.push(`${w.date}|${str(w.span)}|💼 ${w.blocks} work block${w.blocks === 1 ? "" : "s"} · ${hrs} hr${hrs === 1 ? "" : "s"}|work`);
  }
  return out.sort().join("\n");
}
const label = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
function unwrap(raw: any, depth = 0): any {
  if (!raw || typeof raw !== "object" || depth > 3) return {};
  if (raw.vibe || raw.forecast || raw.forecast_headline || raw.mindful || raw.mindful_headline) return raw;
  for (const v of Object.values(raw)) { const f = unwrap(v, depth + 1); if (Object.keys(f).length) return f; }
  return {};
}
function parseSlots(s: any) {
  if (typeof s === "string") {
    const t = s.trim();
    if (t.startsWith("[")) { try { s = JSON.parse(t); } catch { s = []; } }
    else s = t.split(/\n+/).map((l) => { const m = l.trim().match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})\s*\|\s*(.+)$/); return m ? { start: m[1].padStart(5, "0"), end: m[2].padStart(5, "0"), title: m[3].trim() } : null; }).filter(Boolean);
  }
  return Array.isArray(s) ? s : [];
}
function asObj(v: any) { if (typeof v === "string") { try { return JSON.parse(v); } catch { return null; } } return v && typeof v === "object" ? v : null; }

Deno.serve(async (req) => {
  try {
    const url = new URL(req.url);
    const part = url.searchParams.get("part") || "page";
    const mode = url.searchParams.get("mode") || "create";
    const fromRun = url.searchParams.get("from_run");
    let body: any = await req.json().catch(() => ({}));
    if (fromRun) {
      const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
      const { data, error } = await sb.from("zone_v2_runs").select("run_date, brief").eq("id", Number(fromRun)).single();
      if (error || !data) return json({ error: `run ${fromRun} not found` }, 404);
      body = { ...body, date: body.date || data.run_date, brief: data.brief };
    }
    const { date, brief: raw, top3, listened, daily } = body;
    const facts = asObj(body.facts);
    const brief = unwrap(raw);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str(date))) return json({ error: "bad date" }, 400);
    if (part === "week") return json({ week: weekRows(facts, date) });

    if (part === "events") {
      const ok = (t: string) => /^\d{2}:\d{2}$/.test(t);
      const slots = parseSlots(facts?.top3_placed ?? facts?.top3_slots ?? brief.top3_slots);
      const out = slots.filter((s: any) => ok(str(s.start)) && ok(str(s.end)) && str(s.title).trim()).slice(0, 5).map((s: any, i: number) => {
        const steps = str(s.guidance).split(/\s*;\s*/).map((x) => x.trim()).filter(Boolean);
        const description = steps.length ? `${steps.map((x) => `• ${x}`).join("\n")}\n\nPlaced by The Zone.` : "Top 3 priority, placed by The Zone.";
        return JSON.stringify({
          iCalUID: `zone-top3-${date}-${i}@the-zone`,
          summary: `🎯 ${str(s.title).trim()}`,
          description,
          start: { dateTime: `${date}T${s.start}:00`, timeZone: "America/Chicago" },
          end: { dateTime: `${date}T${s.end}:00`, timeZone: "America/Chicago" },
          colorId: "5",
          reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 5 }] },
        });
      });
      return json(out);
    }

    const hi = Number(daily?.temperature_2m_max?.[0]), lo = Number(daily?.temperature_2m_min?.[0]);
    const S: Record<string, { headline: string; body: string }> = Object.fromEntries(SECTIONS.map((k) => [k, sec(brief, k)]));
    if (facts?.forecast_body) S.forecast = { headline: S.forecast.headline, body: str(facts.forecast_body) };
    if (Array.isArray(facts?.mobility?.moves)) S.rituals = { headline: S.rituals.headline, body: withMoves(S.rituals.body, facts.mobility.moves) };
    const props: Record<string, unknown> = {
      Vibe: { rich_text: rt(str(brief.vibe)) },
      Mantra: { rich_text: rt(str(brief.mantra)) },
      Forecast: { rich_text: section(S.forecast) },
      Weather: { rich_text: section(S.weather) },
      Woo: { rich_text: section(S.mindful) },
      Sports: { rich_text: section(S.sports) },
      Horizon: { rich_text: section(S.horizon) },
      Rituals: { rich_text: section(S.rituals) },
      Episodes: { rich_text: section(S.episodes) },
      World: { rich_text: section(S.world) },
      Weekly: { rich_text: section(S.sunday) },
      Card: { rich_text: rt(str(brief.symbol)) },
      Word: { rich_text: rt(str(brief.intention_word)) },
      Moon: { rich_text: rt(str(brief.moon_phase)) },
      Debug: { rich_text: rt(`v2 · reflection: ${str(brief.reflection)}`) },
    };
    if (facts) { const wk = weekRows(facts, date); props["Week Events"] = { rich_text: wk ? rt(wk) : [{ text: { content: " " } }] }; }
    if (mode !== "patch") {
      props.Name = { title: [{ text: { content: label(date) } }] };
      props.Date = { date: { start: date } };
      props["Top 3"] = { rich_text: rt(str(top3) || "none") };
      props.Listened = { rich_text: rt(str(listened) || "none") };
    }
    if (Number.isFinite(hi)) props.High = { number: Math.round(hi) };
    if (Number.isFinite(lo)) props.Low = { number: Math.round(lo) };
    const out = mode === "patch" ? { properties: props } : { parent: { database_id: DB }, icon: { type: "emoji", emoji: "🌀" }, properties: props };
    return new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
