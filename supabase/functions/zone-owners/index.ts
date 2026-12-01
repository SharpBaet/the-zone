// zone-owners v2 (Oct 20): decides who each Fam calendar event belongs to, so each brief only puts its own person's things on her day.
//   POST { person: "claire" | "victoria", fam: [Google Calendar events, with creator.email] }   header x-zone-key = zone_config.zone_job_key
// -> { fam: [hers + shared, unchanged], partner: [{ title, start, end, allDay, owner }], partner_lines: ["9-10am · Allergy shot"], decided: [...] }
// v2 rule order (Claire, Oct 20: Fam is mostly each of them keeping the other informed):
//   1. Fam Owners (Us · Settings; set from the apps' owner tags): "owner|event name" lines, exact or starts-with on the lowercased name.
//   2. Names in the title: both people (or "Tiny and Papi") -> both; Claire or Papi -> claire; Victoria, Vic or Tiny -> victoria.
//   3. Clearly shared things (date night, dinner, brunch, party, trip, vacation, games, trash, Birdie) -> both.
//   4. Otherwise whoever added it to Fam (cwsharp01 -> claire, vasharp01 -> victoria); unknown creator -> both.
// v2 also records the week's decisions in Us · Settings · Fam Events (JSON), which both apps and the Us tab read, so every surface agrees.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const FAM_OWNERS_PAGE = "3ffef44532cf819284abc0153a93d6da";
const FAM_EVENTS_PAGE = "400ef44532cf81388a07de29c80af48e";
const EMAIL: Record<string, string> = { "REDACTED_CLAIRE_EMAIL": "claire", "REDACTED_CLAIRE_WORK_EMAIL": "claire", "REDACTED_VICTORIA_EMAIL": "victoria" };
const SHARED = /\b(date night|date|dinner|brunch|party|wedding|trip|vacation|holiday|anniversary|birthday party|concert|game day|tailgate|trash|recycling|birdie|camp drop|camp pick|family|our|together)\b|\bvs\.?\b|🏈|🏀|⚽|💕/i;
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const sb = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const NK = () => (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
const NH = () => ({ Authorization: `Bearer ${NK()}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" });
const norm = (s: string) => String(s || "").toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
async function overrides(): Promise<[string, string][]> {
  if (!NK()) return [];
  try {
    const r = await fetch(`https://api.notion.com/v1/pages/${FAM_OWNERS_PAGE}`, { headers: NH() }); if (!r.ok) return []; const p = await r.json();
    const v = (p.properties?.Value?.rich_text || []).map((t: any) => t.plain_text || "").join("");
    return v.split(/\n+/).map((l: string) => l.split("|")).filter((x: string[]) => x.length >= 2 && /^(claire|victoria|both)$/i.test(x[0].trim())).map((x: string[]) => [norm(x.slice(1).join("|")), x[0].trim().toLowerCase()] as [string, string]).filter(([n]) => n);
  } catch { return []; }
}
export function ownerOf(title: string, creator: string, ov: [string, string][]): { owner: string; why: string } {
  const n = norm(title);
  const o = ov.find(([k]) => n === k || n.startsWith(k)); if (o) return { owner: o[1], why: "set by you" };
  const c = /\b(claire|papi)\b/i.test(title), v = /\b(victoria|vic|tiny)\b/i.test(title);
  if (c && v) return { owner: "both", why: "both named" };
  if (c) return { owner: "claire", why: "named" };
  if (v) return { owner: "victoria", why: "named" };
  if (SHARED.test(title)) return { owner: "both", why: "a shared kind of plan" };
  const who = EMAIL[String(creator || "").toLowerCase()]; if (who) return { owner: who, why: "added by " + (who === "claire" ? "Claire" : "Victoria") };
  return { owner: "both", why: "shared by default" };
}
const parts = (iso: string) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }; };
const hm = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; const h12 = ((h + 11) % 12) + 1; return mm ? `${h12}:${String(mm).padStart(2, "0")}` : `${h12}`; };
const ap = (m: number) => (Math.floor(m / 60) % 24 < 12 ? "am" : "pm");
const range = (s: number, e: number) => (ap(s) === ap(e) ? `${hm(s)}-${hm(e)}${ap(e)}` : `${hm(s)}${ap(s)}-${hm(e)}${ap(e)}`);
if (import.meta.main) Deno.serve(async (req) => {
  try {
    const { data } = await sb().from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!data?.value || req.headers.get("x-zone-key") !== data.value) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({}));
    const me = String(body?.person || "claire").toLowerCase();
    const fam: any[] = Array.isArray(body?.fam) ? body.fam : typeof body?.fam === "string" ? (() => { try { return JSON.parse(body.fam); } catch { return []; } })() : [];
    const ov = await overrides();
    const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    const keep: any[] = [], partner: any[] = [], lines: string[] = [], decided: any[] = [], record: any[] = [];
    for (const ev of fam) {
      const title = String(ev?.summary || "").trim(); if (!title) continue;
      const { owner, why } = ownerOf(title, ev?.creator?.email || "", ov);
      const allDay = !!(ev?.start?.date && !ev?.start?.dateTime);
      const start = ev?.start?.dateTime || ev?.start?.date || "", end = ev?.end?.dateTime || ev?.end?.date || "";
      const sp = allDay ? { date: String(start).slice(0, 10), min: -1 } : start ? parts(start) : { date: "", min: -1 }; const epp = !allDay && end ? parts(end) : null;
      decided.push({ title, owner, why });
      if (sp.date) record.push({ d: sp.date, s: sp.min, t: allDay ? "all day" : range(sp.min, epp && epp.date === sp.date ? epp.min : 1439), title, owner, why });
      if (owner === "both" || owner === me) { keep.push(ev); continue; }
      partner.push({ title, start, end, allDay, owner });
      if (!allDay && start && sp.date === today) lines.push(`${record[record.length - 1].t} · ${title}`);
      else if (allDay && String(start).slice(0, 10) <= today && (!end || String(end).slice(0, 10) > today)) lines.push(`all day · ${title}`);
    }
    // v2: record the week's decisions (both briefs send the same Fam window; the later run just rewrites the same list)
    try { if (NK() && record.length) { const s = JSON.stringify({ at: new Date().toISOString(), from: today, events: record.slice(0, 120) }).replace(/\\/g, "/"); const rt: any[] = []; for (let i = 0; i < s.length && rt.length < 90; i += 1900) rt.push({ text: { content: s.slice(i, i + 1900) } });
      await fetch(`https://api.notion.com/v1/pages/${FAM_EVENTS_PAGE}`, { method: "PATCH", headers: NH(), body: JSON.stringify({ properties: { Value: { rich_text: rt }, Check: { rich_text: [{ text: { content: `Decided ${new Date().toLocaleString("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", minute: "2-digit" })} for ${me}'s brief · ${record.length} events` } }] } } }) }); } } catch { /* best effort */ }
    return json({ fam: keep, partner, partner_lines: lines, decided });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
