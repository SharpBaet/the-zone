// @ts-nocheck
// zone-sky core: today's sky for The Zone, computed (no web search). Uses astronomy-engine.
// Exports skyNotes(A, now) so the same code runs under Node (tests) and Deno (edge function).
const SIGNS = ["Aries","Taurus","Gemini","Cancer","Leo","Virgo","Libra","Scorpio","Sagittarius","Capricorn","Aquarius","Pisces"];
const ELEMENT = { Aries:"fire", Leo:"fire", Sagittarius:"fire", Taurus:"earth", Virgo:"earth", Capricorn:"earth", Gemini:"air", Libra:"air", Aquarius:"air", Cancer:"water", Scorpio:"water", Pisces:"water" };
const TZ = "America/Chicago";
const norm = (x) => ((x % 360) + 360) % 360;
const sign = (lon) => SIGNS[Math.floor(norm(lon) / 30)];
const DAY = 86400000;
const day = (d) => d.toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "numeric", day: "numeric" });
const time = (d) => d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).replace(":00", "").replace(" ", "").toLowerCase();
const short = (d) => d.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });

function phaseName(angle) {
  const a = norm(angle);
  if (a < 7 || a >= 353) return "New Moon";
  if (a < 83) return "Waxing Crescent";
  if (a < 97) return "First Quarter";
  if (a < 173) return "Waxing Gibbous";
  if (a < 187) return "Full Moon";
  if (a < 263) return "Waning Gibbous";
  if (a < 277) return "Last Quarter";
  return "Waning Crescent";
}

