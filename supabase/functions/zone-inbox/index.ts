import { createClient } from "npm:@supabase/supabase-js@2";
// zone-inbox: code side of the Inbox Rundown (no AI here).
//   ?part=stash   {date, account, text}   save one inbox's raw email lines for today
//   ?part=gather  {date}                  return today's raw lines from every inbox (as a JSON string)
//   ?part=build   {date, triage, personal, fam}  parse the AI triage (items, how-to steps, reply drafts), compute deadlines
//                                          and calendar checks, save the structured items, and return the Notion callout body
//   ?part=suggest {date}                  top 3 suggestions for the Day Wrap (as a JSON string)
// v13 (Oct 20): email actions. Each ITEM carries the Gmail message id(s) (10th field), and each line in the callout ends with a hidden
//   marker " ⟦account:id1,id2⟧" that the dashboard strips and uses for Open / Mark read / Delete / → List / → Alice.
//   ?part=queue {date, cleared}             cleared = the Daily Log's "Inbox Cleared" text; lines "!mail|account|ids|read|trash|..."
//                                          are the dashboard's Gmail requests. Returns the ones not handed over yet as
//                                          {todo:[{account,id,action}]} and records them (zone_mail_actions) so each runs once.
// v16 (Oct 22, List v2): the same poll also carries calendar adds. Lines "!cal|me|fam|<startISO>|<endISO>|<remind minutes or ->|
//   <title, base64url>|<ts>" (written by the dashboard's Schedule it / Add an event) become Google Calendar events: queued once in
//   zone_mail_actions (account "cal") and POSTed as {todo:[{cal, body}]} to the Make "Calendar adds" webhook (zone_config.cal_hook_url).
// v18 (Oct 31): Victoria adds events too. The poll also reads her V · Daily Log row's Inbox Cleared; her !cal lines are keyed with a "|v"
//   suffix, and each todo now carries conn: "victoria" for her "me" events (Make scenario 6742345 routes those through her own Google
//   connection to her primary calendar) or "claire" for everything else (Claire's calendar and the Fam calendar, through Claire's connection).
//   !mail lines are still Claire's only.
// v15 (Oct 22): ?part=poll (x-zone-key; run by pg_cron every 5 min) reads today's Inbox Cleared from Claire's Daily Log, queues
//   anything new and hands it to the Make "Inbox actions" webhook (zone_config.mail_hook_url) only when there is work, so Make
//   no longer polls every 10 minutes for nothing.
// v14 (Oct 21): the AI sometimes miscopies Gmail ids (a 17-character one turned up), so ids are checked against the ones actually
//   stashed this morning; a miscopied one is swapped for the stashed email from the same sender (by name or address), or dropped.
const TZ = "America/Chicago";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
// replies as a JSON string so Make treats it as text, not binary
const text = (t: string) => new Response(JSON.stringify(t), { headers: { "Content-Type": "application/json; charset=utf-8" } });
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const PRIMARY = "cwsharp01";
const LOGS = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699" }; // v18

type Item = { account: string; cat: string; sender: string; summary: string; deadline: string; when: string; task: string; reply: string; ids?: string; due?: string; calendar?: string; how?: string; draft?: string };

const dayDiff = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);
const dayLabel = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric", timeZone: "UTC" }).replace(",", "");
const dueLabel = (today: string, d: string) => {
  const n = dayDiff(today, d);
  if (n < 0) return `was due ${dayLabel(d)}`;
  if (n === 0) return "due today";
  if (n === 1) return "due tomorrow";
  return `due ${dayLabel(d)} (in ${n} days)`;
};
const ctParts = (iso: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
};
const STOP = new Set(["with", "your", "from", "this", "that", "confirmed", "confirmation", "appointment", "appt", "reservation", "reminder", "booking", "scheduled", "the", "and", "for"]);
const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w)));

// steps that came only from third-party guides never carry phone numbers or web addresses
function scrubThirdParty(g: string) {
  if (!/third-party/i.test(g)) return g;
  return g
    .replace(/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?(?:\d{4}|[A-Z]{4})\b/g, "the number on their official site")
    .replace(/\bhttps?:\/\/\S+/gi, "their official site")
    .replace(/\b(?:www\.)?[a-z0-9-]+\.(?:com|org|gov|net|edu|us)(?:\/[^\s;,)]*)?/gi, (m: string, off: number, all: string) => (/\(per [^)]*$/i.test(all.slice(0, off)) ? m : "their official site"));
}

