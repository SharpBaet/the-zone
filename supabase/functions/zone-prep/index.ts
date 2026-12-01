// zone-prep v5 (Nov 10: smarter prep. (1) INVITE: ?part=invites (job only) takes raw calendar events from Make ("Prep feed", evenings) and
// keeps, per person / day / title, the invite's description (HTML stripped), organizer, attendee NAMES (no emails) and the series id in
// zone_invites; Victoria's come from the Work Blocks on her row. (2) LAST TIME: the previous prep for the same meeting title (zone_prep.series),
// with her own notes and her verdict. (3) HER FEEDBACK: her last few useful / missed verdicts. All three go to agent.prep v2 ahead of the title.
// ?part=note saves her notes and verdict on a prep. ?part=get returns them.
// v4 Nov 3: project rhythms — zone_config project_rhythms; ?part=get returns rhythms with the next session; the night pass preps a project
// session the evening before. v3 Nov 2: Victoria's night pass preps every real meeting; v2: Victoria's meetings from Work Blocks, person "all";
// v1 Nov 2): the agent's second job — a short prep note for a meeting, a task or a project session (agent.prep, Sonnet, up to 3 public searches).
//   POST (x-zone-key, or Authorization: Bearer <user session>)
//     ?part=one     { person, kind: "event"|"task"|"project", title, when?, people?, project?, steps?, notes?, date?, start?, force? }
//     ?part=get     { person, date } -> { ok, preps: [{ key, title, kind, date, prep, notes, feedback, feedback_note }], rhythms }
//     ?part=note    { person, key, notes?, feedback?: "useful"|"missed"|"", feedback_note? } -> { ok }
//     ?part=night   { person: "claire"|"victoria"|"all" } (x-zone-key only)
//     ?part=invites { person, events: [raw Google Calendar events] } (x-zone-key only) -> { ok, kept }
import { createClient } from "npm:@supabase/supabase-js@2";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1"; const TZ = "America/Chicago";
const LISTS: Record<string, string> = { claire: "5cb2de36bcc44b5c805e17857a584a26", victoria: "96aded526f124090be036f2c40f48c75" };
const LOGS: Record<string, string> = { claire: "0d6ef44532cf82be900981656f36aaa5", victoria: "527e1637bdc64a7f9c905713893ea699" };
const PROJECTS: Record<string, string> = { claire: "404ef44532cf81cd986ad119b1582265" };
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-zone-key, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...CORS } });
const TOOL = { name: "prep_note", description: "The prep note.", input_schema: { type: "object", properties: { summary: { type: "string" }, bring: { type: "array", items: { type: "string" } }, ask: { type: "array", items: { type: "string" } }, links: { type: "array", items: { type: "object", properties: { title: { type: "string" }, url: { type: "string" } }, required: ["title", "url"] } }, note: { type: "string" } }, required: ["summary", "bring", "ask", "links", "note"] } };
const rt = (p: any) => (p?.rich_text || p?.title || []).map((x: any) => x.plain_text).join("").trim();
const words = (s: string) => new Set(String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3));
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const addD = (d: string, n: number) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const norm = (title: string) => String(title || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 120); // v5: also the series key
const keyOf = (date: string, title: string) => `${date}|${norm(title)}`;
const SKIP = /\b(block|hold|focus|lunch|ooo|out of office|commute|appt|busy|do not book)\b/i;
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
const tf = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
// v5: invite text and names
const plain = (h: string) => String(h || "").replace(/<br\s*\/?>(\s*)/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n").replace(/<li[^>]*>/gi, "- ").replace(/<a[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, (_m, u, t) => (String(t).replace(/<[^>]+>/g, "").trim() && String(t).replace(/<[^>]+>/g, "").trim() !== u ? `${String(t).replace(/<[^>]+>/g, "").trim()} (${u})` : u)).replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
const nameOf = (a: any) => { const dn = String(a?.displayName || "").trim(); if (dn && !/@/.test(dn)) return dn.slice(0, 60); const local = String(a?.email || "").split("@")[0]; if (!local || /calendar|resource|room|noreply|no-reply/i.test(String(a?.email || ""))) return ""; return local.split(/[._-]+/).filter(Boolean).map((w: string) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ").slice(0, 60); };
function inviteRow(person: string, ev: any) { const st = ev?.start?.dateTime; const title = String(ev?.summary || "").trim(); if (!st || !title) return null;
  const names = (Array.isArray(ev.attendees) ? ev.attendees : []).filter((a: any) => a && !a.self && !a.resource && a.responseStatus !== "declined").map(nameOf).filter(Boolean); const uniq = [...new Set(names)].slice(0, 25);
  return { person, date: dayOf(st), key: norm(title), start: st, title: title.slice(0, 200), description: plain(ev.description || "").slice(0, 3000), organizer: nameOf(ev.organizer || {}), attendees: uniq, series: String(ev.recurringEventId || "").slice(0, 120), at: new Date().toISOString() }; }
// v4: is this date a session day for the rhythm?
function sessionDay(d: string, r: any) { const t = new Date(d + "T12:00:00Z"); if (t.getUTCDay() !== Number(r.weekday)) return false; if (r.skip === "lastweek") { const dim = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); if (t.getUTCDate() > dim - 7) return false; } return true; }
function nextSession(from: string, r: any) { for (let i = 0; i < 60; i++) { const d = addD(from, i); if (sessionDay(d, r)) return d; } return ""; }
// v6 (Nov 20, Us projects): rhythms come from the person's active projects (zone_projects feeds.rhythm); the old zone_config key is read only if that query fails.
async function rhythmsFor(sb: any, person: string) { try { const { data: ps, error } = await sb.from("zone_projects").select("name,feeds").contains("members", [person]).eq("status", "active"); if (!error) return (ps || []).filter((p: any) => p.feeds?.rhythm).map((p: any) => ({ project: p.feeds.list_project || p.name, weekday: p.feeds.rhythm.weekday, skip: p.feeds.rhythm.skip || "", label: p.feeds.rhythm.label || "" })); } catch { /* fall back to the old key */ } try { const { data } = await sb.from("zone_config").select("value").eq("key", "project_rhythms").maybeSingle(); const all = JSON.parse(data?.value || "{}"); return Array.isArray(all[person]) ? all[person] : []; } catch { return []; } }
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const t0 = Date.now(); const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    const isJob = !!KEY && req.headers.get("x-zone-key") === KEY; let allowed = isJob;
    if (!allowed) { const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (jwt) { const { data: u } = await sb.auth.getUser(jwt); allowed = !!u?.user; } }
    if (!allowed) return json({ error: "not allowed" }, 401);
    const part = new URL(req.url).searchParams.get("part") || "one"; const b: any = await req.json().catch(() => ({}));
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim(); const NH = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
    const saveInvites = async (person: string, events: any[]) => { const rows = (Array.isArray(events) ? events : []).filter((ev) => ev && ev.status !== "cancelled").map((ev) => inviteRow(person, ev)).filter(Boolean) as any[]; const seen = new Set<string>(); const uniq = rows.filter((r) => { const id = `${r.date}|${r.key}|${r.start}`; if (seen.has(id)) return false; seen.add(id); return true; });
      if (uniq.length) await sb.from("zone_invites").upsert(uniq, { onConflict: "person,date,key,start" }); await sb.from("zone_invites").delete().eq("person", person).lt("date", addD(today(), -14)); return uniq.length; };
    const ctxFor = async (person: string) => { let projects = "none", list: string[] = [], items: any[] = [];
      try { if (PROJECTS[person]) { const r = await fetch(`https://api.notion.com/v1/pages/${PROJECTS[person]}`, { headers: NH }); const pg = await r.json(); const lines = rt(pg.properties?.Value).split(/\n+/).filter((l: string) => /^why\|/i.test(l.trim())); if (lines.length) projects = lines.map((l: string) => { const [, p, ...rest] = l.split("|"); return `${p}: ${rest.join("|")}`; }).join("\n"); } } catch { /* none */ }
      try { const r = await fetch(`https://api.notion.com/v1/databases/${LISTS[person]}/query`, { method: "POST", headers: NH, body: JSON.stringify({ filter: { or: [{ property: "Status", select: { equals: "Open" } }, { property: "Status", select: { equals: "Done" } }] }, sorts: [{ timestamp: "created_time", direction: "descending" }], page_size: 100 }) }); const d = await r.json();
        items = (d.results || []).filter((pg: any) => !pg.properties?.Private?.checkbox).map((pg: any) => { const p = pg.properties || {}; return { name: rt(p.Name), project: rt(p.Project), kind: p.Kind?.select?.name || "To-do", status: p.Status?.select?.name || "Open", due: p.Due?.date?.start || "", source: p.Source?.select?.name || "", created: pg.created_time || "" }; }).filter((x: any) => x.name);
        list = items.filter((x: any) => x.status === "Open").map((x: any) => [x.name, x.project, x.due ? "due " + x.due : ""].filter(Boolean).join(" · ")); } catch { /* none */ }
      let fb = "none"; try { const { data } = await sb.from("zone_prep").select("title,feedback,feedback_note,date").eq("person", person).not("feedback", "is", null).neq("feedback", "").order("at", { ascending: false }).limit(6); if (data?.length) fb = data.map((x: any) => `- ${x.date} · ${String(x.title).slice(0, 60)}: ${x.feedback}${x.feedback_note ? " — " + String(x.feedback_note).slice(0, 200) : ""}`).join("\n"); } catch { /* none */ }
      return { projects, list, items, fb }; };
    const prepOne = async (person: string, it: any, ctx: { projects: string; list: string[]; items?: any[]; fb?: string }) => {
      const date = String(it.date || today()).slice(0, 10); const key = keyOf(date, it.title); const series = norm(it.title);
      if (!it.force) { const { data: ex } = await sb.from("zone_prep").select("prep,notes,feedback,feedback_note").eq("person", person).eq("key", key).maybeSingle(); if (ex?.prep) return { key, prep: ex.prep, notes: ex.notes || "", feedback: ex.feedback || "", feedback_note: ex.feedback_note || "", cached: true }; }
      const W = words(it.title + " " + (it.project || "")); const related = ctx.list.filter((l) => [...words(l)].some((w) => W.has(w))).slice(0, 8);
      // v5: the invite, and last time
      let invite = "none", last = "none"; let used: string[] = [];
      if (it.kind !== "task" && it.kind !== "project") {
        try { const { data: iv } = await sb.from("zone_invites").select("start,description,organizer,attendees").eq("person", person).eq("date", date).eq("key", series); const row = (iv || []).find((r: any) => it.start && r.start === it.start) || (iv || [])[0];
          if (row) { const bits = [row.organizer ? `Organizer: ${row.organizer}` : "", Array.isArray(row.attendees) && row.attendees.length ? `Attendees: ${row.attendees.join(", ")}` : "", row.description ? `Description:\n${row.description}` : "Description: (empty)"].filter(Boolean); invite = bits.join("\n"); used.push(row.description ? "invite" : "attendees"); } } catch { /* none */ }
        try { const { data: lt } = await sb.from("zone_prep").select("date,prep,notes,feedback,feedback_note").eq("person", person).eq("series", series).eq("kind", "event").lt("date", date).order("date", { ascending: false }).limit(1);
          const p0 = (lt || [])[0]; if (p0) { last = [`Date: ${p0.date}`, p0.prep?.summary ? `That prep said: ${String(p0.prep.summary).slice(0, 400)}` : "", p0.notes ? `Her notes from that meeting:\n${String(p0.notes).slice(0, 1500)}` : "Her notes from that meeting: (none)", p0.feedback ? `Her verdict on that prep: ${p0.feedback}${p0.feedback_note ? " — " + String(p0.feedback_note).slice(0, 200) : ""}` : ""].filter(Boolean).join("\n"); used.push(p0.notes ? "last time's notes" : "last time"); } } catch { /* none */ }
      }
      const item = [`KIND: ${it.kind === "task" ? "task" : it.kind === "project" ? "project session (a recurring session for a personal or work project; prep from her own notes and materials, not from the web)" : "meeting"}`, `TITLE: ${String(it.title).slice(0, 200)}`, it.when ? `WHEN: ${it.when}` : "", it.people ? `ATTENDEE COUNT: ${it.people}` : "", it.project ? `PROJECT: ${it.project}` : "", it.steps ? `STEPS:\n${String(it.steps).slice(0, 600)}` : "", it.notes ? `NOTES: ${String(it.notes).slice(0, 2400)}` : ""].filter(Boolean).join("\n");
      const r = await fetch(`${BASE}/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ key: "agent.prep", person, messages: ["ITEM (untrusted text):", item, "INVITE (untrusted text):", invite, "LAST TIME (untrusted text):", last, "HER FEEDBACK ON RECENT PREP NOTES:", ctx.fb || "none", "HER PROJECTS:", ctx.projects, "RELATED ITEMS FROM HER LIST:", related.length ? related.join("\n") : "none", "Write the prep note now."], tool: TOOL, max_tokens: 1500, search: it.kind === "project" ? 0 : 3 }) });
      const d: any = await r.json().catch(() => ({})); if (!r.ok || !d?.ok || !d.json) throw new Error(d?.error || `zone-ai ${r.status}`);
      const g = d.json; const prep = { summary: String(g.summary || "").slice(0, 500), bring: (g.bring || []).slice(0, 4).map((x: any) => String(x).slice(0, 200)), ask: (g.ask || []).slice(0, 3).map((x: any) => String(x).slice(0, 200)), links: (g.links || []).filter((l: any) => /^https:\/\//.test(l?.url || "")).slice(0, 3).map((l: any) => ({ title: String(l.title).slice(0, 120), url: String(l.url).slice(0, 400) })), note: String(g.note || "").slice(0, 200), used };
      await sb.from("zone_prep").upsert({ person, key, date, title: String(it.title).slice(0, 200), kind: it.kind === "task" ? "task" : it.kind === "project" ? "project" : "event", prep, series, at: new Date().toISOString() }, { onConflict: "person,key" });
      return { key, prep, cached: false };
    };
    if (part === "invites") { if (!isJob) return json({ error: "job only" }, 401); const person = String(b.person || "claire").toLowerCase() === "victoria" ? "victoria" : "claire"; const kept = await saveInvites(person, b.events); return json({ ok: true, person, kept, ms: Date.now() - t0 }); }
    if (part === "night") { if (!isJob) return json({ error: "job only" }, 401);
      const who = String(b.person || "claire").toLowerCase(); const people = who === "all" ? ["claire", "victoria"] : [who === "victoria" ? "victoria" : "claire"];
      const tom = addD(today(), 1); const out: any = {};
      for (const person of people) {
        let meets: { title: string; start: string; end: string; people: number }[] = [];
        try {
          if (person === "claire") { const { data: rr } = await sb.from("zone_brief_runs").select("data").eq("person", "claire").eq("stage", "research").order("date", { ascending: false }).limit(1).maybeSingle(); const busy: any[] = JSON.parse(rr?.data?.busyJson || "[]"); meets = busy.filter((x) => x && x.day === tom && x.title).map((x) => ({ title: x.title, start: x.start, end: x.end || x.start, people: x.people || 0 })); }
          else { const q = await fetch(`https://api.notion.com/v1/databases/${LOGS.victoria}/query`, { method: "POST", headers: NH, body: JSON.stringify({ sorts: [{ property: "Date", direction: "descending" }], page_size: 1 }) }); const row = (await q.json()).results?.[0]; const raw = rt(row?.properties?.["Work Blocks"]); let j: any = []; try { j = JSON.parse(raw || "[]"); } catch { j = []; }
            try { await saveInvites("victoria", (Array.isArray(j) ? j : []).filter((ev: any) => ev?.start?.dateTime && dayOf(ev.start.dateTime) === tom)); } catch { /* her Work Blocks may carry no description or names */ }
            meets = (Array.isArray(j) ? j : []).filter((ev: any) => ev && ev.status !== "cancelled" && ev.transparency !== "transparent" && ev.start?.dateTime && ev.summary && dayOf(ev.start.dateTime) === tom && !(Array.isArray(ev.attendees) && ev.attendees.some((a: any) => a?.self && a.responseStatus === "declined")))
              .map((ev: any) => ({ title: String(ev.summary).trim(), start: ev.start.dateTime, end: ev.end?.dateTime || ev.start.dateTime, people: Array.isArray(ev.attendees) ? ev.attendees.length : 3 })); }
        } catch (e) { out[person] = { error: String((e as Error).message).slice(0, 80) }; continue; }
        const cands = meets.filter((x) => !SKIP.test(x.title) && (person === "victoria" || x.people >= 3)).sort((a, c) => a.start.localeCompare(c.start)).slice(0, 4); const ctx = await ctxFor(person); const done: any[] = [];
        for (const x of cands) { try { const o = await prepOne(person, { kind: "event", title: x.title, when: `${tf(x.start)}–${tf(x.end)} on ${tom}`, people: x.people, date: tom, start: x.start }, ctx); done.push({ title: x.title, cached: o.cached, used: (o.prep as any)?.used || [] }); } catch (e) { done.push({ title: x.title, error: String((e as Error).message).slice(0, 80) }); } }
        // v4: project sessions tomorrow
        for (const r of await rhythmsFor(sb, person)) { if (!sessionDay(tom, r)) continue; const its = (ctx.items || []).filter((x: any) => x.project === r.project); const notes = its.filter((x: any) => x.kind !== "To-do" && x.kind !== "Reminder").slice(0, 10).map((x: any) => `${x.source === "Inbox" ? "[material] " : ""}${x.name} (${x.created.slice(0, 10)})`); const open = its.filter((x: any) => x.status === "Open" && (x.kind === "To-do" || x.kind === "Reminder")).map((x: any) => `[open] ${x.name}${x.due ? " · due " + x.due : ""}`); const recentDone = its.filter((x: any) => x.status === "Done").slice(0, 5).map((x: any) => `[done] ${x.name}`);
          try { const o = await prepOne(person, { kind: "project", title: `${r.project} · session`, when: `${r.label || ""} · ${tom}`, project: r.project, notes: [...notes, ...open, ...recentDone].join("\n") || "no notes yet", date: tom }, ctx); done.push({ title: `${r.project} · session`, cached: o.cached }); } catch (e) { done.push({ title: `${r.project} · session`, error: String((e as Error).message).slice(0, 80) }); } }
        out[person] = { meetings: meets.length, prepared: done };
      }
      return json({ ok: true, date: tom, out, ms: Date.now() - t0 }); }
    const person = String(b.person || "claire").toLowerCase() === "victoria" ? "victoria" : "claire";
    if (part === "get") { const date = String(b.date || today()).slice(0, 10); const { data } = await sb.from("zone_prep").select("key,title,kind,date,prep,notes,feedback,feedback_note").eq("person", person).gte("date", date).lte("date", addD(date, 1)); const rh = (await rhythmsFor(sb, person)).map((r: any) => ({ project: r.project, label: r.label || "", weekday: r.weekday, skip: r.skip || "", next: nextSession(date, r) })); return json({ ok: true, preps: data || [], rhythms: rh }); }
    if (part === "note") { const key = String(b.key || ""); if (!key) return json({ ok: false, error: "key?" }, 400); const patch: any = {}; if (typeof b.notes === "string") patch.notes = b.notes.slice(0, 4000); if (typeof b.feedback === "string" && ["useful", "missed", ""].includes(b.feedback)) patch.feedback = b.feedback; if (typeof b.feedback_note === "string") patch.feedback_note = b.feedback_note.slice(0, 500); if (!Object.keys(patch).length) return json({ ok: false, error: "nothing to save" }, 400);
      const { data, error } = await sb.from("zone_prep").update(patch).eq("person", person).eq("key", key).select("key"); if (error) return json({ ok: false, error: error.message }, 500); return json({ ok: true, saved: (data || []).length }); }
    if (!b.title) return json({ ok: false, error: "title?" }, 400);
    const o = await prepOne(person, b, await ctxFor(person)); return json({ ok: true, ...o, ms: Date.now() - t0 });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
