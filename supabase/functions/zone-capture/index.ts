// zone-capture v1 (Oct 20): "Add to Zone" from anywhere (the iPhone Shortcut: Siri, the Action Button, the share sheet).
//   POST { text } (or a plain-text body), header x-capture-key = that person's key (zone_config capture_key_<person>)
// -> plain text for the Shortcut's notification, like "Added · Call the vet · To-do · Fri"
// The same shorthand as the app's capture box: note: / idea: / thought: / someday: / remind me, #work #personal #home #birdie #us,
// #alice (Claire only), #weekend, ! to star, and dates (today, tonight, tomorrow, next week, in 3 days, 10/14, Fri, by Fri).
// Claire's items go to the Zone List; Victoria's to V · List. Source = Shortcut.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const LISTS: Record<string, string> = { claire: "5cb2de36bcc44b5c805e17857a584a26", victoria: "96aded526f124090be036f2c40f48c75" };
const text = (b: string, s = 200) => new Response(b, { status: s, headers: { "Content-Type": "text/plain; charset=utf-8" } });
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
export function parseCapture(raw: string, base: string) {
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
if (import.meta.main) Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return text("Send a POST with your text.", 405);
    const key = (req.headers.get("x-capture-key") || "").trim(); if (!key) return text("Missing key.", 401);
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data } = await sb.from("zone_config").select("key,value").like("key", "capture_key_%");
    const person = (data || []).find((r: any) => r.value === key)?.key?.replace("capture_key_", ""); if (!person || !LISTS[person]) return text("That key isn't recognized.", 401);
    const raw = await req.text(); let input = raw; try { const j = JSON.parse(raw); input = typeof j === "string" ? j : (j?.text ?? j?.input ?? ""); } catch { /* plain text body */ }
    input = String(input || "").replace(/^https?:\/\/\S+$/, (u) => `Read ${u}`).trim().slice(0, 500); if (!input) return text("Nothing to add.", 400);
    const base = today(); const p = parseCapture(input, base); if (!p.name) return text("Nothing to add.", 400);
    if (person !== "claire") p.owner = "";
    const props: any = { Name: { title: [{ text: { content: p.name.slice(0, 200) } }] }, Kind: { select: { name: p.kind } }, Area: { select: { name: p.area } }, Status: { select: { name: p.status } }, Star: { checkbox: p.star }, Source: { select: { name: "Shortcut" } } };
    if (p.due) props.Due = { date: { start: p.due } };
    if (p.owner === "Alice") { props.Owner = { select: { name: "Alice" } }; props["Alice Status"] = { select: { name: "Assigned" } }; props["Alice Updated"] = { date: { start: base } }; }
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    const r = await fetch("https://api.notion.com/v1/pages", { method: "POST", headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: JSON.stringify({ parent: { database_id: LISTS[person] }, properties: props }) });
    if (!r.ok) { const e = await r.json().catch(() => ({})); return text(`Couldn't add it (${r.status}): ${String(e?.message || "").slice(0, 120)}`, 502); }
    return text([`Added · ${p.name}`, p.owner === "Alice" ? "for Alice" : p.kind, when(p.due, base), p.star ? "★" : ""].filter(Boolean).join(" · "));
  } catch (e) { return text(`Something went wrong: ${String((e as Error).message || e).slice(0, 120)}`, 500); }
});
