// zone-notify v7 (Dec 1, Us projects step 9): projects. ?part=project (x-zone-key, sent by zone-projects v3) { person, by, project:{id,name}, item:{...} }
// pushes "<by> added to <project>" to that person, on their "projects" switch, at most once an hour per project, and opens the project
// (index.html#pj-<id>). The tick adds: 18:00-18:20, one push for each visit tomorrow in a project the person is on (active, visits switched on,
// speak.notify on), with its time and the open questions linked to it, opening that visit (#pj-<id>.v-<visit id>). Held updates are never read.
// Also v7: no personal address in the file. The VAPID subject is the app's URL (or zone_config vapid_subject); a session's person comes from zone_people only.
// v5 (Nov 12: no meeting reminder for a work-calendar block of four hours or more — all-day office hours, a hold; Claire's backdrop rule. The line stays on Work Week; only the push is skipped.
// v4 Nov 9: plan — at 20:00-20:20 on nights before a weekday, if tomorrow's Top 3 isn't picked, one push that opens the app at
// #plan-tomorrow (the evening ritual sheet); switch key "plan". v3 Nov 2: prep — the morning "Your Zone is ready" adds "· Prep ready for N meetings" when Alice prepped today's meetings
// (zone_prep, kind event), and a meeting reminder for a prepped meeting ends "· prep ready"; v2 Oct 31: birdie — at 18:30-18:50, if Birdie's dinner isn't logged by either of them (Claire's Birdie Meals or the shared
// BirdieToday setting) and she isn't at camp (zone_config birdie_away), one nudge each, on their "birdie" switch; v1 Oct 30):
// web push for the Zone app (Safari home-screen app on iPhone, any modern browser elsewhere).
//   POST ?part=subscribe   (Bearer = the person's Supabase session) { subscription: {endpoint, keys:{p256dh,auth}}, ua }  -> saves it
//   POST ?part=unsubscribe (Bearer) { endpoint }
//   POST ?part=test        (Bearer) -> sends "Notifications are on" to that person's devices
//   POST ?part=send        (x-zone-key) { person, key?, title, body, url?, tag? }  -> sends, if that person's switch for key is on
//   POST ?part=tick        (x-zone-key) -> the trigger clock, run by pg_cron every 5 minutes:
//        brief    6:00-11:00  once the day's brief is on the row (body = the vibe line)
//        meeting  5-15 min before each meeting on today's Work Week (not before a block of four hours or more, v5)
//        water    15:00-15:20 if water is under half the day's target
//        birdie   18:30-18:50 if Birdie's dinner isn't logged by anyone and she's home (v2)
//        plan     20:00-20:20 Sun-Thu, if tomorrow's Top 3 isn't picked (v4)
//        tonight  21:00-21:20 if something's still open (meds, the daily reading, tomorrow's Top 3, water)
//   Each fires at most once per person per day per key (zone_notify_log). Switches: each person's Settings "Notify" row (key|on/off).
//   VAPID keys live in zone_config (vapid_public / vapid_private). Dead subscriptions (404/410) are removed.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
const TZ = "America/Chicago";
const APP_URL = "https://sharpbaet.github.io/the-zone/index.html";
const LOGS: Record<string, string> = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699" };
const NOTIFY: Record<string, string> = { claire: "409ef44532cf810ea38cea71fb058ebc", victoria: "409ef44532cf81788c3ccd82d3aae9cc" };
const SETTINGS_DB = "0dedda3c14784c82a33fe1c886e10acc"; // Zone Settings (Claire's), where the shared BirdieToday row lives
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-zone-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const NK = () => (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
const NH = () => ({ Authorization: `Bearer ${NK()}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" });
const txt = (p: any) => (p?.rich_text || p?.title || []).map((t: any) => t.plain_text || "").join("");
const nowCT = () => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }; };
const hm = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; const h12 = ((h + 11) % 12) + 1; return `${h12}${mm ? ":" + String(mm).padStart(2, "0") : ""}${h < 12 ? "am" : "pm"}`; };
const pnorm = (t: string) => String(t || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 60); // v3
let vapidReady = false;
async function vapid() { if (vapidReady) return; const { data } = await sb.from("zone_config").select("key,value").in("key", ["vapid_public", "vapid_private", "vapid_subject"]); const m = Object.fromEntries((data || []).map((r: any) => [r.key, r.value])); webpush.setVapidDetails(m.vapid_subject || "https://sharpbaet.github.io/the-zone/", m.vapid_public, m.vapid_private); /* v7: the push contact is the app's address (or zone_config vapid_subject), so no personal address lives in this file */ vapidReady = true; }
async function personFromBearer(req: Request) { const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (!token) return null; const { data } = await sb.auth.getUser(token); const email = String(data?.user?.email || "").toLowerCase(); if (!email) return null; const { data: p } = await sb.from("zone_people").select("person").eq("email", email).maybeSingle(); return p?.person || null; } // v7: zone_people only (as zone-projects does); the hard-coded fallback address is gone
async function switches(person: string) { try { const r = await fetch(`https://api.notion.com/v1/pages/${NOTIFY[person]}`, { headers: NH() }); const j = await r.json(); const o: Record<string, boolean> = {}; txt(j.properties?.Value).split(/\n+/).forEach((l: string) => { const [k, v] = l.trim().split("|"); if (k) o[k.trim()] = (v || "on").trim() !== "off"; }); return o; } catch { return {}; } }
async function push(person: string, msg: { title: string; body: string; url?: string; tag?: string }) {
  await vapid(); const { data: subs } = await sb.from("zone_push_subs").select("*").eq("person", person); let sent = 0;
  for (const s of subs || []) {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title: msg.title, body: msg.body, url: msg.url || APP_URL, tag: msg.tag || "zone" }), { TTL: 3600 }); sent++; await sb.from("zone_push_subs").update({ last_ok: new Date().toISOString(), fails: 0 }).eq("endpoint", s.endpoint); }
    catch (e: any) { const code = e?.statusCode; if (code === 404 || code === 410) await sb.from("zone_push_subs").delete().eq("endpoint", s.endpoint); else await sb.from("zone_push_subs").update({ fails: (s.fails || 0) + 1 }).eq("endpoint", s.endpoint); }
  }
  return sent;
}
async function once(person: string, date: string, key: string) { const { error } = await sb.from("zone_notify_log").insert({ person, date, key }); return !error; } // false = already sent today
async function todayRow(person: string, date: string) { const r = await fetch(`https://api.notion.com/v1/databases/${LOGS[person]}/query`, { method: "POST", headers: NH(), body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) }); const j = await r.json(); return j.results?.[0]?.properties || null; }
// v2: is Birdie's dinner owed tonight? (home, and nobody has logged it)
async function birdieDinnerOwed(date: string): Promise<boolean> {
  try { const { data } = await sb.from("zone_config").select("value").eq("key", "birdie_away").maybeSingle(); const a = JSON.parse(data?.value || "null"); if (a?.from && a?.until && a.from <= date && date <= a.until) return false; } catch { /* home */ }
  try { const row = await todayRow("claire", date); if (row && /dinner/i.test(txt(row["Birdie Meals"]))) return false; } catch { /* */ }
  try { const r = await fetch(`https://api.notion.com/v1/databases/${SETTINGS_DB}/query`, { method: "POST", headers: NH(), body: JSON.stringify({ filter: { property: "Setting", title: { equals: "BirdieToday" } }, page_size: 1 }) }); const j = await r.json(); const v = txt(j.results?.[0]?.properties?.Value); if (v.split(/\n+/).some((l: string) => l.startsWith(`${date}|dinner|`))) return false; } catch { /* */ }
  return true;
}
// v7: tomorrow's visits for one person (projects they are on, active, visits on, notify on), with open questions per visit
async function visitsTomorrow(person: string, tom: string) {
  const { data: ps } = await sb.from("zone_projects").select("id,name,sections,speak,status,members").contains("members", [person]).eq("status", "active");
  const live = (ps || []).filter((p: any) => p.speak?.notify !== false && (p.sections || []).some((s: any) => s.key === "visits" && s.on)); if (!live.length) return [];
  const { data: vs } = await sb.from("zone_project_items").select("id,project_id,title,date,start_at,status").in("project_id", live.map((p: any) => p.id)).eq("section", "visits").eq("date", tom);
  const out: any[] = [];
  for (const v of vs || []) { if (v.status === "cancelled" || v.status === "done") continue; const p = live.find((x: any) => x.id === v.project_id); const qon = (p.sections || []).some((s: any) => s.key === "questions" && s.on);
    let qs = 0; if (qon) { const { count } = await sb.from("zone_project_items").select("id", { count: "exact", head: true }).eq("section", "questions").eq("link_id", v.id).eq("status", "open"); qs = count || 0; }
    out.push({ p, v, qs }); }
  return out;
}
const cap = (s: string) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
async function projectPush(b: any) {
  const person = String(b.person || ""), by = String(b.by || ""), p = b.project || {}, it = b.item || {}; if (!LOGS[person] || !p.id || person === by) return { ok: false, error: "bad project push" };
  const sw = await switches(person); if (sw.projects === false) return { ok: true, skipped: "switched off" };
  const { date } = nowCT(); const hour = new Date().toISOString().slice(0, 13); if (!(await once(person, date, `pj:${p.id}:${hour}`))) return { ok: true, skipped: "already told this hour" };
  const what = it.section === "updates" ? (it.reply ? "replied" : "shared an update") : it.section === "visits" ? "added a visit" : it.section === "questions" ? "added a question" : "added a paper";
  let body = String(it.body || it.title || "").replace(/\s+/g, " ").trim(); if (it.section === "visits" && it.date) { const d = new Date(it.date + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }); body = `${it.title || "Visit"} · ${d}`; }
  if (body.length > 140) body = body.slice(0, 139) + "…";
  const n = await push(person, { title: `${cap(by)} ${what} · ${String(p.name || "a project").slice(0, 60)}`, body, url: `${APP_URL}#pj-${p.id}`, tag: `pj-${p.id}` });
  return { ok: true, sent: n };
}
async function tick() {
  const { date, min } = nowCT(); const out: any = {};
  const birdieWindow = min >= 18 * 60 + 30 && min <= 18 * 60 + 50; const dinnerOwed = birdieWindow ? await birdieDinnerOwed(date) : false;
  const tomD = new Date(date + "T12:00:00Z"); tomD.setUTCDate(tomD.getUTCDate() + 1); const tomWd = tomD.getUTCDay(); const tomName = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][tomWd]; // v4
  for (const person of Object.keys(LOGS)) {
    const { count } = await sb.from("zone_push_subs").select("endpoint", { count: "exact", head: true }).eq("person", person); if (!count) { out[person] = "no devices"; continue; }
    const sw = await switches(person); const on = (k: string) => sw[k] !== false;
    if (on("projects") && min >= 18 * 60 && min <= 18 * 60 + 20) { try { const tom = tomD.toISOString().slice(0, 10); for (const { p, v, qs } of await visitsTomorrow(person, tom)) { if (!(await once(person, date, `pjv:${v.id}`))) continue; const tm = v.start_at ? new Date(v.start_at).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }) : ""; await push(person, { title: `Tomorrow · ${String(p.name).slice(0, 60)}`, body: [String(v.title || "Visit") + (tm ? ` at ${tm}` : ""), qs ? `${qs} question${qs === 1 ? "" : "s"} ready` : "No questions yet. Add any tonight?"].join(" · "), url: `${APP_URL}#pj-${p.id}.v-${v.id}`, tag: `pjv-${v.id}` }); out[`${person}:visits`] = (out[`${person}:visits`] || 0) + 1; } } catch (e) { out[`${person}:visits`] = String((e as Error).message || e); } } // v7
    const row = await todayRow(person, date); if (!row) { out[person] = "no row yet"; continue; } const did: string[] = [];
    const vibe = txt(row.Vibe).trim(); const water = typeof row.Water?.number === "number" ? row.Water.number : 0;
    const tomEmpty = !txt(row.Tomorrow).trim() || /^none$/i.test(txt(row.Tomorrow).trim());
    let preps: string[] = []; try { const { data } = await sb.from("zone_prep").select("title").eq("person", person).eq("date", date).eq("kind", "event"); preps = (data || []).map((x: any) => pnorm(x.title)); } catch { /* none */ } // v3
    if (on("brief") && vibe && min >= 6 * 60 && min <= 11 * 60 && await once(person, date, "brief")) { await push(person, { title: "Your Zone is ready", body: preps.length ? `${vibe} · Prep ready for ${preps.length} meeting${preps.length === 1 ? "" : "s"}` : vibe, tag: "brief" }); did.push("brief"); }
    if (on("meeting")) { for (const l of txt(row["Work Week"]).split(/\n+/)) { const [d, s, e, title] = l.split("|"); if (d !== date || !s) continue; const sm = Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5)); const em = e && /^\d{2}:\d{2}/.test(e) ? Number(e.slice(0, 2)) * 60 + Number(e.slice(3, 5)) : sm; if (em - sm >= 240) continue; /* v5: a backdrop (four hours or more) gets no reminder */ const lead = sm - min; if (lead >= 5 && lead <= 15 && await once(person, date, `meet:${s}`)) { const t = String(title || "Meeting").trim(); await push(person, { title: `In ${lead} min · ${hm(sm)}`, body: preps.includes(pnorm(t)) ? `${t} · prep ready` : t, tag: `meet-${s}` }); did.push(`meet ${s}`); } } }
    if (on("water") && min >= 15 * 60 && min <= 15 * 60 + 20 && water < 4 && await once(person, date, "water")) { await push(person, { title: "Water check", body: water ? `${water} glasses so far. A bottle now gets you to half.` : "Nothing logged yet today. A bottle now?", tag: "water" }); did.push("water"); }
    if (on("birdie") && dinnerOwed && await once(person, date, "birdie")) { await push(person, { title: "Birdie’s dinner?", body: "Nobody’s logged it yet. Tap to log it once she’s fed.", tag: "birdie" }); did.push("birdie"); }
    // v4: the evening ritual — two minutes to set tomorrow, only before a weekday and only if nothing's picked
    if (on("plan") && tomWd >= 1 && tomWd <= 5 && tomEmpty && min >= 20 * 60 && min <= 20 * 60 + 20 && await once(person, date, "plan")) { await push(person, { title: `${tomName} in two minutes`, body: "Three are lined up for tomorrow. Tap to accept or swap.", url: `${APP_URL}#plan-tomorrow`, tag: "plan" }); did.push("plan"); }
    if (on("tonight") && min >= 21 * 60 && min <= 21 * 60 + 20) { const left: string[] = []; if (typeof row.Meds?.number === "number" ? row.Meds.number !== 1 : true) left.push("meds"); try { const R = JSON.parse(txt(row.Recovery) || "null"); const rn = parseInt(txt(row["Recovery Read"])) || 0; if (R?.n && rn < R.n) left.push("the daily reading"); } catch { /* */ } if (tomEmpty) left.push("tomorrow’s Top 3"); if (water < 8) left.push("water");
      if (left.length && await once(person, date, "tonight")) { await push(person, { title: `${left.length} left tonight`, body: left.join(" · "), tag: "tonight" }); did.push("tonight"); } }
    out[person] = did.length ? did : "nothing due";
  }
  return { ok: true, date, min, out };
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const part = new URL(req.url).searchParams.get("part") || ""; const body: any = await req.json().catch(() => ({}));
    if (part === "subscribe" || part === "unsubscribe" || part === "test") {
      const person = await personFromBearer(req); if (!person) return json({ error: "not signed in" }, 401);
      if (part === "subscribe") { const s = body.subscription || {}; if (!s.endpoint || !s.keys?.p256dh || !s.keys?.auth) return json({ error: "bad subscription" }, 400); await sb.from("zone_push_subs").upsert({ endpoint: s.endpoint, person, p256dh: s.keys.p256dh, auth: s.keys.auth, ua: String(body.ua || "").slice(0, 200), fails: 0 }, { onConflict: "endpoint" }); return json({ ok: true, person }); }
      if (part === "unsubscribe") { await sb.from("zone_push_subs").delete().eq("endpoint", String(body.endpoint || "")).eq("person", person); return json({ ok: true }); }
      const n = await push(person, { title: "Notifications are on", body: "This is how the Zone will tap you on the shoulder.", tag: "test" }); return json({ ok: n > 0, sent: n });
    }
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    if (part === "send") { const person = String(body.person || ""); if (!LOGS[person]) return json({ error: "unknown person" }, 400); if (body.key) { const sw = await switches(person); if (sw[body.key] === false) return json({ ok: true, skipped: "switched off" }); } const n = await push(person, { title: String(body.title || "The Zone"), body: String(body.body || ""), url: body.url, tag: body.tag }); return json({ ok: true, sent: n }); }
    if (part === "tick") return json(await tick());
    if (part === "project") return json(await projectPush(body)); // v7
    if (part === "dinner-check") { const { date } = nowCT(); return json({ ok: true, date, owed: await birdieDinnerOwed(date) }); } // v2: for testing
    return json({ error: "unknown part" }, 400);
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