export function skyNotes(A, now = new Date()) {
  const moonLon = (t) => A.EclipticGeoMoon(t).lon;
  const lon = (body, t) => A.Ecliptic(A.GeoVector(body, t, true)).elon;
  const speed = (body, t) => { let d = lon(body, new Date(t.getTime() + DAY / 2)) - lon(body, new Date(t.getTime() - DAY / 2)); if (d > 180) d -= 360; if (d < -180) d += 360; return d; };

  // local (Central) calendar day boundaries
  const ymd = now.toLocaleDateString("en-CA", { timeZone: TZ });
  const offsetMin = (() => { const s = now.toLocaleString("en-US", { timeZone: TZ, timeZoneName: "shortOffset" }); const m = s.match(/GMT([+-]\d+)(?::(\d+))?/); return m ? Number(m[1]) * 60 + Math.sign(Number(m[1])) * Number(m[2] || 0) : -300; })();
  const start = new Date(Date.parse(ymd + "T00:00:00Z") - offsetMin * 60000);
  const noon = new Date(start.getTime() + 12 * 3600000);

  // the moon: phase and sign (noon Central), plus any sign change during the day
  const angle = A.MoonPhase(noon);
  const illum = Math.round(A.Illumination(A.Body.Moon, noon).phase_fraction * 100);
  const mSign = sign(moonLon(noon));
  let ingress = null;
  for (let h = 1; h <= 24; h++) { const a = new Date(start.getTime() + (h - 1) * 3600000), b = new Date(start.getTime() + h * 3600000);
    if (sign(moonLon(a)) !== sign(moonLon(b))) { let lo = a.getTime(), hi = b.getTime(); for (let k = 0; k < 12; k++) { const mid = (lo + hi) / 2; sign(moonLon(new Date(mid))) === sign(moonLon(a)) ? (lo = mid) : (hi = mid); } ingress = { at: new Date(hi), from: sign(moonLon(a)), to: sign(moonLon(b)) }; } }
  const moonPhase = `${phaseName(angle)} in ${mSign}`;

  // the Sun and the faster planets by sign
  const sunSign = sign(lon(A.Body.Sun, noon));
  const planets = [["Mercury", A.Body.Mercury], ["Venus", A.Body.Venus], ["Mars", A.Body.Mars], ["Jupiter", A.Body.Jupiter], ["Saturn", A.Body.Saturn]];
  const where = planets.map(([n, b]) => ({ n, sign: sign(lon(b, noon)), retro: speed(b, noon) < 0 }));

  // new or full moon, and eclipses, in the next 7 days
  const ahead = [];
  for (const [deg, name] of [[0, "New Moon"], [180, "Full Moon"]]) { const t = A.SearchMoonPhase(deg, start, 8); if (t && t.date.getTime() - start.getTime() <= 8 * DAY) ahead.push({ at: t.date, text: `${name} in ${sign(moonLon(t.date))} · ${day(t.date)} ${time(t.date)}` }); }
  try { const le = A.SearchLunarEclipse(start); if (le && le.peak.date.getTime() - start.getTime() <= 8 * DAY) ahead.push({ at: le.peak.date, text: `Lunar eclipse (${le.kind}) · ${day(le.peak.date)} ${time(le.peak.date)}` }); } catch {}
  try { const se = A.SearchGlobalSolarEclipse(start); if (se && se.peak.date.getTime() - start.getTime() <= 8 * DAY) ahead.push({ at: se.peak.date, text: `Solar eclipse (${se.kind}) · ${day(se.peak.date)}` }); } catch {}
  ahead.sort((a, b) => a.at - b.at);

  // Mercury: retrograde window and its shadow, from the stations (where its apparent motion reverses)
  const stations = [];
  let prev = speed(A.Body.Mercury, new Date(noon.getTime() - 70 * DAY));
  for (let d = -69; d <= 160; d++) { const t = new Date(noon.getTime() + d * DAY), s = speed(A.Body.Mercury, t);
    if ((prev >= 0) !== (s >= 0)) { let lo = t.getTime() - DAY, hi = t.getTime(); for (let k = 0; k < 20; k++) { const mid = (lo + hi) / 2; (speed(A.Body.Mercury, new Date(mid)) >= 0) === (prev >= 0) ? (lo = mid) : (hi = mid); } stations.push({ at: new Date(hi), kind: s < 0 ? "retro" : "direct" }); }
    prev = s; }
  let merc = "";
  const nowT = noon.getTime();
  for (let i = 0; i < stations.length - 1; i++) {
    const S = stations[i], E = stations[i + 1]; if (S.kind !== "retro" || E.kind !== "direct") continue;
    const Ls = lon(A.Body.Mercury, S.at), Le = lon(A.Body.Mercury, E.at);
    // shadow: when Mercury first reaches the degree where it will station direct, until it returns to where it stationed retrograde
    let preStart = null, postEnd = null;
    for (let d = 0; d < 40; d++) { const t = new Date(S.at.getTime() - d * DAY); let x = lon(A.Body.Mercury, t) - Le; if (x > 180) x -= 360; if (x < -180) x += 360; if (x < 0) { preStart = new Date(t.getTime() + DAY); break; } }
    for (let d = 0; d < 40; d++) { const t = new Date(E.at.getTime() + d * DAY); let x = lon(A.Body.Mercury, t) - Ls; if (x > 180) x -= 360; if (x < -180) x += 360; if (x > 0) { postEnd = t; break; } }
    const range = `${short(S.at)} to ${short(E.at)} in ${sign(Ls) === sign(Le) ? sign(Ls) : sign(Ls) + " back into " + sign(Le)}`;
    if (nowT >= S.at.getTime() && nowT <= E.at.getTime()) { merc = `Mercury is retrograde now (${range})${postEnd ? `, shadow clears ${short(postEnd)}` : ""}`; break; }
    if (preStart && nowT >= preStart.getTime() && nowT < S.at.getTime()) { merc = `Mercury is in its pre-retrograde shadow; retrograde ${range}`; break; }
    if (postEnd && nowT > E.at.getTime() && nowT <= postEnd.getTime()) { merc = `Mercury is direct but still in its post-retrograde shadow until ${short(postEnd)}`; break; }
    if (S.at.getTime() > nowT) { merc = `Mercury is direct · next retrograde ${range}${preStart ? ` (shadow from ${short(preStart)})` : ""}`; break; }
  }
  if (!merc) merc = "Mercury is direct";

  // her chart: Aquarius sun, Cancer moon, Scorpio rising (sign-level, never anything else)
  const HER = { Aquarius: "her Aquarius sun", Cancer: "her Cancer moon", Scorpio: "her Scorpio rising" };
  const touches = [];
  if (HER[mSign]) touches.push(`The moon is in ${mSign}, the sign of ${HER[mSign]}`);
  else if (ELEMENT[mSign] === "water") touches.push(`The moon is in a water sign, the same element as her Cancer moon and Scorpio rising`);
  else if (ELEMENT[mSign] === "air") touches.push(`The moon is in an air sign, the same element as her Aquarius sun`);
  if (HER[sunSign]) touches.push(`The Sun is in ${sunSign}, the sign of ${HER[sunSign]}`);
  for (const p of where) if (HER[p.sign] && ["Mercury", "Venus", "Mars"].includes(p.n)) touches.push(`${p.n} is in ${p.sign}, moving through ${HER[p.sign]}`);
  if (sign(lon(A.Body.Sun, noon)) === "Leo" || mSign === "Leo") touches.push(`Leo sits opposite her Aquarius sun`);

  const retro = where.filter((p) => p.retro && p.n !== "Mercury").map((p) => `${p.n} (in ${p.sign})`);
  const lines = [
    `MOON: ${moonPhase} · ${illum}% lit${ingress ? ` · moves from ${ingress.from} into ${ingress.to} at ${time(ingress.at)}` : ""}`,
    `SUN: in ${sunSign}`,
    `MERCURY: ${merc}`,
    `OTHER RETROGRADES: ${retro.length ? retro.join(", ") : "none"}`,
    `PLANETS BY SIGN: ${where.map((p) => `${p.n} ${p.sign}${p.retro ? " (retrograde)" : ""}`).join(", ")}`,
    `NEXT 7 DAYS: ${ahead.length ? ahead.map((a) => a.text).join(" · ") : "no new moon, full moon, or eclipse"}`,
    `HER CHART (Aquarius sun, Cancer moon, Scorpio rising; mention no other placements): ${touches.length ? touches.join(". ") + "." : "nothing in today's sky lands directly on her three signs"}`,
    `SOURCE: computed from astronomical positions for Austin, Central time, so it is exact; do not add other transits.`,
  ];
  return { moon_phase: moonPhase, text: lines.join("\n") };
}
