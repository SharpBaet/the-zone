// zone-weather: a small, live weather snapshot for the dashboard (no AI). Called hourly by Make; the result is saved to the Daily Log.
// v2 (Oct 16): travel-aware, plus a forecast endpoint for the morning brief and the Day Wrap.
// v3 (Oct 18): the snapshot also carries the day's UV by hour (uvh: [[hour, uv], ...] 6am-8pm), uvNow, uvMax and uvPeakH,
//   for the UV band on the dashboard's day shape. Paw fields are unchanged (the dashboard no longer shows them).
// v4 (Oct 20): ?part=push&person=victoria (x-zone-key) writes the snapshot to that person's Daily Log row (Weather Now) itself;
//   pg_cron runs it hourly for Victoria, since Make's hourly weather scenario only writes Claire's row.
//   GET/POST (no part)                                  -> the hourly snapshot, same shape as before
//   GET ?part=forecast&date=YYYY-MM-DD&days=1-3          -> Open-Meteo's own JSON shape (daily + hourly, Fahrenheit, Central time),
//                                                          so the brief and the Day Wrap can swap their direct Open-Meteo call for this URL
//   &place=City, ST (testing only)                       -> use that place for every day
// Travel: a Time Off line with a place ("2026-10-23 to 2026-10-27 · Vacation · vacation · New Orleans, LA") moves that day's weather
// to the place. The setting is read live from Notion (NOTION_KEY) so a trip added today counts, falling back to zone_time_off.
// Each day in a forecast uses its own place, so a trip that starts tomorrow only changes tomorrow. Times stay in Central to match
// the rest of the Zone. Responses never include the place name or coordinates (the anon key is public in the app, so anything
// returned here is effectively public). If the travel lookup fails, it falls back to Austin, the way it always worked.
const TZ = "America/Chicago";
const HOME = { lat: 30.22, lon: -97.78 };
const TIME_OFF_PAGE = "3faef44532cf81789d09fe58b4f4f226"; // Zone Settings · Time Off
const PUSH_DB: Record<string, string> = { victoria: "527e1637bdc64a7f9c905713893ea699" }; // v4: whose Daily Log gets Weather Now from ?part=push
const DAILY = "temperature_2m_max,temperature_2m_min,apparent_temperature_max,precipitation_probability_max,uv_index_max,sunrise,sunset";
const HOURLY = "temperature_2m,apparent_temperature,uv_index";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const nowURL = (c: { lat: number; lon: number }) => `https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lon}&current=temperature_2m,apparent_temperature,weather_code,is_day&hourly=temperature_2m,uv_index,precipitation_probability&daily=temperature_2m_max,temperature_2m_min,sunset&temperature_unit=fahrenheit&timezone=America%2FChicago&forecast_days=1`;
async function get(url: string, headers: Record<string, string> = {}, ms = 8000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { headers, signal: ctl.signal }); return r.ok ? await r.json() : null; } catch { return null; } finally { clearTimeout(t); }
}
const addD = (iso: string, n: number) => { const t = new Date(iso + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const todayCT = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });

