// zone-us v8 (Nov 18, "Night bugs engine" chat): E1 followed teams are explicit per-person lists matched on the team's exact name
// (no more regex: "texas" matched Texas College, Texas St, Texas Southern; "aggies" matched NC A&T). Each tonight game now carries
// mc (Claire follows a team in it) and mv (Victoria does); mine = mc || mv, kept for the live app. E2: ?part=scores rebuilds only
// tonight (and tonight_at) inside Us Week, leaving the rest of the JSON untouched; the full build also writes tonight_at. E3: the
// same-slot merge stems a trailing "s" so "Claire sessions" and "Joint Session w/ Laura" merge.
// v5 (Oct 20; v5: who owns each event comes from Us · Settings · Fam Events (zone-owners' decisions) plus Fam Owners corrections, and the same event under two names at the same time is merged; v4: copies Victoria's Birdie walks and meals from Us · Settings · Birdie Today into Claire's Daily Log row so Birdie's history stays whole; v2: an event naming the other person counts as shared; games: one line per shared team, team lines only; v3: tonight = every game today in the leagues they follow, from ESPN scoreboards): the data behind the Us tab, built from both Daily Logs and the shared Us · List, written to Us · Settings · Us Week.
//   POST (x-zone-key) or run by pg_cron every two hours. No AI, nothing guessed.
//   POST ?part=scores (x-zone-key): tonight only, every 15 minutes in the evening (pg_cron zone-us-scores).
// -> Us Week Value = JSON { at, today, days: [{ date, label, shared:[{t,title}], claire:[...], victoria:[...] }], list: [...], games: [...], tonight: [...], tonight_at }
// Ownership: an event on both people's days is shared ("ours"); on one person's day only, it's theirs. Each brief already keeps the
// other person's Fam appointments off its own day (zone-owners), so this falls out of the two rows. Today comes from each row's
// Forecast timeline, the next six days from Week Events (Claire: "Tue 10/20 · 9-10am · Title"; Victoria: "2026-10-21|10-10:30am|Title|event").
// Games: lines from either Sports section that mention a team they both follow.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const DB = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699", us: "f4ea835d08b84a10a93ecdd0a7a186e2" };
const US_WEEK = "3ffef44532cf8183b142f35deea1fc68";
const BIRDIE_TODAY = "3ffef44532cf81328d53cd4a402fd5be"; // v4: Us · Settings · Birdie Today
const FAM_EVENTS = "400ef44532cf81388a07de29c80af48e", FAM_OWNERS = "3ffef44532cf819284abc0153a93d6da"; // v5
const SHARED_TEAMS = /\b(dash|longhorns|texas(?! a&m)|wings|saints|mystics|uswnt)\b/i;
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const sb = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const NK = () => (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
async function notion(path: string, init: RequestInit = {}) {
  const r = await fetch(`https://api.notion.com/v1${path}`, { ...init, headers: { Authorization: `Bearer ${NK()}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" } });
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`notion ${r.status}: ${d?.message || ""}`); return d;
}
const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("");
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const addD = (d: string, n: number) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const label = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "numeric", day: "numeric" }).replace(",", "");
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// "7:30-8:30am", "9am-12pm", "all day" -> start minutes (or -1 for all day)
function startMin(t: string) {
  const m = t.trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/);
  if (!m) { const one = t.trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)/); if (!one) return /all day/.test(t) ? -1 : null; let h = Number(one[1]) % 12; if (one[3] === "pm") h += 12; return h * 60 + Number(one[2] || 0); }
  const ap = m[3] || m[6]; let h = Number(m[1]) % 12; if (ap === "pm") h += 12;
  let s = h * 60 + Number(m[2] || 0); const e = (Number(m[4]) % 12 + (m[6] === "pm" ? 12 : 0)) * 60 + Number(m[5] || 0);
  if (!m[3] && s > e) s -= 12 * 60; return s;
}
const SKIP = /^(🎯|⏱️|🧘|🐕|↷|work block|prep for)|\bwork block\b|mindful moment|birdie adventure/i;
type Ev = { date: string; t: string; s: number; title: string };
function todayFrom(forecast: string, date: string): Ev[] {
  const out: Ev[] = [];
  for (const raw of forecast.split(/\n+/)) {
    const l = raw.replace(/\*\*/g, "").trim(); const i = l.indexOf(" · "); if (i < 0) continue;
    const t = l.slice(0, i).trim(), title = l.slice(i + 3).trim(); const s = startMin(t);
    if (s === null || !title || SKIP.test(title) || SKIP.test(l)) continue;
    out.push({ date, t, s, title });
  }
  return out;
}
function weekFrom(week: string, year: number): Ev[] {
  const out: Ev[] = [];
  for (const raw of week.split(/\n+/)) {
    const l = raw.trim(); if (!l) continue;
    if (/^\d{4}-\d{2}-\d{2}\|/.test(l)) { const [d, t, title, kind] = l.split("|"); if (kind === "work" || !title) continue; const s = startMin(t); if (s === null) continue; out.push({ date: d, t, s, title: title.trim() }); continue; }
    const m = l.match(/^\w{3} (\d{1,2})\/(\d{1,2}) · ([^·]+) · (.+)$/); if (!m) continue;
    const d = `${year}-${String(m[1]).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}`; const s = startMin(m[3]); if (s === null) continue;
    out.push({ date: d, t: m[3].trim(), s, title: m[4].trim() });
  }
  return out;
}
// v3: today's games in the leagues they follow (ESPN public scoreboards, no key). Pro women's leagues and the NFL: every game.
// College: only ranked teams or theirs. Their own teams are marked (v8: mc for Claire, mv for Victoria, mine for either).
const LEAGUES = [
  { lg: "WNBA", e: "🏀", path: "basketball/wnba" }, { lg: "NWSL", e: "⚽", path: "soccer/usa.nwsl" }, { lg: "WSL", e: "⚽", path: "soccer/eng.w.1" },
  { lg: "UWCL", e: "⚽", path: "soccer/uefa.wchampions" }, { lg: "NFL", e: "🏈", path: "football/nfl" },
  { lg: "College football", e: "🏈", path: "football/college-football", q: "&groups=80&limit=300", college: true },
  { lg: "Women's college hoops", e: "🏀", path: "basketball/womens-college-basketball", q: "&groups=50&limit=300", college: true },
];
// v8: who follows which team. A team counts only when its whole name (normalized) is one of these, in one of the named leagues.
// Confirmed by Claire, Nov 18. To add a team, add its name as ESPN spells it (displayName, shortDisplayName or "location name").
type Team = { names: string[]; paths: string[] };
const SOCCER = ["soccer/usa.nwsl", "soccer/eng.w.1", "soccer/uefa.wchampions", "soccer/fifa.friendly.w", "soccer/fifa.wwc", "soccer/concacaf.w.gold"];
const COLLEGE = ["football/college-football", "basketball/womens-college-basketball"];
const T: Record<string, Team> = {
  longhorns: { names: ["texas longhorns"], paths: COLLEGE },
  saints: { names: ["new orleans saints"], paths: ["football/nfl"] },
  wings: { names: ["dallas wings"], paths: ["basketball/wnba"] },
  mystics: { names: ["washington mystics"], paths: ["basketball/wnba"] },
  dash: { names: ["houston dash"], paths: SOCCER },
  uswnt: { names: ["united states", "usa", "usa women", "united states women", "uswnt"], paths: SOCCER },
  spirit: { names: ["washington spirit"], paths: SOCCER },
  gotham: { names: ["gotham fc", "nj ny gotham fc", "ny nj gotham fc", "njny gotham fc", "gotham"], paths: SOCCER },
  thorns: { names: ["portland thorns fc", "portland thorns"], paths: SOCCER },
  angelcity: { names: ["angel city fc", "angel city"], paths: SOCCER },
  reign: { names: ["seattle reign fc", "seattle reign", "reign fc"], paths: SOCCER },
  arsenal: { names: ["arsenal", "arsenal women", "arsenal wfc", "arsenal fc women"], paths: SOCCER },
  chelsea: { names: ["chelsea", "chelsea women", "chelsea fc women", "chelsea fcw"], paths: SOCCER },
  aggies: { names: ["texas a m aggies"], paths: ["football/college-football"] }, // football only
  bills: { names: ["buffalo bills"], paths: ["football/nfl"] },
  tempo: { names: ["toronto tempo"], paths: ["basketball/wnba"] },
};
const FOLLOWS: Record<"claire" | "victoria", string[]> = {
  claire: ["longhorns", "saints", "wings", "mystics", "dash", "uswnt"],
  victoria: ["uswnt", "dash", "spirit", "gotham", "thorns", "angelcity", "reign", "arsenal", "chelsea", "longhorns", "aggies", "saints", "bills", "wings", "tempo", "mystics"],
};
const teamNames = (x: any) => [x?.team?.displayName, x?.team?.shortDisplayName, x?.team?.location && x?.team?.name ? `${x.team.location} ${x.team.name}` : ""].filter(Boolean).map((s: string) => norm(s));
const follows = (who: "claire" | "victoria", path: string, x: any) => { const ns = teamNames(x); return FOLLOWS[who].some((k) => T[k].paths.includes(path) && T[k].names.some((n) => ns.includes(n))); };
async function espn(url: string) { const c = new AbortController(); const t = setTimeout(() => c.abort(), 8000); try { const r = await fetch(url, { signal: c.signal, headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" } }); return r.ok ? await r.json() : null; } catch { return null; } finally { clearTimeout(t); } }
async function tonight(day: string) {
  const ymd = day.replace(/-/g, ""); const out: any[] = [];
  await Promise.all(LEAGUES.map(async (L) => {
    const d = await espn(`https://site.api.espn.com/apis/site/v2/sports/${L.path}/scoreboard?dates=${ymd}${L.q || ""}`);
    for (const ev of d?.events || []) {
      const c = ev.competitions?.[0] || {}; const cs = c.competitors || []; const home = cs.find((x: any) => x.homeAway === "home") || cs[0] || {}, away = cs.find((x: any) => x.homeAway === "away") || cs[1] || {};
      const nm = (x: any) => x?.team?.shortDisplayName || x?.team?.displayName || "TBD";
      const rank = (x: any) => { const r = Number(x?.curatedRank?.current); return r >= 1 && r <= 25 ? r : 0; };
      const mc = follows("claire", L.path, home) || follows("claire", L.path, away), mv = follows("victoria", L.path, home) || follows("victoria", L.path, away);
      const mine = mc || mv;
      if (L.college && !mine && !rank(home) && !rank(away)) continue;
      const when = new Date(ev.date); const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(when).map((x) => [x.type, x.value]));
      if (`${p.year}-${p.month}-${p.day}` !== day) continue;
      const s = Number(p.hour) * 60 + Number(p.minute); const st = c.status?.type || ev.status?.type || {};
      const tag = (x: any) => `${rank(x) ? "#" + rank(x) + " " : ""}${nm(x)}`;
      out.push({ lg: L.lg, e: L.e, s, name: `${tag(away)} at ${tag(home)}`, tv: (c.broadcasts || []).map((b: any) => b.names?.[0]).filter(Boolean)[0] || "", mine, mc, mv,
        state: st.state || "pre", detail: st.shortDetail || "", score: st.state && st.state !== "pre" ? `${nm(away)} ${away.score ?? ""}, ${nm(home)} ${home.score ?? ""}` : "" });
    }
  }));
  return out.sort((a, b) => a.s - b.s || (b.mine ? 1 : 0) - (a.mine ? 1 : 0)).slice(0, 40);
}
async function rowsFor(db: string, from: string) {
  const d = await notion(`/databases/${db}/query`, { method: "POST", body: JSON.stringify({ filter: { property: "Date", date: { on_or_after: addD(from, -1) } }, sorts: [{ property: "Date", direction: "descending" }], page_size: 3 }) });
  return d.results || [];
}
async function build(dry = false) {
  const day = today(); const year = Number(day.slice(0, 4));
  const [cr, vr, us] = await Promise.all([rowsFor(DB.claire, day), rowsFor(DB.victoria, day),
    notion(`/databases/${DB.us}/query`, { method: "POST", body: JSON.stringify({ filter: { or: [{ property: "Status", select: { equals: "Open" } }, { property: "Status", select: { equals: "Someday" } }] }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 60 }) }).catch(() => ({ results: [] }))]);
  const pick = (rs: any[]) => rs.find((r) => r.properties?.Date?.date?.start?.slice(0, 10) === day) || null;
  const C = pick(cr), Vv = pick(vr);
  const evs = (r: any) => r ? [...todayFrom(txt(r.properties?.Forecast), day), ...weekFrom(txt(r.properties?.["Week Events"]), year)] : [];
  const ce = evs(C), ve = evs(Vv);
  // v5: one owner per event, from zone-owners' recorded decisions (Fam Events) and her corrections (Fam Owners)
  const [fe, fo] = await Promise.all([notion(`/pages/${FAM_EVENTS}`).catch(() => null), notion(`/pages/${FAM_OWNERS}`).catch(() => null)]);
  let famEv: any[] = []; try { famEv = JSON.parse(txt(fe?.properties?.Value).replace(/\\(?=[{}\[\]:])/g, "")).events || []; } catch { famEv = []; }
  const ov = txt(fo?.properties?.Value).split(/\n+/).map((l: string) => l.split("|")).filter((x: string[]) => x.length >= 2 && /^(claire|victoria|both)$/i.test(x[0].trim())).map((x: string[]) => [x.slice(1).join("|").toLowerCase().trim(), x[0].trim().toLowerCase()]);
  // v8 (E3): a trailing "s" is dropped before comparing, so "sessions" and "session" match
  const W = (t: string) => new Set(norm(t).split(" ").map((w) => w.length > 4 ? w.replace(/s$/, "") : w).filter((w) => w.length >= 4));
  const overlap = (a: string, b: string) => { const A = W(a); for (const w of W(b)) if (A.has(w)) return true; return false; };
  const ovOwner = (t: string) => { const n = t.toLowerCase().replace(/\s+/g, " ").trim(); const o = ov.find(([k]) => n === k || n.startsWith(k)); return o ? o[1] : ""; };
  const famOf = (d: string, s: number, t: string) => famEv.find((r) => r.d === d && (norm(r.title) === norm(t) || (r.s === s && overlap(r.title, t))));
  const days = Array.from({ length: 7 }, (_, i) => addD(day, i)).map((d) => {
    const all: { t: string; s: number; title: string; owner: string; fam: boolean }[] = [];
    const add = (e: Ev, src: string) => {
      const f = famOf(d, e.s, e.title); const owner = ovOwner(f ? f.title : e.title) || (f ? f.owner : src);
      const dup = all.find((x) => x.s === e.s && (norm(x.title) === norm(e.title) || overlap(x.title, e.title)));
      if (dup) { if (f && !dup.fam) { dup.title = f.title; dup.owner = owner; dup.fam = true; } else if (owner === "both") dup.owner = "both"; return; }
      all.push({ t: e.t, s: e.s, title: f ? f.title : e.title, owner, fam: !!f });
    };
    ce.filter((x) => x.date === d).forEach((e) => add(e, /\b(victoria|vic|tiny)\b/i.test(e.title) ? "both" : "claire"));
    ve.filter((x) => x.date === d).forEach((e) => add(e, /\b(claire|papi)\b/i.test(e.title) ? "both" : "victoria"));
    const pick = (o: string) => all.filter((x) => x.owner === o).map((x) => ({ t: x.t, s: x.s, title: x.title, fam: x.fam })).sort((a, b) => a.s - b.s);
    const shared = pick("both"), claire = pick("claire"), victoria = pick("victoria");
    const eve = (l: any[]) => l.filter((x) => x.s >= 17 * 60);
    const se = eve(shared), cEv = eve(claire), vEv = eve(victoria);
    const status = se.length ? "together" : !cEv.length && !vEv.length ? "both free" : cEv.length && vEv.length ? "both busy" : cEv.length ? "claire busy" : "victoria busy";
    return { date: d, label: label(d), status, shared, claire, victoria };
  });
  const list = (us.results || []).map((r: any) => { const p = r.properties || {}; return { id: String(r.id).replace(/-/g, ""), n: txt(p.Name).trim(), k: p.Kind?.select?.name || "To-do", a: p.Area?.select?.name || "Us", by: p["Added By"]?.select?.name || "", s: p.Status?.select?.name || "Open", due: String(p.Due?.date?.start || "").slice(0, 10), star: !!p.Star?.checkbox }; }).filter((x: any) => x.n);
  const games: string[] = []; const seenG = new Set<string>();
  const CANON: Record<string, string> = { longhorns: "texas", texas: "texas", dash: "dash", wings: "wings", saints: "saints", mystics: "mystics", uswnt: "uswnt" };
  for (const r of [C, Vv]) for (const l of txt(r?.properties?.Sports).split(/\n+/)) { const s = l.trim(); if (!/^[^A-Za-z0-9\s]/u.test(s)) continue; const m = s.slice(0, 40).match(SHARED_TEAMS); if (!m || !/next|tonight|today|tomorrow|\d{1,2}\/\d{1,2}/i.test(s)) continue; const k = CANON[m[1].toLowerCase()] || m[1].toLowerCase(); if (seenG.has(k)) continue; seenG.add(k); games.push(s.slice(0, 220)); }
  const tn = await tonight(day).catch(() => []);
  // v4: Victoria's Birdie walks and meals -> Claire's row (Birdie Walks "time|spot", Walks count, Birdie Meals "kind|time")
  let birdie = 0;
  try {
    if (C && !dry) {
      const bt = await notion(`/pages/${BIRDIE_TODAY}`); const lines = txt(bt.properties?.Value).split(/\n+/).map((l) => l.split("|")).filter((a) => a.length >= 5 && a[0].trim() === day && a[4].trim() === "victoria");
      const walks = txt(C.properties?.["Birdie Walks"]).split(/\n+/).map((l) => l.trim()).filter(Boolean); const meals = txt(C.properties?.["Birdie Meals"]).split(/\n+/).map((l) => l.trim()).filter(Boolean);
      for (const a of lines) { const k = a[1].trim(), t = a[2].trim(), sp = a[3].trim();
        if (k === "walk" && sp && !walks.some((w) => w.toLowerCase() === `${t}|${sp}`.toLowerCase())) { walks.push(`${t}|${sp}`); birdie++; }
        if ((k === "breakfast" || k === "dinner") && !meals.some((m) => m.split("|")[0] === k)) { meals.push(`${k}|${t}`); birdie++; } }
      if (birdie) { const n = Math.max(Number(C.properties?.Walks?.number || 0), walks.length);
        await notion(`/pages/${C.id}`, { method: "PATCH", body: JSON.stringify({ properties: { "Birdie Walks": { rich_text: [{ text: { content: walks.join("\n") } }] }, "Birdie Meals": { rich_text: [{ text: { content: meals.join("\n") } }] }, Walks: { number: n } } }) }); }
    }
  } catch { /* history copy is best effort */ }
  return { at: new Date().toISOString(), today: day, have: { claire: !!C, victoria: !!Vv }, days, list, games: games.slice(0, 6), tonight: tn, tonight_at: new Date().toISOString(), birdie_copied: birdie };
}
const quote = (v: string) => v.replace(/\\/g, "/").replace(/"([^"]*)"/g, "“$1”").replace(/"/g, "”");
const safe = (o: any): any => typeof o === "string" ? quote(o) : Array.isArray(o) ? o.map(safe) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, safe(v)])) : o;
const chunks = (s: string) => { const rt: any[] = []; for (let i = 0; i < s.length && rt.length < 90; i += 1900) rt.push({ text: { content: s.slice(i, i + 1900) } }); return rt; };
// v8 (E2): tonight only. Reads Us Week, replaces tonight and tonight_at, writes the rest back as it was.
async function scores(dry: boolean) {
  const pg = await notion(`/pages/${US_WEEK}`); const raw = txt(pg.properties?.Value);
  let cur: any; try { cur = JSON.parse(raw); } catch { return { ok: false, skipped: "Us Week is not readable JSON; left alone" }; }
  const day = today();
  if (cur?.today !== day) return { ok: true, skipped: `Us Week is for ${cur?.today || "?"}, not ${day}; the next full build makes today's` };
  const tn = safe(await tonight(day).catch(() => []));
  const before = Array.isArray(cur.tonight) ? cur.tonight : [];
  if (!tn.length && before.length) return { ok: true, skipped: "no games came back (ESPN unreachable?); kept the last list" };
  const at = new Date().toISOString();
  const next: any = {}; for (const [k, v] of Object.entries(cur)) { if (k === "tonight_at") continue; next[k] = k === "tonight" ? tn : v; if (k === "tonight") next.tonight_at = at; }
  if (!("tonight" in cur)) { next.tonight = tn; next.tonight_at = at; }
  const s = JSON.stringify(next);
  if (s.length > 90 * 1900) return { ok: false, skipped: "too long to write" };
  if (!dry) await notion(`/pages/${US_WEEK}`, { method: "PATCH", body: JSON.stringify({ properties: { Value: { rich_text: chunks(s) } } }) });
  const live = tn.filter((g: any) => g.state === "in").length;
  return { ok: true, dry, tonight: tn.length, live, tonight_at: at, bytes: s.length, ...(dry ? { before: raw, after: s, games: tn } : {}) };
}
Deno.serve(async (req) => {
  try {
    const { data } = await sb().from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!data?.value || req.headers.get("x-zone-key") !== data.value) return json({ error: "not allowed" }, 401);
    const u = new URL(req.url); const dry = u.searchParams.get("dry") === "1";
    if (u.searchParams.get("part") === "scores") { const r = await scores(dry); return json(r, r.ok ? 200 : 500); }
    const out = safe(await build(dry)); const s = JSON.stringify(out);
    const rt = chunks(s);
    if (!dry) await notion(`/pages/${US_WEEK}`, { method: "PATCH", body: JSON.stringify({ properties: { Value: { rich_text: rt }, Check: { rich_text: [{ text: { content: `Built ${new Date().toLocaleString("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", minute: "2-digit" })} · ${out.list.length} list items · rows ${out.have.claire ? "C" : "-"}${out.have.victoria ? "V" : "-"}` } }] } } }) });
    return json(dry ? out : { ok: true, bytes: s.length, list: out.list.length, have: out.have });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
