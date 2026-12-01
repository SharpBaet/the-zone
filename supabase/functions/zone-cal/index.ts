// zone-cal (Oct 16, v4: quote-safe JSON for Notion; v3: on-calendar = same day + a shared distinctive word; v2: raw paths for the relay): the dashboard's calendar helper, through the Make "calendar relay" (scenario 6665122), which uses
// Claire's existing Google Calendar connection. The relay's address and token live in the private table zone_config.
//   POST { tool: "create_event" | "update_event", args }  (Authorization: Bearer <her Supabase session>)
//     create_event args = the Google Calendar connector's shape: { summary, startTime, endTime (local, no offset),
//       timeZone?, description?, location?, calendarId? }  -> only her personal calendar (REDACTED_CLAIRE_EMAIL)
//     update_event args = { eventId, startTime, endTime, timeZone?, calendarId? } -> moves an event (the walk mover's Undo)
//   POST ?part=appts  (no session needed; runs a few times a day from pg_cron)
//     Appointment emails from the last 14 days of inbox runs (zone_inbox, account _triage, cat "appointment"), upcoming
//     only, each checked against her personal and Fam calendars, written to the Zone Settings row "Inbox Appointments".
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago", ME = "REDACTED_CLAIRE_EMAIL";
const FAM = "REDACTED_FAM_CALENDAR_ID";
const APPT_ROW = "3fbef44532cf81c49c39d9f513795764";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...CORS } });
const sb = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function relay(method: string, url: string, body?: unknown) {
  const { data } = await sb().from("zone_config").select("key,value").in("key", ["cal_relay_url", "cal_relay_token"]);
  const cfg = Object.fromEntries((data || []).map((r: any) => [r.key, r.value]));
  if (!cfg.cal_relay_url || !cfg.cal_relay_token) throw new Error("calendar relay isn't configured");
  const r = await fetch(cfg.cal_relay_url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: cfg.cal_relay_token, method, url, body: body ? JSON.stringify(body) : "" }) });
  const t = await r.text();
  if (t.trim() === "Accepted") throw new Error("the calendar relay didn't answer (Google may have refused the request)");
  try { return JSON.parse(t); } catch { throw new Error(`calendar relay: ${t.slice(0, 120)}`); }
}
// Make's API-call module encodes the path and query itself, so values go through raw (encoding here doubles it: 404s)
const enc = (v: string) => v;
// "2026-10-21T12:00:00" local Central -> offset form for Google
function offsetFor(local: string) {
  const guess = new Date(local + "Z"); // treat as UTC to find Central's offset that day
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "shortOffset" }).formatToParts(guess);
  const off = (parts.find((p) => p.type === "timeZoneName")?.value || "GMT-5").replace("GMT", "");
  const m = off.match(/^([+-])(\d{1,2})(?::?(\d{2}))?$/); return m ? `${m[1]}${m[2].padStart(2, "0")}:${m[3] || "00"}` : "-05:00";
}
const withOff = (local: string) => (/[zZ]|[+-]\d{2}:\d{2}$/.test(local) ? local : `${local.length === 16 ? local + ":00" : local}${offsetFor(local)}`);

async function createEvent(a: any) {
  const cal = a.calendarId || ME; if (cal !== ME && cal !== "primary") throw new Error("only your personal calendar");
  if (!a.summary || !a.startTime || !a.endTime) throw new Error("summary, startTime and endTime are required");
  const ev: any = { summary: String(a.summary).slice(0, 200), start: { dateTime: withOff(a.startTime), timeZone: a.timeZone || TZ }, end: { dateTime: withOff(a.endTime), timeZone: a.timeZone || TZ } };
  if (a.description) ev.description = String(a.description).slice(0, 2000); if (a.location) ev.location = String(a.location).slice(0, 300);
  const r = await relay("POST", `/v3/calendars/${enc(ME)}/events`, ev);
  if (!r?.id) throw new Error("Google didn't create the event");
  return { payload: { text: JSON.stringify({ id: r.id, htmlLink: r.htmlLink || "", summary: r.summary || ev.summary }) } };
}
async function updateEvent(a: any) {
  const cal = a.calendarId || ME; if (cal !== ME && cal !== "primary") throw new Error("only your personal calendar");
  if (!a.eventId || !a.startTime || !a.endTime) throw new Error("eventId, startTime and endTime are required");
  const r = await relay("PATCH", `/v3/calendars/${enc(ME)}/events/${enc(a.eventId)}`, { start: { dateTime: withOff(a.startTime), timeZone: a.timeZone || TZ }, end: { dateTime: withOff(a.endTime), timeZone: a.timeZone || TZ } });
  if (!r?.id) throw new Error("Google didn't move the event");
  return { payload: { text: JSON.stringify({ id: r.id }) } };
}

// ---- appointments from the inbox ----
// the dashboard reads Notion text with backslashes stripped, so the stored JSON must never need escapes:
// straight quotes become curly, backslashes become slashes, and line breaks become spaces (same trick as zone-index)
const safe = (v: string) => String(v || "").replace(/\\/g, "/").replace(/"([^"]*)"/g, "\u201c$1\u201d").replace(/"/g, "\u201d").replace(/[\r\n\t]+/g, " ").trim();
const STOPW = new Set(["appointment", "appointments", "reminder", "reminders", "confirmation", "confirmed", "confirm", "scheduled", "schedule", "upcoming", "your", "with", "from", "the", "and", "for", "clinic", "office", "health", "center", "group", "llc", "inc", "via", "team", "noreply", "notifications",
  "calendar", "invite", "invitation", "time", "central", "noon", "date", "location", "austin", "texas", "please", "visit", "today", "tomorrow", "this", "that", "will", "have",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "january", "february", "march", "april", "june", "july", "august", "september", "october", "november", "december"]);
