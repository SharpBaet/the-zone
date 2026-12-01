// zone-usradio v6 (Oct 31: BIRDIE TONIGHT — when she's at camp (zone_config birdie_away), the hosts say good night to her at camp;
// v5 Oct 31: the thread list comes from zone_config us_threads (JSON array) when present, so it can change without a deploy;
// the built-in list is the fallback. Claire sent both birth charts; us_chart_notes now holds the full computed charts and synastry.
// v4: threads in order from FIRST_V3; v3: one notable line, a real astrologer, The Prophet serial; v2: Victoria's day as facts; v1 Oct 31).
// Zone Radio · Us, the bedtime episode for Claire and Victoria. Writes the co-hosted script with zone_prompts us.radio (via zone-ai) and
// hands it to zone-radio (person "us"). pg_cron runs it every 10 minutes 00:00-02:59 UTC; it acts only 19:20-21:30 Central: builds once,
// then (when the episode is on the feed) sends one "Tonight's episode is ready" notification to each of them (zone-notify key "us").
//   POST (x-zone-key) {}                  -> the evening run (outside the window it does nothing)
//   POST (x-zone-key) { dry: true }       -> writes a script and a sample MP3 now, touches nothing (feed, logs, notifications)
//   POST (x-zone-key) { force: true }     -> builds tonight's real episode now, even outside the window
import { createClient } from "npm:@supabase/supabase-js@2";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1";
const ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im16b2ZtcGJrbXducGFidHdoeXRrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA0NDIyMjAsImV4cCI6MjEwNjAxODIyMH0.7Kw-nrbDeOAfII9AfqDuaeLeLAaj39OGOBmnAfj0538";
const TZ = "America/Chicago";
const LOG = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699" };
const SET = { usFeed: "409ef44532cf81c2adabc4f6dd78dfe1", usWeek: "3ffef44532cf8183b142f35deea1fc68", spoilC: "403ef44532cf817dbb73e0e0dd899c4f", projectsC: "404ef44532cf81cd986ad119b1582265", practicesC: "408ef44532cf81b78bb3e5cdce65b0c7" };
const US_FEED = "REDACTED_US_FEED_FOLDER"; // secret; never in Notion or the Build Log
const SERIES = "prophet";
const FIRST_V3 = "2026-10-31"; // thread 1 is the first night of the new format
const THREADS_FALLBACK = [
  "Claire's chart on its own", "Victoria's chart on its own", "The double Sun-Moon opposition: what each of you lights up in the other",
  "Two fixed risings in square, Scorpio and Aquarius", "Home and privacy", "The two Moons, Cancer and Leo", "Tonight's Moon traveling through both charts",
];
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("");
const ct = () => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }; };
const addD = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const longDate = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
function dayFacts(r: any, date: string): string {
  const out: string[] = [];
  const v = txt(r.Vibe).trim(); if (v) out.push(`this morning's line: "${v}"`);
  const t3 = txt(r["Top 3 Done"]).trim(); if (t3) out.push(`checked off: ${t3.split(/\n+/).filter(Boolean).join("; ")}`);
  const ev = txt(r["Week Events"]).split(/\n+/).filter((l: string) => l.startsWith(date) && !/\|work$/.test(l.trim())).map((l: string) => l.split("|").slice(1, 3).join(" ")); if (ev.length) out.push(`on the calendar today: ${ev.join("; ")}`);
  const w = r.Walks?.number; if (w) out.push(`Birdie walks logged: ${w}`);
  return out.join("\n") || "a quiet day";
}
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!); const t0 = Date.now(); const log: string[] = [];
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    if (!KEY || req.headers.get("x-zone-key") !== KEY) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({})); const dry = !!body.dry; const { date, min } = ct();
    const inWindow = min >= 19 * 60 + 20 && min <= 21 * 60 + 30;
    if (!dry && !body.force && !inWindow) return json({ ok: true, skipped: "outside 7:20-9:30pm CT", date });
    if (!dry) {
      const { data: have } = await sb.from("zone_radio_scripts").select("saved_at").eq("person", "us").eq("date", date).maybeSingle();
      if (have && !body.force) {
        const { data: idx } = await sb.storage.from("zone-radio").download(`${US_FEED}/episodes.json`);
        let live = false; try { live = !!JSON.parse(await idx!.text()).find((e: any) => e.date === date); } catch { /* not yet */ }
        if (!live) return json({ ok: true, date, status: "voicing" });
        const { error } = await sb.from("zone_notify_log").insert({ person: "us", date, key: "us-ready" });
        if (!error) { for (const person of ["claire", "victoria"]) { await fetch(`${BASE}/zone-notify?part=send`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ person, key: "us", title: "Tonight's episode is ready", body: "Zone Radio · Us, for the two of you.", tag: "us-radio" }) }).catch(() => null); } return json({ ok: true, date, status: "notified" }); }
        return json({ ok: true, date, status: "done" });
      }
    }
    // ---- gather
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim(); const NH = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
    const row = async (db: string) => { const r = await fetch(`https://api.notion.com/v1/databases/${db}/query`, { method: "POST", headers: NH, body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) }); const j = await r.json(); return j.results?.[0]?.properties || {}; };
    const val = async (id: string) => { try { const r = await fetch(`https://api.notion.com/v1/pages/${id}`, { headers: NH }); const j = await r.json(); return txt(j.properties?.Value); } catch { return ""; } };
    const { data: vp } = await sb.from("zone_people").select("config").eq("person", "victoria").maybeSingle(); const vSpoilId = vp?.config?.dashboard?.set_ids?.Spoilers || "";
    const [rc, rv, feed, usWeek, spC, spV, proj, prac, sky] = await Promise.all([row(LOG.claire), row(LOG.victoria), val(SET.usFeed), val(SET.usWeek), val(SET.spoilC), vSpoilId ? val(vSpoilId) : Promise.resolve(""), val(SET.projectsC), val(SET.practicesC),
      fetch(`${BASE}/zone-sky`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${ANON}`, apikey: ANON }, body: JSON.stringify({ date }) }).then((r) => r.json()).then((d) => d?.text || "none").catch(() => "none")]);
    const tomorrow = addD(date, 1);
    const feedToday = feed.split(/\n+/).map((l) => l.split("|")).filter((a) => a.length >= 4 && String(a[1]).slice(0, 10) >= addD(date, -1)).map((a) => `${a[0]} sent a ${a[2]}: ${a.slice(3).join("|")}`).join("\n") || "none";
    let usTomorrow = "unknown"; try { const W = JSON.parse(usWeek.replace(/\\/g, "")); const d = (W.days || []).find((x: any) => x.date === tomorrow); if (d) usTomorrow = `${d.status || ""}${(d.shared || []).length ? " · together: " + d.shared.map((e: any) => e.title).join(", ") : ""}`; } catch { /* none */ }
    const evTomorrow = (r: any) => txt(r["Week Events"]).split(/\n+/).filter((l: string) => l.startsWith(tomorrow)).map((l: string) => l.split("|").slice(1, 3).join(" ")).join("; ") || "none";
    const firstWork = txt(rc["Work Week"]).split(/\n+/).map((l: string) => l.split("|")).filter((a: string[]) => a[0] === tomorrow).map((a: string[]) => a[1]).sort()[0] || "none";
    const spoil = [spC, spV].join("\n").split(/\n+/).filter((l) => l.slice(0, 10) >= addD(date, -3)).map((l) => l.split("|").slice(1).join("|")).filter(Boolean).join("; ") || "none";
    const privKeys = proj.split(/\n+/).filter((l) => /^private\|[^|]+\|on$/.test(l.trim())).map((l) => l.split("|")[1].trim());
    const privNames = prac.split(/\n+/).map((l) => l.split("|")).filter((a) => privKeys.includes((a[0] || "").trim())).map((a) => a[1]);
    const PRIVATE = [...privKeys, ...privNames].join(", ") || "none";
    // the chart notes and thread list (from zone_config), tonight's thread in order from FIRST_V3, recent star openings; v6: Birdie at camp
    const { data: cfgRows } = await sb.from("zone_config").select("key,value").in("key", ["us_chart_notes", "us_threads", "birdie_away"]);
    const cfg = Object.fromEntries((cfgRows || []).map((r: any) => [r.key, r.value])); const CHART = cfg.us_chart_notes || "none";
    let birdie = "home (say good night to her at home)"; try { const a = JSON.parse(cfg.birdie_away || "null"); if (a?.from && a?.until && a.from <= date && date <= a.until) birdie = `at camp (boarding) tonight, home ${a.until === date ? "today" : a.until === tomorrow ? "tomorrow" : "on " + longDate(a.until)}: say good night to Birdie at camp, warmly, and don't mention her walks or meals`; } catch { /* home */ }
    let THREADS = THREADS_FALLBACK; try { const t = JSON.parse(cfg.us_threads || "null"); if (Array.isArray(t) && t.length) THREADS = t.map(String); } catch { /* fallback */ }
    const { data: past } = await sb.from("zone_radio_scripts").select("date,script").eq("person", "us").lt("date", date).order("date", { ascending: false }).limit(60);
    const nightsSince = (past || []).filter((p: any) => p.date >= FIRST_V3).length; const thread = THREADS[nightsSince % THREADS.length];
    const recentStars = (past || []).slice(0, 3).map((p: any) => { const i = String(p.script || "").indexOf("[[The stars]]"); if (i < 0) return ""; return String(p.script).slice(i + 13).trim().split("\n").find((l: string) => l.trim()) || ""; }).filter(Boolean).join("\n") || "none";
    // tonight's reading: the next section of the series (the same one again if tonight was already logged)
    const { data: total } = await sb.from("zone_us_series").select("n").eq("series", SERIES).order("n", { ascending: false }).limit(1);
    const N = total?.[0]?.n || 0;
    const { data: lastLog } = await sb.from("zone_us_series_log").select("date,n").eq("series", SERIES).order("date", { ascending: false }).limit(1);
    let n = 1; if (lastLog?.[0]) n = lastLog[0].date === date ? lastLog[0].n : lastLog[0].n + 1; if (n > N) n = N; // the series ends on its last night; the next one is chosen with Claire
    const { data: rd0 } = await sb.from("zone_us_series").select("n,title,body,source").eq("series", SERIES).eq("n", n).maybeSingle();
    const reading = rd0 ? `Night ${rd0.n} of ${N}. Section: ${rd0.title}. Source: ${rd0.source}.\nTEXT (read in full, word for word):\n${rd0.body}` : "none";
    log.push(`thread ${nightsSince % THREADS.length}/${THREADS.length} · reading ${n}/${N}${birdie.startsWith("at camp") ? " · birdie at camp" : ""}`);
    const cWrap = txt(rc.Evening).trim();
    const messages = [`Tonight is ${longDate(date)}. Tomorrow is ${longDate(tomorrow)}.`,
      "TODAY (use at most one line, and only if something is genuinely notable):", `Claire's Day Wrap: ${cWrap || "none"}\nClaire, as facts: ${dayFacts(rc, date)}\nVictoria, as facts: ${dayFacts(rv, date)}\nThe Us feed today: ${feedToday}`,
      "US TOMORROW (evening plans as a couple):", usTomorrow,
      "TOMORROW · CLAIRE'S EVENTS:", evTomorrow(rc), "TOMORROW · CLAIRE'S FIRST WORK MEETING (time only):", firstWork,
      "TOMORROW · VICTORIA'S EVENTS:", evTomorrow(rv), "TOMORROW'S WEATHER:", txt(rc["Tomorrow Weather"]) || txt(rv["Tomorrow Weather"]) || "unknown",
      "BIRDIE TONIGHT:", birdie,
      "CHART NOTES (verified; use only these):", CHART, "TONIGHT'S SKY:", String(sky), "TONIGHT'S THREAD:", thread, "RECENT STARS (opening lines of the last few nights; don't repeat them):", recentStars,
      "TONIGHT'S READING:", reading,
      "SCORES TO KEEP QUIET:", spoil, "PRIVATE (never mention):", PRIVATE,
      "Write tonight's episode now."];
    const ai = await fetch(`${BASE}/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ key: "us.radio", person: "us", messages, thinking: false }) }).then((r) => r.json());
    if (!ai?.ok || !ai.text) throw new Error(`writer: ${ai?.error || "no text"}`); log.push(`writer ${ai.out}t ${Math.round(ai.ms / 1000)}s`);
    const lines = ai.text.trim().split("\n"); const ne: number[] = []; for (let i = 0; i < lines.length && ne.length < 2; i++) if (lines[i].trim()) ne.push(i);
    const title = (lines[ne[0]] || "Zone Radio · Us").trim().replace(/^#+\s*/, "").slice(0, 80), summary = (lines[ne[1]] || "").trim(), script = lines.slice((ne[1] ?? 0) + 1).join("\n").trim();
    // the reading must be read in full; check the script carries each paragraph's opening words
    let readingOk = true; if (rd0) { const probes = rd0.body.split(/\n\n/).map((p: string) => p.split(/\s+/).slice(0, 5).join(" ").toLowerCase()).filter((p: string) => p.length > 8); const low = script.toLowerCase().replace(/\s+/g, " "); const missing = probes.filter((p: string) => !low.includes(p)); readingOk = missing.length <= Math.max(1, Math.floor(probes.length * 0.1)); log.push(`reading check ${probes.length - missing.length}/${probes.length}`); }
    const rr = await fetch(`${BASE}/zone-radio`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${ANON}` }, body: JSON.stringify({ person: "us", date, title, summary, script, dry }) });
    const rd = await rr.json().catch(() => ({})); log.push(`zone-radio ${rr.status}`);
    if (!dry && rd0 && rr.ok && readingOk) await sb.from("zone_us_series_log").upsert({ date, series: SERIES, n }, { onConflict: "date" });
    return json({ ok: rr.ok, date, dry, title, summary, words: script.split(/\s+/).length, thread, reading: rd0 ? `${rd0.n}. ${rd0.title}` : null, reading_ok: readingOk, radio: dry ? { url: rd.url, seconds: rd.seconds, voice: rd.voice, chapters: rd.chapter_starts, skipped: rd.skipped_lines } : rd, script: dry ? script : undefined, log, ms: Date.now() - t0 });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e), log }, 500); }
});