function parseTriage(raw: string) {
  let head = "";
  const items: Item[] = [];
  const how = new Map<number, string>(), draft = new Map<number, string>();
  // tolerate code fences, bullets, numbering, and spaces around the dividers
  for (const rawLine of raw.replace(/```[a-z]*/gi, "").split(/\n+/)) {
    const line = rawLine.trim().replace(/^([-*\u2022]|\d+[.)])\s+/, "").replace(/\s*\|\s*/g, "|");
    if (/^head\|/i.test(line)) head = line.slice(5).trim();
    const extra = line.match(/^(how|draft)\|(\d+)\|(.+)$/i);
    // no em or en dashes anywhere in The Zone: swap them for commas
    if (extra) { (extra[1].toLowerCase() === "how" ? how : draft).set(Number(extra[2]), extra[3].trim().replace(/\s*[\u2014\u2013]\s*/g, ", ")); continue; }
    if (!/^item\|/i.test(line)) continue;
    const f = line.split("|").map((x) => x.trim().replace(/\s*[\u2014\u2013]\s*/g, ", "));
    const v = (i: number) => (f[i] && f[i] !== "-" ? f[i] : "");
    const ids = v(9).split(/[,\s]+/).filter((x) => /^[0-9a-f]{10,24}$/i.test(x)).slice(0, 10).join(","); // v13
    items.push({ account: v(1), cat: v(2).toLowerCase(), sender: v(3), summary: v(4), deadline: /^\d{4}-\d{2}-\d{2}$/.test(v(5)) ? v(5) : "", when: v(6), task: v(7), reply: v(8), ids });
  }
  items.forEach((it, i) => { const h = how.get(i + 1); if (h) it.how = scrubThirdParty(h); const d = draft.get(i + 1); if (d && it.cat === "reply") it.draft = d; });
  return { head: head.replace(/\s*[\u2014\u2013]\s*/g, ", "), items };
}

function calendarCheck(it: Item, events: any[]) {
  const m = it.when.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return "";
  const date = m[1], mins = m[2] ? Number(m[2]) * 60 + Number(m[3]) : null;
  const want = new Set([...words(it.sender), ...words(it.summary)]);
  const onDay = events.filter((e) => {
    if (e?.start?.date && !e?.start?.dateTime) return e.start.date === date;
    return e?.start?.dateTime && ctParts(e.start.dateTime).date === date;
  });
  const hit = onDay.some((e) => {
    const name = str(e.summary);
    const overlap = [...words(name)].some((w) => want.has(w));
    const sameTime = mins !== null && e?.start?.dateTime && Math.abs(ctParts(e.start.dateTime).min - mins) <= 15;
    return overlap || sameTime;
  });
  return hit ? "on your calendar" : "not on your calendar yet";
}

// v13/v15: "!mail|account|ids|read|trash|ts" lines -> requests not handed over yet, recorded so each runs once
async function queueFrom(cleared: string) {
  const todo: any[] = []; const rows: any[] = [];
  for (const l of cleared.replace(/\\/g, "").split(/\n+|<br>/)) {
    const m = l.trim().match(/^!mail\|(cwsharp01|claireweber3)\|([0-9a-f,]+)\|(read|trash)\b/i); if (!m) continue;
    for (const id of m[2].split(",").filter(Boolean)) rows.push({ key: `${m[1].toLowerCase()}|${id}|${m[3].toLowerCase()}`, account: m[1].toLowerCase(), msg: id, action: m[3].toLowerCase() });
  }
  if (rows.length) {
    const { data: seen } = await sb.from("zone_mail_actions").select("key").in("key", rows.map((r) => r.key));
    const had = new Set((seen || []).map((r: any) => r.key)); const fresh = rows.filter((r, i) => !had.has(r.key) && rows.findIndex((x) => x.key === r.key) === i);
    if (fresh.length) await sb.from("zone_mail_actions").insert(fresh);
    fresh.forEach((r) => todo.push({ account: r.account, id: r.msg, action: r.action }));
  }
  return todo;
}

const FAM_CAL = "REDACTED_FAM_CALENDAR_ID";
function b64title(s: string) { try { const b = atob(s.replace(/-/g, "+").replace(/_/g, "/")); return decodeURIComponent(escape(b)); } catch { return ""; } }
async function calFrom(cleared: string, person: "claire" | "victoria" = "claire") {
  const out: any[] = []; const rows: any[] = [];
  for (const l of cleared.replace(/\\/g, "").split(/\n+|<br>/)) {
    const m = l.trim().match(/^!cal\|(me|fam)\|([0-9T:+\-.Z]+)\|([0-9T:+\-.Z]+)\|(\d+|-)\|([A-Za-z0-9_\-]+)\|(\d+)/); if (!m) continue;
    const title = b64title(m[5]).slice(0, 200); if (!title) continue;
    const key = `cal|${m[6]}|${m[1]}${person === "victoria" ? "|v" : ""}`; // v18
    const body: any = { summary: title, start: { dateTime: m[2], timeZone: "America/Chicago" }, end: { dateTime: m[3], timeZone: "America/Chicago" }, description: "Added from The Zone",
      reminders: m[4] === "-" ? { useDefault: false, overrides: [] } : { useDefault: false, overrides: [{ method: "popup", minutes: Math.min(40320, Number(m[4])) }] } };
    const mine = m[1] === "me"; const conn = person === "victoria" && mine ? "victoria" : "claire";
    const cal = !mine ? FAM_CAL : person === "victoria" ? "primary" : "REDACTED_CLAIRE_EMAIL";
    rows.push({ key, account: "cal", msg: m[6], action: m[1], ev: { cal, conn, body: JSON.stringify(body) } });
  }
  if (!rows.length) return out;
  const { data: seen } = await sb.from("zone_mail_actions").select("key").in("key", rows.map((r) => r.key));
  const had = new Set((seen || []).map((r: any) => r.key)); const fresh = rows.filter((r, i) => !had.has(r.key) && rows.findIndex((x) => x.key === r.key) === i);
  if (fresh.length) await sb.from("zone_mail_actions").insert(fresh.map(({ key, account, msg, action }) => ({ key, account, msg, action })));
  fresh.forEach((r) => out.push({ ...r.ev, key: r.key }));
  return out;
}

function rt(t: string) { const out: any[] = []; for (let i = 0; i < t.length && out.length < 90; i += 1900) out.push({ type: "text", text: { content: t.slice(i, i + 1900) } }); return out; }

Deno.serve(async (req) => {
  try {
    const part = new URL(req.url).searchParams.get("part") || "build";
    const body: any = await req.json().catch(() => ({}));
    if (part === "poll") { // v15; v18: Victoria's row too
      const { data: cfg } = await sb.from("zone_config").select("key,value").in("key", ["zone_job_key", "mail_hook_url", "cal_hook_url"]);
      const c = Object.fromEntries((cfg || []).map((r: any) => [r.key, r.value]));
      if (!c.zone_job_key || req.headers.get("x-zone-key") !== c.zone_job_key) return json({ error: "not allowed" }, 401);
      const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
      const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
      const clearedOf = async (db: string) => { try { const q = await fetch(`https://api.notion.com/v1/databases/${db}/query`, { method: "POST", headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: JSON.stringify({ filter: { property: "Date", date: { equals: today } }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 1 }) }); const row = (await q.json().catch(() => ({})))?.results?.[0]; return (row?.properties?.["Inbox Cleared"]?.rich_text || []).map((t: any) => t.plain_text || "").join(""); } catch { return ""; } };
      const [cleared, vCleared] = await Promise.all([clearedOf(LOGS.claire), clearedOf(LOGS.victoria)]);
      if (!cleared.includes("!mail|") && !cleared.includes("!cal|") && !vCleared.includes("!cal|")) return json({ ok: true, count: 0 });
      const res: any = { ok: true, count: 0, cal: 0 };
      const todo = cleared.includes("!mail|") ? await queueFrom(cleared) : [];
      if (todo.length) {
        const h = await fetch(c.mail_hook_url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ todo }) });
        if (!h.ok) { await sb.from("zone_mail_actions").delete().in("key", todo.map((t: any) => `${t.account}|${t.id}|${t.action}`)); res.ok = false; res.error = `mail webhook ${h.status}`; } // un-record so the next poll retries
        else res.count = todo.length;
      }
      const cal = c.cal_hook_url ? [...(cleared.includes("!cal|") ? await calFrom(cleared, "claire") : []), ...(vCleared.includes("!cal|") ? await calFrom(vCleared, "victoria") : [])] : [];
      if (cal.length) {
        const h = await fetch(c.cal_hook_url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ todo: cal.map(({ cal, conn, body }) => ({ cal, conn, body })) }) });
        if (!h.ok) { await sb.from("zone_mail_actions").delete().in("key", cal.map((t: any) => t.key)); res.ok = false; res.error = `calendar webhook ${h.status}`; }
        else { res.cal = cal.length; res.cal_victoria = cal.filter((x: any) => String(x.key).endsWith("|v")).length; }
      }
      return json(res, res.ok ? 200 : 502);
    }
    const date = str(body.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: "bad date" }, 400);

    if (part === "stash") {
      const account = str(body.account).trim() || "inbox";
      // email bodies can carry invisible control characters (like null bytes) that the database won't store
      const clean = str(body.text).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/[\uD800-\uDFFF]/g, (c: string, i: number, all: string) => (/[\uD800-\uDBFF]/.test(c) && /[\uDC00-\uDFFF]/.test(all[i + 1] || "")) || (/[\uDC00-\uDFFF]/.test(c) && /[\uD800-\uDBFF]/.test(all[i - 1] || "")) ? c : "");
      const { error } = await sb.from("zone_inbox").upsert({ run_date: date, account, raw: clean }, { onConflict: "run_date,account" });
      if (error) console.error(`stash failed for ${account}: ${error.message}`);
      return error ? json({ error: error.message }, 500) : json({ ok: true, account, chars: clean.length });
    }

    if (part === "gather") {
      const { data } = await sb.from("zone_inbox").select("account, raw").eq("run_date", date).neq("account", "_triage").order("account");
      const all = (data || []).map((r: any) => str(r.raw).trim()).filter(Boolean).join("\n");
      return text(all || "none");
    }

    if (part === "queue") { const todo = await queueFrom(str(body.cleared)); return json({ todo, count: todo.length }); } // v13

    if (part === "suggest") {
      const { data } = await sb.from("zone_inbox").select("suggestions").eq("run_date", date).eq("account", "_triage").maybeSingle();
      const s: string[] = Array.isArray(data?.suggestions) ? data!.suggestions : [];
      return text(s.length ? s.join("\n") : "none");
    }

    // build
    const { head, items } = parseTriage(str(body.triage));
    // v14: keep only real ids (from today's stash), and recover miscopied ones by sender
    try {
      const { data: st } = await sb.from("zone_inbox").select("account, raw").eq("run_date", date).neq("account", "_triage");
      const real: { acct: string; id: string; from: string }[] = [];
      for (const r of st || []) for (const l of str(r.raw).split(/\n+/)) { const m = l.match(/ACCOUNT:\s*(\w+)\s*\|\s*ID:\s*([0-9a-f]+)\s*\|\s*FROM:\s*([^|]*)/i); if (m) real.push({ acct: m[1].toLowerCase(), id: m[2].toLowerCase(), from: m[3].toLowerCase() }); }
      if (real.length) for (const it of items) {
        const acct = it.account.toLowerCase(); const ok = str(it.ids).split(",").filter((x) => real.some((r) => r.id === x.toLowerCase() && r.acct === acct));
        if (ok.length) { it.ids = ok.join(","); continue; }
        const s = it.sender.toLowerCase().replace(/[^a-z0-9@. ]/g, " ").trim(); const words = s.split(/\s+/).filter((w) => w.length >= 3);
        const hit = real.filter((r) => r.acct === acct && (r.from.includes(s) || (words.length && words.every((w) => r.from.includes(w)))));
        it.ids = hit.length && hit.length <= 5 ? hit.map((r) => r.id).join(",") : "";
      }
    } catch { /* ids are best effort */ }
    const events = [...(Array.isArray(body.personal) ? body.personal : []), ...(Array.isArray(body.fam) ? body.fam : [])];
    for (const it of items) {
      if (it.deadline) it.due = dueLabel(date, it.deadline);
      if (it.cat === "appointment") it.calendar = calendarCheck(it, events);
    }
    const mk = (it: Item) => (it.ids && /^(cwsharp01|claireweber3)$/i.test(it.account) ? ` ⟦${it.account.toLowerCase()}:${it.ids}⟧` : ""); // v13: hidden marker for the dashboard's email actions
    const via = (it: Item) => (it.account && !it.account.toLowerCase().startsWith(PRIMARY) ? ` · via ${it.account}` : "") + mk(it);
    const by = (c: string[]) => items.filter((i) => c.includes(i.cat));
    const soon = (a: Item, b: Item) => (a.deadline || "9999") < (b.deadline || "9999") ? -1 : 1;
    const lines: string[][] = [];
    const withHow = (i: Item, line: string) => (i.how ? [line, `   ↳ ${i.how}`] : [line]);
    const replies = by(["reply"]).sort(soon).flatMap((i) => withHow(i, `✉️ ${i.sender} · ${i.summary}${i.due ? ` · ${i.due}` : ""}${i.reply ? ` · ${i.reply}` : ""}${via(i)}`));
    const actions = by(["action", "bill"]).sort(soon).flatMap((i) => withHow(i, `⏰ ${i.sender} · ${i.summary}${i.due ? ` · ${i.due}` : ""}${via(i)}`));
    const appts = by(["appointment"]).map((i) => `📅 ${i.sender} · ${i.summary}${i.calendar === "not on your calendar yet" ? " · ⚠️ not on your calendar yet" : i.calendar ? " · ✅ on your calendar" : ""}${via(i)}`);
    const suspicious = by(["suspicious"]).map((i) => `⚠️ ${i.sender} · looks like phishing, don't click anything in it${via(i)}`);
    const shipping = by(["shipping"]);
    const security = by(["security"]);
    const fyi = by(["fyi"]).map((i) => `📌 ${i.sender} · ${i.summary}${via(i)}`);
    const quiet = by(["receipt", "newsletter"]);
    if (suspicious.length) lines.push(suspicious);
    if (replies.length) lines.push(replies);
    if (actions.length) lines.push(actions);
    if (appts.length) lines.push(appts);
    const misc: string[] = [];
    if (shipping.length) misc.push(`📦 ${shipping.map((i) => `${i.sender}${i.summary ? ` (${i.summary.replace(/\.$/, "")})` : ""}`).join(" · ")}`);
    if (security.length) misc.push(`🔐 Security emails from ${[...new Set(security.map((i) => i.sender))].join(", ")} · nothing to copy here, check the app directly if it was you`);
    misc.push(...fyi.slice(0, 3));
    if (misc.length) lines.push(misc);
    // suggestions for tomorrow's top 3: things that need doing, soonest first
    const suggestions = [...by(["reply", "action", "bill"]).filter((i) => i.task).sort(soon), ...by(["appointment"]).filter((i) => i.task && i.calendar === "not on your calendar yet")]
      .slice(0, 3).map((i) => `${i.task}${i.deadline ? ` (${dayDiff(date, i.deadline) <= 1 ? i.due : `by ${dayLabel(i.deadline)}`})` : ""}`);
    if (suggestions.length) lines.push(suggestions.map((x) => `💡 Top 3 idea · ${x}`));
    const drafts = items.filter((i) => i.draft).map((i) => `✍️ Draft reply · ${i.sender} · ${i.draft}`);
    if (drafts.length) lines.push(drafts);
    if (quiet.length || fyi.length > 3) {
      const senders = [...new Set(quiet.map((i) => i.sender))].slice(0, 3).join(", ");
      lines.push([`🗂️ ${quiet.length + Math.max(0, fyi.length - 3)} more (receipts, newsletters${senders ? `, mostly ${senders}` : ""})`]);
    }
    const counts = { reply: by(["reply"]).length, action: by(["action", "bill"]).length, appointment: appts.length, suspicious: suspicious.length };
    const autoHead = items.length
      ? [counts.suspicious ? `${counts.suspicious} looks sketchy` : "", counts.reply ? `${counts.reply} need${counts.reply === 1 ? "s" : ""} a reply` : "", counts.action ? `${counts.action} to handle` : "", counts.appointment ? `${counts.appointment} appointment${counts.appointment === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ") || "Nothing needs you today"
      : "Quiet inbox. Nothing new since yesterday.";
    // the AI's headline keeps its voice, but any count in it has to be right, so counted headlines come from code
    const NUMWORD = /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a couple|a few|several)\b/i;
    const headline = head && !NUMWORD.test(head) ? head : autoHead;
    const bodyText = lines.map((g) => g.join("\n")).join("\n\n");
    await sb.from("zone_inbox").upsert({ run_date: date, account: "_triage", items, suggestions, raw: `${str(body.triage).slice(0, 20000)}\n#stop=${str(body.stop)} #err=${str(body.err)} #out=${str(body.out)}` }, { onConflict: "run_date,account" });
    const label = new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
    const callout = { callout: { color: "default", rich_text: [
      { type: "text", text: { content: `Inbox Rundown · ${label}\n` }, annotations: { color: "gray" } },
      { type: "text", text: { content: headline }, annotations: { bold: true } },
      ...(bodyText ? [{ type: "text", text: { content: "\n\n" } }, ...rt(bodyText)] : []),
    ] } };
    return new Response(JSON.stringify(callout), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    console.error(`zone-inbox error: ${String((e as Error).message || e)}`);
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
