// zone-stream v5 (Nov 21; v4 Nov 20, later; v3 Nov 20; v2 Nov 18): the Sandbar Stream ring's webhook -> the Zone List, and feedback -> the Feedback and Roadmap doc.
//   Stream app -> Settings -> Developer -> Webhook posts { interaction_id, text } with X-Stream-Signature: t=<unix>,v1=<hex>.
//   POST ?k=<zone_config stream_hook_key_<person>>   (add &dry=1 to see what would be added without adding it)
// Only a capture that starts with the word "Zone" is added ("Zone, add call the vet Friday"). Anything else is ignored
// and its text is NOT stored. Added items go to that person's Zone List with Source = Ring.
// v3: a capture that starts "Zone feedback" ("Zone feedback, the weather card showed yesterday's high") is NOT added to the List. It is
// stored in zone_feedback_queue, and the nightly sort (zone-feedback, 4am) files it in the Google Doc "The Zone: Feedback and Roadmap".
// v4: each queued feedback note sends a quiet phone notification (zone_push, priority 2) so she knows it was caught. A failed push never
// fails the capture; the log line ends "push ok" or "push failed".
// v5: a capture that starts "Zone build" ("Zone build, the landscape board works, step 2 is fine") is an answer for the Needs-me queue.
// It is NOT added to the List. The open Zone List tasks in Area "Zone build" are read; the one whose title shares the most words with
// the answer gets a dated "Ring:" paragraph appended to its page body (its notes), and a quiet phone notification says which task took it.
// No shared word: with exactly one open Zone build task the note goes there; with none or several it is NOT stored and the phone
// is told. Ticking the task still happens in the app; the ring only adds notes.
// The parser below (resolveDate, guessArea, parseCapture) is a COPY of zone-capture 3's. Change both together.
// Signature: zone_config stream_signing_secret_<person> holds the secret from the Stream app. zone_config stream_sig_mode:
//   "report" (default) records ok / mismatch / unsigned and still accepts; "enforce" rejects anything but ok.
// Every delivery leaves a row in zone_stream_log. A repeated interaction_id that was already added is skipped.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const LISTS: Record<string, string> = { claire: "5cb2de36bcc44b5c805e17857a584a26" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const addD = (d: string, n: number) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dow = (d: string) => new Date(d + "T12:00:00Z").getUTCDay();
const dayDiff = (a: string, b: string) => Math.round((Date.parse(a + "T12:00:00Z") - Date.parse(b + "T12:00:00Z")) / 864e5);
const WD = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const WD_RE = "mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
function resolveDate(tok: string, base: string) {
  const t = tok.toLowerCase().trim();
  if (t === "today" || t === "tonight") return base; if (t === "tomorrow" || t === "tmrw") return addD(base, 1);
  if (t === "next week") return addD(base, ((8 - dow(base)) % 7) || 7);
  let m = t.match(/^in (\d+) days?$/); if (m) return addD(base, +m[1]);
  m = t.match(/^(\d{1,2})\/(\d{1,2})$/); if (m) { const y = +base.slice(0, 4); let iso = `${y}-${String(m[1]).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}`; if (dayDiff(iso, base) < -30) iso = `${y + 1}${iso.slice(4)}`; return iso; }
  const wi = WD.indexOf(t.slice(0, 3)); if (wi >= 0) return addD(base, ((wi - dow(base) + 7) % 7) || 7);
  return "";
}
function guessArea(t: string) {
  if (/\b(procore|sows?|csp|skus?|renee|stacie|pricing|deck|enablement|datagrid|seismic|ironclad|offerings?|meeting|1:1|standup|jira|stakeholder|collateral|work)\b/i.test(t)) return "Work";
  if (/\b(birdie|vet|librela|dog|camp|kibble|groomer)\b/i.test(t)) return "Birdie";
  if (/\b(victoria|claire|tiny|papi|date night|our|anniversary)\b/i.test(t)) return "Us";
  if (/\b(laundry|dishes|clean|trash|fridge|grocer(y|ies)|repair|plumber|yard|house|kitchen|closet|filter)\b/i.test(t)) return "Home";
  return "Personal";
}
function parseCapture(raw: string, base: string) {
  let t = " " + String(raw || "").replace(/\s+/g, " ").trim() + " "; let kind = "To-do", area = "", star = false, due = "", status = "Open", owner = "";
  const pre = t.match(/^\s*(note|thought|idea|someday|reminder|remind me(?: to)?)\s*[:\-–]?\s+/i);
  if (pre) { const k = pre[1].toLowerCase(); kind = k === "note" ? "Note" : k === "thought" ? "Thought" : k === "idea" ? "Idea" : k === "someday" ? "To-do" : "Reminder"; if (k === "someday") status = "Someday"; t = " " + t.slice(pre[0].length); }
  t = t.replace(/\s#alice\b/ig, () => { owner = "Alice"; return " "; });
  t = t.replace(/\s#(work|personal|home|birdie|us)\b/ig, (_m, a) => { area = a[0].toUpperCase() + a.slice(1).toLowerCase(); return " "; });
  t = t.replace(/\s(?:!|⭐)(?=\s)/g, () => { star = true; return " "; });
  let wk = false; t = t.replace(/\s#weekend\b/ig, () => { wk = true; return " "; });
  const DATE = `today|tonight|tomorrow|tmrw|next week|in \\d+ days?|\\d{1,2}\\/\\d{1,2}|${WD_RE}`;
  const withWord = new RegExp(`\\s(?:on|by|due|before|this|next)\\s+(${DATE})(?=[\\s.,!?]|$)`, "i"), atStart = new RegExp(`^\\s(${DATE})\\b[,]?`, "i"), atEnd = new RegExp(`\\s(${DATE})[.!?]?\\s*$`, "i");
  for (const re of [withWord, atStart, atEnd]) { const m = t.match(re); if (m && re !== withWord && /^(sun|sat|wed)$/i.test(m[1])) continue; if (m) { const d = resolveDate(m[1].replace(/^next\s+/i, "") === "week" ? "next week" : m[1], base); if (d) { due = d; t = t.replace(m[0], " "); break; } } }
  if (wk && !due) { const d = dow(base); due = d === 6 || d === 0 ? base : addD(base, 6 - d); }
  let name = t.replace(/\s+/g, " ").trim().replace(/^[,:;\-–\s]+|[,;\-–\s]+$/g, ""); if (name) name = name[0].toUpperCase() + name.slice(1);
  return { name, kind, area: area || guessArea(name), star, due, status, owner };
}
const when = (d: string, base: string) => { if (!d) return ""; const n = dayDiff(d, base); return n === 0 ? "today" : n === 1 ? "tomorrow" : n > 1 && n < 7 ? new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }) : `${+d.slice(5, 7)}/${+d.slice(8, 10)}`; };
// What the ring heard -> what the parser gets. Returns "" when the capture is not for the Zone.
function forZone(heard: string) {
  const m = String(heard || "").match(/^\s*zone\b[\s,.:;!?\-–]*/i); if (!m) return "";
  let t = heard.slice(m[0].length).trim();
  t = t.replace(/^(?:add|ad)\b[\s,.:;\-–]*/i, "");                       // "add" is often heard as "Ad,"
  t = t.replace(/^(note|thought|idea|someday|reminder)[,.]\s+/i, "$1: "); // "Note, the plumber said" -> "note: the plumber said"
  t = t.replace(/\s+to (?:my|the) (?:zone )?list[.!?]*\s*$/i, "");
  t = t.replace(/[.!?]+\s*$/, "").trim();
  return t;
}
// v3: "feedback, my reading isn't showing" -> "My reading isn't showing". Returns null when the capture is not feedback, "" when nothing follows the word.
function asFeedback(said: string) {
  const m = said.match(/^feed\s?back\b[\s,.:;!?\-–]*/i); if (!m) return null;
  let t = said.slice(m[0].length).replace(/\s+/g, " ").trim(); if (t) t = t[0].toUpperCase() + t.slice(1);
  if (t && !/[.!?]$/.test(t)) t += ".";
  return t;
}
// v5: "build, the landscape board works" -> "The landscape board works." Returns null when the capture is not a build answer, "" when nothing follows the word.
export function asBuild(said: string) {
  const m = said.match(/^build\b[\s,.:;!?\-–]*/i); if (!m) return null;
  let t = said.slice(m[0].length).replace(/\s+/g, " ").trim(); if (t) t = t[0].toUpperCase() + t.slice(1);
  if (t && !/[.!?]$/.test(t)) t += ".";
  return t;
}
// v5: which open Zone build task an answer is for. Words of 3+ letters that are not filler; the title sharing the most wins; a tie goes to the newest task.
const STOP = new Set(["the", "and", "for", "that", "this", "with", "was", "were", "are", "but", "not", "you", "your", "its", "it's", "has", "have", "had", "did", "does", "can", "just", "yes", "yeah", "okay", "fine", "good", "all", "one", "two", "step", "zone", "build", "check", "checked", "try", "tried", "review", "reviewed", "test", "phone", "app", "screen", "screens", "looks", "look", "works", "work", "worked", "still", "also", "then", "than", "when", "what", "which", "about", "into", "from", "out", "off", "too", "very", "more", "some", "any", "there", "here", "they", "them", "she", "her", "him", "his", "our", "ours", "mine", "before", "after", "ships", "ship", "shipped", "done", "doing", "now", "today", "yesterday", "tomorrow", "please", "thanks", "thank"]);
const words = (s: string) => new Set(String(s || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w)));
export function pickTask(answer: string, tasks: { id: string; name: string; created: string }[]) {
  const aw = words(answer); let best: { id: string; name: string; created: string } | null = null, bestN = 0;
  for (const t of [...tasks].sort((a, b) => (b.created || "").localeCompare(a.created || ""))) { // newest first, so a tie keeps the newest
    const tw = words(t.name); let n = 0; for (const w of aw) if (tw.has(w)) n++;
    if (n > bestN) { best = t; bestN = n; }
  }
  if (best) return { task: best, how: `${bestN} shared word${bestN === 1 ? "" : "s"}` };
  if (tasks.length === 1) return { task: tasks[0], how: "the only open task" };
  return { task: null, how: tasks.length ? `no shared word, ${tasks.length} open` : "no open Zone build task" };
}
const NOTION = async (NK: string, path: string, method: string, body?: unknown) => fetch(`https://api.notion.com/v1/${path}`, { method, headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
async function openBuildTasks(NK: string, db: string) {
  const r = await NOTION(NK, `databases/${db}/query`, "POST", { page_size: 50, filter: { and: [{ property: "Area", select: { equals: "Zone build" } }, { property: "Status", select: { equals: "Open" } }] } });
  if (!r.ok) throw new Error(`notion query ${r.status}`);
  const j = await r.json();
  return (j?.results || []).map((p: any) => ({ id: String(p.id || ""), name: (p?.properties?.Name?.title || []).map((t: any) => t?.plain_text || "").join("").trim(), created: String(p.created_time || "") })).filter((t: any) => t.id && t.name);
}
async function hmacHex(secret: string, msg: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function checkSig(secret: string, header: string, body: string) {
  if (!header) return "unsigned"; if (!secret) return "no secret stored";
  const t = (header.match(/t=(\d+)/) || [])[1] || "", v1 = ((header.match(/v1=([0-9a-f]+)/i) || [])[1] || "").toLowerCase(); if (!v1) return "mismatch";
  for (const [label, msg] of [["t.body", `${t}.${body}`], ["body", body], ["t+body", `${t}${body}`]]) if ((await hmacHex(secret, msg)) === v1) return `ok (${label})`;
  return "mismatch";
}
const KEEP = /^(content-type|content-length|user-agent|x-stream-[a-z0-9-]+)$/i;
if (import.meta.main) Deno.serve(async (req) => {
  try {
    const q = new URL(req.url).searchParams; const k = (q.get("k") || "").trim(); const dry = q.get("dry") === "1";
    if (!k) return json({ ok: false, error: "missing key" }, 401);
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data } = await sb.from("zone_config").select("key,value").like("key", "stream_%");
    const cfg: Record<string, string> = {}; for (const r of data || []) cfg[(r as any).key] = String((r as any).value || "");
    const person = Object.keys(cfg).find((c) => c.startsWith("stream_hook_key_") && cfg[c] === k)?.replace("stream_hook_key_", "");
    if (!person || !LISTS[person]) return json({ ok: false, error: "key not recognized" }, 401);
    if (req.method !== "POST") return json({ ok: true, note: "zone-stream is listening; send a POST" });
    const body = (await req.text()).slice(0, 20000);
    const headers: Record<string, string> = {}; req.headers.forEach((v, n) => { if (KEEP.test(n)) headers[n.toLowerCase()] = v.slice(0, 500); });
    let heard = "", iid = ""; try { const j = JSON.parse(body); heard = String(j?.text ?? ""); iid = String(j?.interaction_id ?? ""); } catch { /* not JSON */ }
    const sig = await checkSig((cfg[`stream_signing_secret_${person}`] || "").trim(), req.headers.get("x-stream-signature") || "", body);
    const enforce = (cfg.stream_sig_mode || "report") === "enforce";
    const log = async (result: string, keepText: boolean) => { if (dry) return; await sb.from("zone_stream_log").insert({ person, headers, interaction_id: iid || null, body: keepText ? heard.slice(0, 2000) : null, result: `${result} · sig ${sig}` }); };
    if (enforce && !sig.startsWith("ok")) { await log("rejected (signature)", false); return json({ ok: false, error: "signature" }, 401); }
    const said = forZone(heard);
    if (!said) { await log(heard ? "ignored (no Zone)" : "ignored (no text)", false); return json({ ok: true, result: "ignored", dry }); }
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    const push = async (title: string, message: string) => { let pushed = "push failed"; try { const { error: pe } = await sb.rpc("zone_push", { p_title: title, p_message: message, p_priority: 2, p_tags: "memo" }); if (!pe) pushed = "push ok"; } catch (_) { /* keep "push failed" */ } return pushed; };
    const fb = asFeedback(said);
    if (fb !== null) { // v3: feedback goes to the queue for the nightly sort, never to the List
      if (!fb) { await log("ignored (nothing after Zone feedback)", false); return json({ ok: true, result: "ignored", dry }); }
      const note = fb.slice(0, 1000);
      if (dry) return json({ ok: true, dry: true, would_queue_feedback: note, sig });
      if (iid) { const { data: seen } = await sb.from("zone_feedback_queue").select("id").eq("interaction_id", iid).limit(1); if (seen && seen.length) { await log("skipped (feedback already queued)", false); return json({ ok: true, result: "duplicate" }); } }
      const { error: qe } = await sb.from("zone_feedback_queue").insert({ person, note, source: "ring", interaction_id: iid || null });
      if (qe) { await log(`failed (feedback queue: ${String(qe.message || "").slice(0, 120)})`, true); return json({ ok: false, error: "feedback queue" }, 502); }
      // v4: a quiet confirmation on her phone; never fails the capture
      const pushed = await push("Feedback saved", `${note.slice(0, 200)} It goes into the Feedback and Roadmap doc at the 4am sort.`);
      await log(`feedback queued · ${note.slice(0, 120)} · ${pushed}`, true);
      return json({ ok: true, result: `feedback queued · ${note.slice(0, 120)} · ${pushed}` });
    }
    const bd = asBuild(said);
    if (bd !== null) { // v5: an answer for the Needs-me queue goes onto the matching Zone build task's notes, never to the List
      if (!bd) { await log("ignored (nothing after Zone build)", false); return json({ ok: true, result: "ignored", dry }); }
      const note = bd.slice(0, 1000);
      if (iid && !dry) { const { data: seen } = await sb.from("zone_stream_log").select("id").eq("interaction_id", iid).like("result", "build note%").limit(1); if (seen && seen.length) { await log("skipped (build note already added)", false); return json({ ok: true, result: "duplicate" }); } }
      let tasks: { id: string; name: string; created: string }[] = [];
      try { tasks = await openBuildTasks(NK, LISTS[person]); } catch (e) { await log(`failed (build tasks: ${String((e as Error).message || e).slice(0, 120)})`, true); return json({ ok: false, error: "build tasks" }, 502); }
      const pick = pickTask(note, tasks);
      if (dry) return json({ ok: true, dry: true, would_note: note, on: pick.task ? pick.task.name : null, how: pick.how, open: tasks.map((t) => t.name), sig });
      if (!pick.task) { const pushed = await push("Zone build note not placed", `${note.slice(0, 160)} (${pick.how}; say a word from the task's title.)`); await log(`build note unplaced (${pick.how}) · ${pushed}`, true); return json({ ok: true, result: `unplaced (${pick.how}) · ${pushed}` }); }
      const stamp = new Date().toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      const r = await NOTION(NK, `blocks/${pick.task.id}/children`, "PATCH", { children: [{ object: "block", type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: `${stamp} · Ring: ${note}`.slice(0, 2000) } }] } }] });
      if (!r.ok) { const e = await r.json().catch(() => ({})); await log(`failed (build note Notion ${r.status}: ${String(e?.message || "").slice(0, 120)})`, true); return json({ ok: false, error: `notion ${r.status}` }, 502); }
      const pushed = await push("Noted on your Zone build task", `${pick.task.name.slice(0, 90)}: ${note.slice(0, 160)}`);
      await log(`build note · ${pick.task.name.slice(0, 80)} · ${note.slice(0, 100)} · ${pushed}`, true);
      return json({ ok: true, result: `build note · ${pick.task.name.slice(0, 80)} · ${pushed}` });
    }
    const base = today(); const p = parseCapture(said.slice(0, 500), base); p.owner = "";
    if (!p.name) { await log("ignored (nothing after Zone)", false); return json({ ok: true, result: "ignored", dry }); }
    const line = [`${p.name}`, p.kind, p.area, when(p.due, base), p.star ? "★" : ""].filter(Boolean).join(" · ");
    if (dry) return json({ ok: true, dry: true, would_add: p, line, sig });
    if (iid) { const { data: seen } = await sb.from("zone_stream_log").select("id").eq("interaction_id", iid).like("result", "added%").limit(1); if (seen && seen.length) { await log("skipped (already added)", false); return json({ ok: true, result: "duplicate" }); } }
    const props: any = { Name: { title: [{ text: { content: p.name.slice(0, 200) } }] }, Kind: { select: { name: p.kind } }, Area: { select: { name: p.area } }, Status: { select: { name: p.status } }, Star: { checkbox: p.star }, Source: { select: { name: "Ring" } } };
    if (p.due) props.Due = { date: { start: p.due } };
    const r = await fetch("https://api.notion.com/v1/pages", { method: "POST", headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: JSON.stringify({ parent: { database_id: LISTS[person] }, properties: props }) });
    if (!r.ok) { const e = await r.json().catch(() => ({})); await log(`failed (Notion ${r.status}: ${String(e?.message || "").slice(0, 120)})`, true); return json({ ok: false, error: `notion ${r.status}` }, 502); }
    await log(`added · ${line}`, true);
    return json({ ok: true, result: `added · ${line}` });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e).slice(0, 120) }, 500); }
});
