// zone-roadmap v2 (Nov 23, "Live roadmap 3b" chat; v2 reads up to 10 Log pages, v1 stopped at 6 before reaching 8 days back, and rules.js
// v2 no longer reads "pickup" as "pick"): builds the live roadmap page's status record. Claire's Zone only. No AI, no Make.
//   POST (x-zone-key) ?part=check  -> { ok, log: <can NOTION_KEY read the Build Log page?>, list: <can it query the Zone List?> }
//   POST (x-zone-key) ?part=build  -> reads zone_roadmap "doc" (stashed by zone-feedback v5 at the 4:00am sort), the Build Log's newest
//        entries (Notion page 3f6ef44532cf81648b78dc715cd85f64: its Current state heading and sections, and every Log entry from the last
//        8 days) and the Zone List rows with Area = Zone build (page bodies for open tasks and tasks done in the last 14 days), applies the
//        rules in rules.js and upserts zone_roadmap "status" (the previous record moves to "status_prev"). Answers { ok, summary, errors }.
//        Add ?dry=1 to get the record back without storing it.
//   POST (x-zone-key) ?part=get    -> { ok, status }  (the stored record, for checks)
// Called nightly at 4:20am Central by pg_cron job zone-roadmap-nightly (created with zone_cron_set), after the 4:00am sort.
// The page (artifact LVJVhWN3H7e92pWGqbMYdZ) reads "status" and "marks" through the Supabase connector and writes marks only through the
// SQL function zone_roadmap_mark. This function never writes marks, the doc, the Log or the tasks.
import { createClient } from "npm:@supabase/supabase-js@2";
import { build, ymd, TZ } from "./rules.js";
const LOG_PAGE = "3f6ef44532cf81648b78dc715cd85f64";
const LIST_DB = "5cb2de36bcc44b5c805e17857a584a26";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function notion(NK: string, path: string, method = "GET", body?: unknown) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`https://api.notion.com/v1/${path}`, { method, headers: { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status === 429 || r.status >= 500) { await sleep(800 * (i + 1)); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`notion ${r.status}${j?.code ? " " + j.code : ""}`);
    return j;
  }
  throw new Error("notion busy");
}
const plain = (rt: any[]) => (rt || []).map((t: any) => t?.plain_text || "").join("");
const allBold = (rt: any[]) => (rt || []).filter((t: any) => (t?.plain_text || "").trim()).length > 0 && (rt || []).filter((t: any) => (t?.plain_text || "").trim()).every((t: any) => t?.annotations?.bold);
function blockText(b: any) { const v = b?.[b?.type]; return v?.rich_text ? plain(v.rich_text) : ""; }
// Central wall time -> ISO instant
function chiIso(y: number, mo: number, d: number, h: number, mi: number) {
  const guess = Date.UTC(y, mo - 1, d, h, mi) + 6 * 3600e3;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return new Date(guess + (Date.UTC(y, mo - 1, d, h, mi) - asUtc)).toISOString();
}
const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const HEAD = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s+([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2}),?\s+(?:about\s+|\\?~\s*|around\s+)?(\d{1,2})(?::(\d\d))?\s*([ap]m)?/;
function parseHead(text: string, today: string) {
  const m = text.match(HEAD); if (!m || !MON[m[2].toLowerCase()]) return null;
  const mo = MON[m[2].toLowerCase()]; let y = +today.slice(0, 4); if (mo > +today.slice(5, 7) + 1) y -= 1;
  let h = +m[4]; const mi = m[5] ? +m[5] : 0; const ap = (m[6] || "").toLowerCase(); if (ap === "pm" && h < 12) h += 12; if (ap === "am" && h === 12) h = 0;
  const chat = (text.match(/·\s*["“]([^"”]+)["”]/) || [])[1] || "";
  const label = `${m[1]} ${m[2]} ${+m[3]}${m[4] ? `, ${m[4]}${m[5] ? ":" + m[5] : ""}${ap}` : ""}`;
  return { iso: chiIso(y, mo, +m[3], h, mi), chat, label };
}
async function readLog(NK: string, today: string) {
  const entries: any[] = []; const current: any = { heading: "", sections: [], openItems: 0 };
  let section = "", cur: any = null, cursor = "", pages = 0, stop = false; const oldest = new Date(Date.parse(today + "T12:00:00Z") - 9 * 864e5).toISOString();
  while (!stop && pages < 10) {
    const j = await notion(NK, `blocks/${LOG_PAGE}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`); pages++;
    for (const b of j.results || []) {
      const t = blockText(b).trim(); const isHead = /^heading_/.test(b.type);
      if (isHead) { const n = t.toLowerCase(); if (n.startsWith("current state")) { section = "current"; current.heading = t; continue; } if (n.startsWith("log")) { section = "log"; continue; } if (section === "current") section = "after"; continue; }
      if (section === "current") {
        const rt = b?.[b.type]?.rich_text || [];
        if (b.type === "bulleted_list_item" || b.type === "numbered_list_item") { if (!cur) { cur = { title: "", items: [] }; current.sections.push(cur); } if (cur.items.length < 8) cur.items.push(t.slice(0, 420)); if (/^open between chats/i.test(cur.title)) current.openItems++; continue; }
        if (b.type === "paragraph" && t && allBold(rt.slice(0, 1))) { const lead = plain(rt.slice(0, 1)).trim(); cur = { title: lead.slice(0, 120), items: [t.slice(lead.length).trim().slice(0, 420)].filter(Boolean) }; current.sections.push(cur); }
        continue;
      }
      if (section !== "log" || b.type !== "paragraph" || !t) continue;
      const h = parseHead(t, today);
      if (h) { if (h.iso < oldest) { stop = true; break; } entries.push({ ...h, head: t.slice(0, 1500), body: "" }); continue; }
      const e = entries[entries.length - 1]; if (e && e.body.length < 2000) e.body += (e.body ? "\n" : "") + t;
    }
    if (!j.has_more) break; cursor = j.next_cursor;
  }
  return { entries, current, pages };
}
async function readTasks(NK: string, today: string) {
  const rows: any[] = []; let cursor = "";
  for (let i = 0; i < 3; i++) {
    const j = await notion(NK, `databases/${LIST_DB}/query`, "POST", { page_size: 100, filter: { property: "Area", select: { equals: "Zone build" } }, sorts: [{ timestamp: "created_time", direction: "descending" }], ...(cursor ? { start_cursor: cursor } : {}) });
    for (const p of j.results || []) { const pr = p.properties || {};
      rows.push({ id: p.id, url: p.url, name: plain(pr.Name?.title || []).trim(), status: pr.Status?.select?.name || "", due: pr.Due?.date?.start?.slice(0, 10) || "", doneOn: pr["Done On"]?.date?.start?.slice(0, 10) || "", created: p.created_time, edited: p.last_edited_time, body: "", notes: "" }); }
    if (!j.has_more) break; cursor = j.next_cursor;
  }
  const since = new Date(Date.parse(today + "T12:00:00Z") - 15 * 864e5).toISOString();
  const want = rows.filter((t) => t.status === "Open" || (t.status === "Done" && (t.edited || "") >= since)).slice(0, 40);
  for (let i = 0; i < want.length; i += 3) {
    await Promise.all(want.slice(i, i + 3).map(async (t) => {
      try { const j = await notion(NK, `blocks/${t.id.replace(/-/g, "")}/children?page_size=100`); let inNotes = false; const body: string[] = [], notes: string[] = [];
        for (const b of j.results || []) { const s = blockText(b).trim(); if (/^heading_/.test(b.type) && /^notes\b/i.test(s)) { inNotes = true; continue; } if (s) (inNotes ? notes : body).push(s); }
        t.body = body.join("\n").slice(0, 3000); t.notes = notes.join("\n").slice(0, 1500); } catch (e) { t.body_error = String((e as Error).message || e); }
    }));
  }
  return rows;
}
Deno.serve(async (req) => {
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const q = new URL(req.url).searchParams; const part = q.get("part") || "build"; const dry = q.get("dry") === "1";
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim();
    if (part === "check") {
      const out: any = { ok: true, key: !!NK };
      try { const p = await notion(NK, `pages/${LOG_PAGE}`); out.log = { ok: true, title: plain(p?.properties?.title?.title || []) }; } catch (e) { out.log = { ok: false, error: String((e as Error).message || e) }; out.ok = false; }
      try { await notion(NK, `blocks/${LOG_PAGE}/children?page_size=1`); out.log_blocks = true; } catch (e) { out.log_blocks = String((e as Error).message || e); out.ok = false; }
      try { await notion(NK, `databases/${LIST_DB}/query`, "POST", { page_size: 1 }); out.list = true; } catch (e) { out.list = String((e as Error).message || e); out.ok = false; }
      return json(out);
    }
    if (part === "get") { const { data } = await sb.from("zone_roadmap").select("data,at").eq("key", "status").maybeSingle(); return json({ ok: true, status: data?.data || null, at: data?.at || null }); }
    if (part !== "build") return json({ ok: false, error: "part?" }, 400);
    const now = new Date(); const today = ymd(now); const errors: Record<string, string> = {};
    const { data: dr } = await sb.from("zone_roadmap").select("data").eq("key", "doc").maybeSingle(); const doc = dr?.data || null;
    if (!doc) errors.doc = "no doc stashed yet (zone-feedback v5 stashes it at the 4:00am sort)";
    let log: any = { entries: [], current: {} }; try { log = await readLog(NK, today); } catch (e) { errors.log = String((e as Error).message || e); }
    let tasks: any[] = []; try { tasks = await readTasks(NK, today); } catch (e) { errors.tasks = String((e as Error).message || e); }
    const rec: any = (build as any)({ doc, entries: log.entries, current: log.current, tasks, now, errors });
    rec.sources = { doc_at: doc?.at || null, log_entries: log.entries.length, log_pages: log.pages || 0, tasks: tasks.length };
    const summary = `needs ${rec.tiles.needs.n} · in progress ${rec.tiles.progress.n} · blocked ${rec.tiles.blocked.n} · shipped ${rec.tiles.shipped.n} · drift ${rec.drift.behind}+${rec.drift.possible} · suggested ${rec.drift.suggested.length}`;
    if (dry) return json({ ok: true, dry: true, summary, errors, status: rec });
    const { data: prev } = await sb.from("zone_roadmap").select("data,at").eq("key", "status").maybeSingle();
    if (prev?.data) await sb.from("zone_roadmap").upsert({ key: "status_prev", data: prev.data, at: prev.at });
    const { error } = await sb.from("zone_roadmap").upsert({ key: "status", data: rec, at: rec.at });
    if (error) return json({ ok: false, error: error.message, summary }, 500);
    return json({ ok: true, summary, errors, sources: rec.sources });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e).slice(0, 300) }, 500); }
});
