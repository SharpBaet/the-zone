// (copied from zone-facts Oct 16 for Victoria's brief; adds the WSL and UWCL) Verified schedules and results from ESPN's public feeds (no key), for whatever teams Claire lists in Zone Settings.
// Teams in leagues ESPN doesn't cover here (like the USWNT) are left to the researchers. Any failure -> that team is skipped.
const TZ = "America/Chicago";
const LEAGUES: Record<string, { sport: string; league: string }> = {
  "wnba": { sport: "basketball", league: "wnba" }, "nba": { sport: "basketball", league: "nba" },
  "nfl": { sport: "football", league: "nfl" }, "college football": { sport: "football", league: "college-football" },
  "men's college basketball": { sport: "basketball", league: "mens-college-basketball" }, "women's college basketball": { sport: "basketball", league: "womens-college-basketball" },
  "mlb": { sport: "baseball", league: "mlb" }, "nhl": { sport: "hockey", league: "nhl" },
  "nwsl": { sport: "soccer", league: "usa.nwsl" }, "mls": { sport: "soccer", league: "usa.1" }, "premier league": { sport: "soccer", league: "eng.1" },
  "wsl": { sport: "soccer", league: "eng.w.1" }, "women's super league": { sport: "soccer", league: "eng.w.1" }, "uwcl": { sport: "soccer", league: "uefa.wchampions" },
};
const ALIAS: Record<string, string> = { "ncaaf": "college football", "sec": "college football", "cfb": "college football", "epl": "premier league", "ncaab": "men's college basketball", "ncaaw": "women's college basketball" };
const DEFAULT_TEAMS = [["WNBA", "Dallas Wings"], ["WNBA", "Washington Mystics"], ["NWSL", "Houston Dash"], ["NFL", "New Orleans Saints"], ["College football", "Texas Longhorns"]];
const when = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso)).replace(/[\u202f\u00a0]/g, " ").replace(",", "").replace(":00", "").replace(" AM", "am").replace(" PM", "pm");
const score = (c: any) => String(c?.score?.displayValue ?? c?.score ?? "").trim();
const norm = (s: string) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
async function get(url: string) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 7000);
  try { const r = await fetch(url, { signal: ctl.signal, headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15", Accept: "application/json" } }); return r.ok ? await r.json() : null; } catch { return null; } finally { clearTimeout(t); }
}
const rosterCache = new Map<string, any[]>();
async function findTeam(sport: string, league: string, name: string) {
  const k = `${sport}/${league}`;
  if (!rosterCache.has(k)) { const d = await get(`https://site.api.espn.com/apis/site/v2/sports/${sport}/${league}/teams?limit=1000`); rosterCache.set(k, (d?.sports?.[0]?.leagues?.[0]?.teams || []).map((x: any) => x.team)); }
  const list = rosterCache.get(k)!; const q = norm(name);
  return list.find((t) => [t.displayName, `${t.location} ${t.name}`, t.name, t.abbreviation].some((x) => norm(x) === q))
    || list.find((t) => norm(t.displayName).includes(q))
    || list.find((t) => q.includes(norm(t.name)) && q.includes(norm(t.location)))
    || null;
}
async function team(label: string, name: string) {
  const key = ALIAS[label.toLowerCase()] || label.toLowerCase(); const L = LEAGUES[key];
  if (!L) return { skip: true };
  const found = await findTeam(L.sport, L.league, name);
  if (!found) return { missing: `${name} (${label})` };
  const base = `https://site.api.espn.com/apis/site/v2/sports/${L.sport}/${L.league}/teams/${found.id}/schedule`;
  const urls = L.sport === "soccer" ? [base, `${base}?fixture=true`] : [base, `${base}?seasontype=3`];
  const pages = await Promise.all(urls.map(get));
  const seen = new Set<string>(); const events: any[] = [];
  for (const p of pages) for (const e of p?.events || []) { if (!seen.has(e.id)) { seen.add(e.id); events.push(e); } }
  if (!events.length) return { missing: `${name} (${label}, no schedule right now)` };
  events.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const shape = (e: any) => {
    const comp = e.competitions?.[0] || {}; const cs = comp.competitors || [];
    const us = cs.find((c: any) => String(c.team?.id) === String(found.id) || c.id === String(found.id)) || cs[0];
    const them = cs.find((c: any) => c !== us) || {};
    const done = !!(comp.status?.type?.completed ?? e.status?.type?.completed);
    const tv = (comp.broadcasts || []).map((b: any) => b.media?.shortName || b.names?.[0]).filter(Boolean)[0] || null;
    const opp = them.team?.shortDisplayName || them.team?.displayName || "TBD";
    const base = { date: when(e.date), opponent: opp, home_away: us?.homeAway === "home" ? "home" : "away", note: comp.notes?.[0]?.headline || null };
    if (!done) return { ...base, tv };
    const won = us?.winner === true ? "W" : them?.winner === true ? "L" : (score(us) && score(us) === score(them) ? "D" : "");
    return { ...base, result: `${won} ${score(us)}-${score(them)}`.trim() };
  };
  const now = Date.now();
  const past = events.filter((e) => (e.competitions?.[0]?.status?.type?.completed) || Date.parse(e.date) < now - 5 * 3600e3);
  const future = events.filter((e) => !past.includes(e));
  const last = past.length ? shape(past[past.length - 1]) : null, next = future.length ? shape(future[0]) : null;
  const say = (g: any, kind: string) => g ? `${kind} ${g.result ? g.result + " " : ""}${g.home_away === "home" ? "vs" : "at"} ${g.opponent}, ${g.date} CT${g.tv ? " · " + g.tv : ""}${g.note ? " · " + g.note : ""}` : "";
  return { team: found.displayName, league: label, line: [say(last, "last"), say(next, "next")].filter(Boolean).join(" | "), last_game: last, next_game: next };
}
export async function sportsFacts(teams?: { league: string; name: string }[]) {
  const list = Array.isArray(teams) && teams.length ? teams.map((t) => [t.league || "", t.name || ""]) : DEFAULT_TEAMS;
  const out = await Promise.all(list.slice(0, 20).map(([l, n]) => team(l, n).catch(() => ({ missing: `${n} (${l})` }))));
  const missing = out.filter((x: any) => x.missing).map((x: any) => x.missing);
  return {
    source: "ESPN official schedule feed, pulled this morning. Use these results and next games over the research notes; for any of her teams missing here, fall back to the notes.",
    teams: out.filter((x: any) => x.team),
    check: missing.length ? `Couldn't find on ESPN: ${missing.join(", ")}` : "All teams found",
  };
}