const words = (s: string) => (String(s || "").toLowerCase().match(/[a-z][a-z'-]{3,}/g) || []).filter((w) => !STOPW.has(w));
const ctNow = () => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` }; };
const label = (date: string, hm: string) => { const d = new Date(date + "T12:00:00Z"); const dd = `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]} ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  if (!hm) return dd; const [h, m] = hm.split(":").map(Number); return `${dd} · ${((h + 11) % 12) + 1}${m ? ":" + String(m).padStart(2, "0") : ""}${h < 12 ? "am" : "pm"}`; };
export function pickAppts(rows: any[], today: string, nowHm: string) {
  const seen = new Map<string, any>();
  for (const row of rows) for (const it of (Array.isArray(row?.items) ? row.items : [])) {
    if (String(it?.cat || "").toLowerCase() !== "appointment") continue;
    const m = String(it?.when || "").match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?/); if (!m) continue;
    const date = m[1], hm = m[2] ? m[2].padStart(5, "0") : "";
    if (date < today || (date === today && hm && hm < nowHm)) continue;
    const sender = safe(String(it?.sender || "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").slice(0, 60) || "Appointment";
    const k = `${date} ${hm}|${sender.toLowerCase()}`; if (seen.has(k)) continue;
    seen.set(k, { k, sender, title: /appointment|appt/i.test(sender) ? sender : `${sender} appointment`, summary: safe(it?.summary).slice(0, 160), date, time: hm, label: label(date, hm) });
  }
  return [...seen.values()].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).slice(0, 12);
}
export function markOnCal(appts: any[], events: any[]) {
  const evs = events.map((e: any) => ({ s: String(e?.summary || ""), at: e?.start?.dateTime ? Date.parse(e.start.dateTime) : NaN, day: String(e?.start?.dateTime || e?.start?.date || "").slice(0, 10) }));
  for (const a of appts) {
    // same day and at least one distinctive shared word (from the sender or the email's summary). Time alone never counts:
    // her calendar is full of routine events, so "something starts at noon" proves nothing (Oct 16 false matches).
    const w = [...new Set(words(`${a.sender} ${a.summary}`))];
    const hit = evs.find((e) => e.day === a.date && w.some((x) => words(e.s).includes(x)));
    a.on_cal = !!hit; if (hit) a.cal = safe(hit.s).slice(0, 80);
  }
  return appts;
}
async function buildAppts() {
  const { date: today, hm } = ctNow();
  const since = new Date(Date.parse(today + "T12:00:00Z") - 14 * 86400e3).toISOString().slice(0, 10);
  const { data: rows } = await sb().from("zone_inbox").select("items,run_date").eq("account", "_triage").gte("run_date", since).order("run_date", { ascending: false });
  const appts = pickAppts(rows || [], today, hm);
  let events: any[] = [], note = "";
  if (appts.length) {
    const last = appts[appts.length - 1].date;
    const tMin = withOff(`${today}T00:00:00`), tMax = withOff(`${new Date(Date.parse(last + "T12:00:00Z") + 86400e3).toISOString().slice(0, 10)}T23:59:00`);
    for (const cal of [ME, FAM]) {
      try { const r = await relay("GET", `/v3/calendars/${enc(cal)}/events?timeMin=${enc(tMin)}&timeMax=${enc(tMax)}&singleEvents=true&maxResults=250&fields=${enc("items(summary,start)")}`); events = events.concat(r?.items || []); }
      catch (e) { note = `couldn't read a calendar: ${String((e as Error).message || e)}`; }
    }
    markOnCal(appts, events);
  }
  const value = JSON.stringify({ at: new Date().toISOString(), items: appts });
  const key = Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN");
  const chunks: string[] = []; for (let i = 0; i < value.length; i += 1900) chunks.push(value.slice(i, i + 1900));
  const w = await fetch(`https://api.notion.com/v1/pages/${APPT_ROW}`, { method: "PATCH", headers: { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: JSON.stringify({ properties: { Value: { rich_text: chunks.map((c) => ({ text: { content: c } })) } } }) });
  return { ok: w.ok, appts: appts.length, on_cal: appts.filter((a) => a.on_cal).length, events_read: events.length, ...(note ? { note } : {}), ...(w.ok ? {} : { notion: w.status }) };
}

if (import.meta.main) Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const part = new URL(req.url).searchParams.get("part") || "";
    if (part === "appts") return json(await buildAppts());
    if (req.method !== "POST") return json({ error: { code: "method", message: "POST only" } }, 405);
    // calendar actions need her signed-in session, same as zone-api
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!).auth.getUser(token);
    if (!u?.user || String(u.user.email || "").toLowerCase() !== ME) return json({ error: { code: "not_signed_in", message: "Sign in to change your calendar." } }, 401);
    const { tool, args } = await req.json().catch(() => ({}));
    if (tool === "create_event") return json(await createEvent(args || {}));
    if (tool === "update_event") return json(await updateEvent(args || {}));
    return json({ error: { code: "unknown_tool", message: `zone-cal doesn't do ${tool}` } }, 400);
  } catch (e) { return json({ error: { code: "failed", message: String((e as Error).message || e) } }, 500); }
});