// --- where is Claire on a given day? (same Time Off line format zone-settings parses)
type Stretch = { s: string; e: string; place: string | null };
function parseTimeOff(text: string): Stretch[] {
  const out: Stretch[] = [];
  for (const l of str(text).split(/\n+/).map((x) => x.trim()).filter(Boolean)) {
    const m = l.match(/^(\d{4}-\d{2}-\d{2})(?:\s*(?:to|–|—)\s*(\d{4}-\d{2}-\d{2}))?\s*(?:·\s*(.*))?$/i);
    if (!m) continue;
    let [a, b] = [m[1], m[2] || m[1]]; if (b < a) [a, b] = [b, a];
    const bits = str(m[3]).split(/\s*·\s*/).map((x) => x.trim()).filter(Boolean);
    out.push({ s: a, e: b, place: bits.slice(2).join(", ").slice(0, 120) || null });
  }
  return out;
}
async function timeOff(): Promise<Stretch[]> {
  const key = (Deno.env.get("NOTION_TOKEN") || Deno.env.get("NOTION_KEY") || "").trim();
  if (key) {
    const p = await get(`https://api.notion.com/v1/pages/${TIME_OFF_PAGE}`, { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28" }, 5000);
    if (p?.properties?.Value) return parseTimeOff((p.properties.Value.rich_text || []).map((t: any) => str(t?.plain_text)).join(""));
  }
  try {
    const { createClient } = await import("npm:@supabase/supabase-js@2");
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data } = await sb.from("zone_time_off").select("start_date,end_date,place");
    return (data || []).map((r: any) => ({ s: str(r.start_date), e: str(r.end_date), place: r.place || null }));
  } catch { return []; }
}
const STATES: Record<string, string> = Object.fromEntries("AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming".split("|").map((x) => [x.slice(0, 2), x.slice(3)]));
const GEO = new Map<string, { lat: number; lon: number } | null>();
async function geocode(place: string) {
  const k = place.toLowerCase(); if (GEO.has(k)) return GEO.get(k)!;
  const [city, ...rest] = place.split(",").map((x) => x.trim());
  const q = rest.join(" ").trim(); const want = (STATES[q.toUpperCase()] || q).toLowerCase();
  const r = await get(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=10&language=en&format=json`);
  const res = (r?.results || []) as any[];
  const pick = !res.length ? null : (want && res.find((x) => [x.admin1, x.country, x.country_code].some((v) => str(v).toLowerCase() === want))) || res[0];
  const out = pick ? { lat: Number(pick.latitude), lon: Number(pick.longitude) } : null;
  GEO.set(k, out); return out;
}
async function coordsFor(date: string, list: Stretch[], override: string) {
  const place = override || list.find((x) => x.place && x.s <= date && x.e >= date)?.place || "";
  if (!place) return { ...HOME, away: false };
  const c = await geocode(place);
  return c ? { ...c, away: true } : { ...HOME, away: false };
}

// --- forecast in Open-Meteo's shape, one place per day
async function forecast(date: string, days: number, override: string) {
  const dates = Array.from({ length: days }, (_, i) => addD(date, i));
  const list = override ? [] : await timeOff();
  const coords = await Promise.all(dates.map((d) => coordsFor(d, list, override)));
  const url = (c: { lat: number; lon: number }) => `https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lon}&daily=${DAILY}&hourly=${HOURLY}&temperature_unit=fahrenheit&timezone=America%2FChicago&start_date=${dates[0]}&end_date=${dates[dates.length - 1]}`;
  const keyOf = (c: { lat: number; lon: number }) => `${c.lat},${c.lon}`;
  const uniq = [...new Map(coords.map((c) => [keyOf(c), c])).values()];
  const got = new Map<string, any>();
  await Promise.all(uniq.map(async (c) => got.set(keyOf(c), await get(url(c)))));
  let base = got.get(keyOf(coords[0]));
  if (!base && keyOf(coords[0]) !== keyOf(HOME)) base = await get(url(HOME)); // trip lookup failed: Austin, as before
  if (!base) return null;
  base = structuredClone(base);
  dates.forEach((d, i) => {
    const src = got.get(keyOf(coords[i])); if (!src || keyOf(coords[i]) === keyOf(coords[0])) return;
    const di = (base.daily?.time || []).indexOf(d), si = (src.daily?.time || []).indexOf(d);
    if (di >= 0 && si >= 0) for (const k of Object.keys(base.daily)) if (k !== "time" && Array.isArray(src.daily[k])) base.daily[k][di] = src.daily[k][si];
    (base.hourly?.time || []).forEach((t: string, hi: number) => {
      if (!t.startsWith(d)) return; const sj = (src.hourly?.time || []).indexOf(t); if (sj < 0) return;
      for (const k of Object.keys(base.hourly)) if (k !== "time" && Array.isArray(src.hourly[k])) base.hourly[k][hi] = src.hourly[k][sj];
    });
  });
  delete base.latitude; delete base.longitude; delete base.elevation;
  return base;
}

// WMO weather codes -> words + emoji (day/night)
function sky(code: number, day: boolean) {
  if (code === 0) return day ? ["☀️", "clear"] : ["🌙", "clear"];
  if (code <= 2) return day ? ["🌤️", "partly cloudy"] : ["☁️", "partly cloudy"];
  if (code === 3) return ["☁️", "cloudy"];
  if (code === 45 || code === 48) return ["🌫️", "foggy"];
  if (code >= 51 && code <= 57) return ["🌦️", "drizzle"];
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return ["🌧️", "rain"];
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ["🌨️", "snow"];
  if (code >= 95) return ["⛈️", "storms"];
  return ["🌡️", "weather"];
}
const hr12 = (h: number) => `${((h + 11) % 12) + 1}${h < 12 || h === 24 ? "am" : "pm"}`;
async function snapshot(override: string) {
  let c = await coordsFor(todayCT(), override ? [] : await timeOff(), override);
  let w = await get(nowURL(c));
  if (!w && c.away) w = await get(nowURL(HOME)); // trip lookup failed: Austin, as before
  if (!w) return json({ error: "open-meteo unavailable" }, 502);
  const nowParts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  const date = `${nowParts.year}-${nowParts.month}-${nowParts.day}`, hNow = Number(nowParts.hour);
  const cur0 = w.current || {}; const [emoji, desc] = sky(Number(cur0.weather_code), cur0.is_day === 1);
  const H = w.hourly || {}; const hours = (H.time || []).map((t: string, i: number) => ({ h: Number(t.slice(11, 13)), temp: Number(H.temperature_2m?.[i]), uv: Number(H.uv_index?.[i] ?? 0), rain: Number(H.precipitation_probability?.[i] ?? 0) }));
  const pave = (x: { temp: number; uv: number }) => Math.round(x.temp + 5 + x.uv * 5.5);
  // paw: pavement estimate now, and when that changes (6am to 9pm only)
  const walkable = hours.filter((x: any) => x.h >= Math.max(6, hNow) && x.h <= 21);
  const cur = hours.find((x: any) => x.h === hNow); const pNow = cur ? pave(cur) : null;
  let paw = "", pawState = "safe";
  if (pNow !== null) {
    if (pNow >= 110) {
      pawState = pNow >= 125 ? "unsafe" : "caution";
      const next = walkable.find((x: any) => x.h > hNow && pave(x) < 110);
      paw = next ? `paw-safe from ${hr12(next.h)}` : "pavement stays hot today";
    } else {
      const hot = walkable.find((x: any) => x.h > hNow && pave(x) >= 110);
      paw = hot ? `paw-safe until ${hr12(hot.h)}` : "paw-safe the rest of the day";
    }
  }
  // rain: the next 6 hours
  const soon = hours.filter((x: any) => x.h > hNow && x.h <= hNow + 6);
  const wet = soon.find((x: any) => x.rain >= 40);
  const rain = wet ? `rain likely around ${hr12(wet.h)} (${wet.rain}%)` : "";
  // UV by hour for the day shape (v3)
  const dayH = hours.filter((x: any) => x.h >= 6 && x.h <= 20 && isFinite(x.uv));
  const uvh = dayH.map((x: any) => [x.h, Math.round(x.uv * 10) / 10]);
  const peak = dayH.reduce((a: any, x: any) => (x.uv > a.uv ? x : a), { h: 13, uv: 0 });
  const D = w.daily || {};
  const updated = new Date().toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).replace(" ", "").toLowerCase();
  return json({
    date, t: Math.round(Number(cur0.temperature_2m)), feels: Math.round(Number(cur0.apparent_temperature)), emoji, desc,
    hi: Math.round(Number(D.temperature_2m_max?.[0])), lo: Math.round(Number(D.temperature_2m_min?.[0])),
    rain, paw, pawState, pave: pNow, uvNow: cur ? Math.round(cur.uv) : null, uvMax: Math.round(peak.uv), uvPeakH: peak.h, uvh, updated, at: new Date().toISOString(),
  });
}
// v4: write the snapshot to a person's Daily Log row (Weather Now)
async function push(person: string, req: Request) {
  const { createClient } = await import("npm:@supabase/supabase-js@2");
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
  if (!data?.value || req.headers.get("x-zone-key") !== data.value) return json({ error: "not allowed" }, 401);
  const db = PUSH_DB[person]; if (!db) return json({ error: "unknown person" }, 400);
  const snap = await (await snapshot("")).json(); if (snap?.error) return json(snap, 502);
  const key = (Deno.env.get("NOTION_TOKEN") || Deno.env.get("NOTION_KEY") || "").trim(); const H = { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
  const q = await fetch(`https://api.notion.com/v1/databases/${db}/query`, { method: "POST", headers: H, body: JSON.stringify({ filter: { property: "Date", date: { equals: snap.date } }, page_size: 1 }) });
  const row = (await q.json())?.results?.[0]; if (!row) return json({ ok: false, reason: `no row for ${snap.date} yet` });
  const r = await fetch(`https://api.notion.com/v1/pages/${row.id}`, { method: "PATCH", headers: H, body: JSON.stringify({ properties: { "Weather Now": { rich_text: [{ text: { content: JSON.stringify(snap) } }] } } }) });
  return json({ ok: r.ok, person, date: snap.date, t: snap.t, updated: snap.updated });
}

Deno.serve(async (req) => {
  try {
    const url = new URL(req.url);
    const override = str(url.searchParams.get("place")).slice(0, 120);
    if (url.searchParams.get("part") === "push") return await push(str(url.searchParams.get("person") || "victoria").toLowerCase(), req);
    if (url.searchParams.get("part") === "forecast") {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(str(url.searchParams.get("date"))) ? str(url.searchParams.get("date")) : todayCT();
      const days = Math.min(3, Math.max(1, Number(url.searchParams.get("days")) || 1));
      const f = await forecast(date, days, override);
      return f ? json(f) : json({ error: "open-meteo unavailable" }, 502);
    }
    return await snapshot(override);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
