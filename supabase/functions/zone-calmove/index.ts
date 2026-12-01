// zone-calmove v3 (Nov 13, "Feedback doc" chat): v2 plus moving or removing ANY event on a personal or the Fam calendar, by its Google id.
// v2 (Nov 12): a placed task's calendar event can be moved or removed.
// Each placed task owns ONE event whose id the Zone chooses itself: "pl" + the List page id (32 hex characters), so nothing has to remember it.
//   POST (Authorization: Bearer <user session>, or x-zone-key with person) { op: "place" | "remove", page_id, title, start, end, remind? }
//     start / end: "YYYY-MM-DDTHH:MM:SS" Central wall-clock; remind: minutes before, or null for none.
//   place  -> two requests, in order, to the Make "Calendar adds" webhook (zone_config.cal_hook_url, scenario 6742345, which ignores errors):
//             PATCH /events/<id> {times, title, status: confirmed}  (moves the event, or brings back one that was removed; 404 if there isn't one yet)
//             POST  /events      {id, times, title}                 (creates it the first time; 409 if it already exists)
//   remove -> PATCH /events/<id> {status: cancelled}  (the same as deleting it. A DELETE through the scenario failed quietly, because the
//             scenario always sends a JSON content type and a DELETE has no body.)
//   v3: { op: "event_move", event_id, cal: "me" | "fam", start, end }  -> PATCH /events/<event_id> {start, end}   (title and the rest untouched;
//                                                                         for one occurrence of a repeating event, pass that occurrence's id)
//       { op: "event_remove", event_id, cal: "me" | "fam" }           -> PATCH /events/<event_id> {status: cancelled}
// The signed-in person decides the calendar: "me" is Claire -> REDACTED_CLAIRE_EMAIL through her connection, Victoria -> her primary through hers;
// "fam" is the shared Fam calendar through Claire's connection (as zone-inbox does). Never the work calendar: there is no way to name it here.
// Each call is noted in zone_mail_actions (account "cal", action "me" or "fam") for the record.
import { createClient } from "npm:@supabase/supabase-js@2";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-zone-key, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...CORS } });
const WHEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
const FAM_CAL = "REDACTED_FAM_CALENDAR_ID";
const at = (t: string) => ({ dateTime: t.length === 16 ? t + ":00" : t, timeZone: "America/Chicago" });
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: cfg } = await sb.from("zone_config").select("key,value").in("key", ["zone_job_key", "cal_hook_url"]);
    const c: Record<string, string> = Object.fromEntries((cfg || []).map((r: any) => [r.key, r.value]));
    const b: any = await req.json().catch(() => ({}));
    let person = "";
    if (c.zone_job_key && req.headers.get("x-zone-key") === c.zone_job_key) person = String(b.person || "claire").toLowerCase();
    else { const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (jwt) { const { data: u } = await sb.auth.getUser(jwt); const email = String(u?.user?.email || "").toLowerCase(); if (email) { const { data: p } = await sb.from("zone_people").select("person").ilike("email", email).maybeSingle(); person = String(p?.person || "").toLowerCase(); } } }
    if (person !== "claire" && person !== "victoria") return json({ ok: false, error: "not allowed" }, 401);
    if (!c.cal_hook_url) return json({ ok: false, error: "calendar webhook is not set" }, 500);
    const op = String(b.op || "");
    const send = async (todo: any[], id: string, action: string) => {
      const h = await fetch(c.cal_hook_url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ todo }) });
      if (!h.ok) return json({ ok: false, error: `calendar webhook ${h.status}` }, 502);
      try { await sb.from("zone_mail_actions").insert({ key: `cal|${Date.now()}|${op}|${id}${person === "victoria" ? "|v" : ""}`, account: "cal", msg: id.slice(0, 200), action }); } catch { /* the note is best effort */ }
      return json({ ok: true, op, id, person });
    };
    if (op === "event_move" || op === "event_remove") { // v3
      const eid = String(b.event_id || ""); const which = String(b.cal || "");
      if (!/^[A-Za-z0-9_]{5,200}$/.test(eid) || (which !== "me" && which !== "fam")) return json({ ok: false, error: "event_id and cal (me or fam)?" }, 400);
      const mine = which === "me"; const cal = !mine ? FAM_CAL : person === "victoria" ? "primary" : "REDACTED_CLAIRE_EMAIL"; const conn = person === "victoria" && mine ? "victoria" : "claire";
      let body: any = { status: "cancelled" };
      if (op === "event_move") { const start = String(b.start || ""), end = String(b.end || ""); if (!WHEN.test(start) || !WHEN.test(end) || end <= start) return json({ ok: false, error: "start and end?" }, 400); body = { start: at(start), end: at(end) }; }
      return await send([{ cal, conn, method: "PATCH", path: "/" + eid, body: JSON.stringify(body) }], eid, which);
    }
    const pid = String(b.page_id || "").replace(/-/g, "").toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(pid)) return json({ ok: false, error: "page_id?" }, 400);
    const evid = "pl" + pid; const cal = person === "victoria" ? "primary" : "REDACTED_CLAIRE_EMAIL"; const conn = person === "victoria" ? "victoria" : "claire";
    let todo: any[] = [];
    if (op === "remove") todo = [{ cal, conn, method: "PATCH", path: "/" + evid, body: JSON.stringify({ status: "cancelled" }) }];
    else if (op === "place") {
      const title = String(b.title || "").replace(/\s+/g, " ").trim().slice(0, 200); const start = String(b.start || ""), end = String(b.end || "");
      if (!title || !WHEN.test(start) || !WHEN.test(end) || end <= start) return json({ ok: false, error: "title, start and end?" }, 400);
      const remind = b.remind == null || b.remind === "-" ? null : Math.max(0, Math.min(40320, Number(b.remind) || 0));
      const ev: any = { summary: title, start: at(start), end: at(end), description: "Added from The Zone",
        reminders: remind == null ? { useDefault: false, overrides: [] } : { useDefault: false, overrides: [{ method: "popup", minutes: remind }] } };
      todo = [{ cal, conn, method: "PATCH", path: "/" + evid, body: JSON.stringify({ ...ev, status: "confirmed" }) }, { cal, conn, method: "POST", path: "", body: JSON.stringify({ ...ev, id: evid }) }];
    } else return json({ ok: false, error: "op?" }, 400);
    return await send(todo, evid, "me");
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
