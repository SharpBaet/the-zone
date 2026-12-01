// zone-vwrap v1 (Oct 25): Victoria's evening wrap. Make fetches her calendars at 4pm Central and posts them here; this writes
// tomorrow onto today's V · Daily Log row, the way Claire's Day Wrap does for her, so the close-out and Tomorrow card have it:
//   Tomorrow Weather  "High 78° · low 61° · 20% rain" (zone-weather forecast)
//   Week Events       refreshed for the next 7 days (her calendar + her Fam events + work days from zone-ics), same format as zone-vbrief
//   Work Blocks       tomorrow's work meetings by name, as [{start:{dateTime},end:{dateTime},summary}] (what the dashboard's workBlocks() reads)
// No AI. If the work calendar can't be read, Work Blocks is left alone and the morning's work lines in Week Events are kept.
//   POST (x-zone-key = zone_config.zone_job_key) { person: "victoria", personal: [events], fam: [events], dry?: true }
// Each run is stored in zone_brief_runs (stage "wrap", or "dry-wrap"). Errors push to Claire's phone.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const VLOG = "527e1637bdc64a7f9c905713893ea699";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const parts = (d: Date) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: (Number(p.hour) % 24) * 60 + Number(p.minute) }; };
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const hm = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; const h12 = ((h + 11) % 12) + 1; return mm ? `${h12}:${String(mm).padStart(2, "0")}` : `${h12}`; };
const ap = (m: number) => (Math.floor(m / 60) % 24 < 12 ? "am" : "pm");
const range = (s: number, e: number) => (ap(s) === ap(e) ? `${hm(s)}-${hm(e)}${ap(e)}` : `${hm(s)}${ap(s)}-${hm(e)}${ap(e)}`);
const text = (p: any) => (p?.title || p?.rich_text || []).map((t: any) => t?.plain_text || "").join("");
const rich = (s: string) => { const out: any[] = []; for (let i = 0; i < s.length && out.length < 90; i += 1900) out.push({ text: { content: s.slice(i, i + 1900) } }); return out; };
let KEY = "";
const NK = () => (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
async function notion(path: string, init: RequestInit = {}) {
  const r = await fetch(`https://api.notion.com/v1${path}`, { ...init, headers: { Authorization: `Bearer ${NK()}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" } });
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`notion ${r.status}: ${d?.message || ""}`); return d;
}
async function call(path: string, body: unknown) {
  const r = await fetch(`${BASE}/${path}`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify(body) });
  const t = await r.text(); try { return { ok: r.ok, data: JSON.parse(t) }; } catch { return { ok: r.ok, data: t as any }; }
}
// the same event reading as zone-vbrief, so the wrap's Week Events matches the morning's line for line
type Ev = { s: number; e: number; title: string; src: string; date: string; allDay: boolean };
function events(list: any[], src: string, from: string, to: string): Ev[] {
  const out: Ev[] = [];
  for (const ev of Array.isArray(list) ? list : []) {
    const title = String(ev?.summary ?? ev?.title ?? "").trim(); if (!title || ev?.status === "cancelled") continue;
    const sd = ev?.start?.dateTime || (typeof ev?.start === "string" && ev.start.includes("T") ? ev.start : ""), ed = ev?.end?.dateTime || (typeof ev?.end === "string" && ev.end.includes("T") ? ev.end : "");
    if (sd) { const s = parts(new Date(sd)), e = parts(new Date(ed || sd)); if (s.date < from || s.date > to) continue; out.push({ s: s.min, e: e.date === s.date ? e.min : 24 * 60 - 1, title, src, date: s.date, allDay: false }); }
    else { const d = String(ev?.start?.date || ev?.start || "").slice(0, 10), end = String(ev?.end?.date || ev?.end || "").slice(0, 10) || addDays(d, 1);
      for (let x = d; x && x < end && x <= to; x = addDays(x, 1)) if (x >= from) out.push({ s: 0, e: 0, title, src, date: x, allDay: true }); }
  }
  return out;
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const t0 = Date.now(); const log: string[] = [];
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    KEY = k?.value || ""; if (!KEY || req.headers.get("x-zone-key") !== KEY) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const person = String(body.person || "victoria").toLowerCase(); if (person !== "victoria") return json({ error: "the wrap is Victoria's; Claire's is the Day Wrap scenario" }, 400);
    const dry = !!body.dry; const date = parts(new Date()).date, tom = addDays(date, 1), last = addDays(date, 7);
    const personal = Array.isArray(body.personal) ? body.personal : [], famAll = Array.isArray(body.fam) ? body.fam : [];
    // 1. whose Fam events (Claire's own stay off her week), her work calendar, tomorrow's weather, today's row: in parallel
    const [own, ics, wx, rowQ] = await Promise.all([
      call("zone-owners", { person, fam: famAll }),
      call("zone-ics", { person, from: tom, days: 7 }),
      fetch(`${BASE}/zone-weather?part=forecast&days=2&date=${date}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      notion(`/databases/${VLOG}/query`, { method: "POST", body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) }).catch(() => null),
    ]);
    const fam = own.ok && Array.isArray(own.data?.fam) ? own.data.fam : famAll; log.push(`owners ${own.ok ? "ok" : "fallback"}`);
    const workOk = ics.ok && ics.data?.ok && Array.isArray(ics.data?.events); const work = workOk ? ics.data.events.filter((m: any) => m.busy !== "FREE") : [];
    log.push(workOk ? `work ${work.length} meetings in 7 days` : `work calendar FAILED ${String(ics.data?.error || "").slice(0, 80)}`);
    const row = rowQ?.results?.[0]; const prevWeek = text(row?.properties?.["Week Events"]);
    // 2. Tomorrow Weather, in Claire's Day Wrap format (the Tomorrow card reads high, low and rain from it)
    let tw = ""; { const D = wx?.daily || {}; const i0 = (D.time || []).indexOf(tom); const i = i0 >= 0 ? i0 : 1;
      if (D.temperature_2m_max?.[i] != null) tw = `High ${Math.round(D.temperature_2m_max[i])}° · low ${Math.round(D.temperature_2m_min?.[i])}°${D.precipitation_probability_max?.[i] != null ? ` · ${D.precipitation_probability_max[i]}% rain` : ""}`; }
    log.push(`weather ${tw ? "ok" : "missing"}`);
    // 3. Week Events for the next 7 days
    const all = [...events(personal, "personal", tom, last), ...events(fam, "fam", tom, last),
      ...events(work.map((m: any) => ({ title: m.title, start: m.allDay ? { date: m.start } : { dateTime: m.start }, end: m.allDay ? { date: m.end } : { dateTime: m.end } })), "work", tom, last)];
    const seen = new Set<string>(); const uniq = all.filter((e) => { const k = `${e.date}|${e.s}|${e.e}|${e.title.toLowerCase()}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => (a.date + String(a.s).padStart(4, "0")).localeCompare(b.date + String(b.s).padStart(4, "0")));
    const weekLines: string[] = []; const workDays: Record<string, { n: number; m: number; iv: number[][] }> = {};
    for (const e of uniq) { if (e.src === "work" && !e.allDay) { const w = workDays[e.date] ||= { n: 0, m: 0, iv: [] }; w.n++; w.iv.push([e.s, e.e]); continue; }
      weekLines.push(`${e.date}|${e.allDay ? "all day" : range(e.s, e.e)}|${e.title.replace(/[|\n]/g, " ")}|event`); }
    for (const w of Object.values(workDays)) { let end = -1; for (const [s0, e0] of w.iv.sort((a, b) => a[0] - b[0])) { const s1 = Math.max(s0, end); if (e0 > s1) w.m += e0 - s1; end = Math.max(end, e0); } }
    if (workOk) for (const [d, w] of Object.entries(workDays)) weekLines.push(`${d}|work|💼 ${w.n} meeting${w.n === 1 ? "" : "s"} · ${Math.round(w.m / 30) / 2} hrs|work`);
    else for (const l of prevWeek.split(/\n+/)) { const f = l.split("|"); if (f[3] === "work" && f[0] >= tom) weekLines.push(l.trim()); } // keep the morning's work lines
    weekLines.sort(); const weekText = weekLines.join("\n");
    // 4. tomorrow's work meetings by name
    const blocks = work.filter((m: any) => !m.allDay && m.busy !== "OOF" && parts(new Date(m.start)).date === tom)
      .map((m: any) => ({ start: { dateTime: m.start }, end: { dateTime: m.end }, summary: String(m.title || "Meeting").replace(/\s+/g, " ").slice(0, 60) }));
    const blocksText = JSON.stringify(blocks);
    log.push(`week ${weekLines.length} lines · tomorrow ${blocks.length} meetings`);
    const props: any = { "Week Events": { rich_text: rich(weekText) } };
    if (tw) props["Tomorrow Weather"] = { rich_text: rich(tw) };
    if (workOk) props["Work Blocks"] = { rich_text: rich(blocksText) };
    const out = { date, tomorrow: tom, row: row?.id || null, tomorrow_weather: tw, week_events: weekLines, work_blocks: blocks.map((b: any) => `${parts(new Date(b.start.dateTime)).min}|${b.summary}`), log };
    await sb.from("zone_brief_runs").upsert({ person, date, stage: dry ? "dry-wrap" : "wrap", data: out, at: new Date().toISOString() }, { onConflict: "person,date,stage" });
    if (dry) return json({ ok: true, dry, ...out, ms: Date.now() - t0 });
    if (!row) throw new Error(`no V · Daily Log row for ${date} yet (her morning brief makes it)`);
    await notion(`/pages/${row.id}`, { method: "PATCH", body: JSON.stringify({ properties: props }) }); log.push("row updated");
    if (!workOk) { try { await sb.rpc("zone_push", { p_title: "The Zone: Victoria's wrap", p_message: `Her work calendar didn't answer; tomorrow's meetings weren't refreshed. ${log.join(" · ")}`, p_priority: 3, p_tags: "warning" }); } catch { /* */ } }
    return json({ ok: true, date, log, ms: Date.now() - t0 });
  } catch (e) {
    const msg = String((e as Error).message || e); log.push(`ERROR ${msg}`);
    try { await sb.rpc("zone_push", { p_title: "The Zone: Victoria's wrap failed", p_message: `${msg}\n${log.join(" · ")}`, p_priority: 4, p_tags: "warning" }); } catch { /* */ }
    return json({ ok: false, error: msg, log, ms: Date.now() - t0 }, 500);
  }
});
