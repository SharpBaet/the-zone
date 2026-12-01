// zone-projects v4 (Dec 1 2026, Us projects step 8): ?part=draft { text, whose? } -> { draft: { name, kind, target_date, trail, steps, questions } }.
// A few sentences go to zone-ai (prompt projects.draft, forced tool) with today's date and the active kinds; the answer is cleaned here
// (kind must be an active kind, dates YYYY-MM-DD, the trail through cleanTrail) and returned. Nothing is saved: the app fills its New
// project sheet with it, and create saves the trail as usual.
// v3 (Dec 1 2026, Us projects step 9): after an add the other members can see (in an "ours" project whose speak.notify is on),
// the other members are told through zone-notify ?part=project, in the background, so the answer is not held up. Told: a shared update or
// a reply (not a held one, and not a heart), and a new visit, question or paper. A held update tells them when its writer shares it.
// v2 (Nov 20 2026, "Us projects" build chat; v2: a partial sections list no longer switches the others off): the standard project record, for Mine and Ours projects.
// Tables: zone_project_kinds (kinds are rows, so "save as a kind" needs no build), zone_projects (one record per project),
// zone_project_trail (chapters, and milestones under them), zone_project_items (every other section: visits, updates,
// paperwork, questions, people, costs, notes, and any kind-specific section such as packing).
// Steps are NOT stored here: they stay ordinary List tasks whose Project text equals the project's feeds.list_project.
// No project name, sender or content belongs in this file: the app's repo is public and this file follows the same rule.
// Built for any person in zone_people. An "ours" project belongs to everyone in zone_people at the time it is made.
//   POST (Authorization: Bearer <user session>; the person comes from zone_people by the signed-in email, never from the body.
//         Or x-zone-key with { person } for jobs and tests.)
//     ?part=kinds                                   -> { kinds }
//     ?part=list      { done?: true }               -> { projects: [...summary] }   active and paused; done too when asked
//     ?part=draft     { text, whose? }              -> { draft } (v4; nothing saved)
//     ?part=get       { id }                        -> { project, trail, items, me, can_settings }
//     ?part=create    { name, kind, whose?, colour?, target_date?, sections?, feeds?, speak?, trail?, settings_edit?, step_owner?, alice? }
//     ?part=update    { id, ...the same fields, status? }   settings: the owner, or any member when settings_edit is "both"
//     ?part=delete    { id, confirm: <the project's exact name> }   owner only; removes the project and everything in it
//     ?part=save_kind { id, name }                  -> a new kind made from this project's sections, trail shape and speak settings
//     ?part=trail     { op: "add", project, parent?, title, date?, state? } | { op: "set", id, title?, date?, state?, pos? } | { op: "remove", id }
//                     no parent = a chapter; with parent = a milestone (state done | here | upcoming). One "here" per project:
//                     setting a milestone to here turns the previous here into done.
//     ?part=item_add  { project, section, title?, body?, date?, start?, end?, status?, owner?, link?, data?, source?, share? }
//     ?part=item_set  { id, title?, body?, date?, start?, end?, status?, owner?, link?, data?, pos? }
//     ?part=item_remove { id }
//     ?part=share     { id }                        -> a held update becomes shared; only its writer can do this
// WHO SEES WHAT (every reader must keep these rules):
//   - a project is visible only to its members;
//   - an update with status "held" is visible only to its writer until she shares it. The brief and the radio may only
//     ever read updates with status "shared";
//   - items in a section that is switched off are hidden, not deleted.
// Calendars a project may name in feeds.calendars: "personal" and "fam" only. The work calendar is never offered or written.
import { createClient } from "npm:@supabase/supabase-js@2";
const TZ = "America/Chicago";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, x-zone-key, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...CORS } });
const bad = (error: string, s = 400) => json({ ok: false, error }, s);
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const isDate = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ""));
const isId = (s: unknown) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s ?? ""));
const str = (v: unknown, n: number) => String(v ?? "").replace(/[ \t]+/g, " ").trim().slice(0, n);
const line = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const has = (o: any, k: string) => o != null && Object.prototype.hasOwnProperty.call(o, k);
const KEY_RE = /^[a-z][a-z0-9_]{1,23}$/;
const NOT_ITEMS = new Set(["trail", "steps"]);
const CALS = new Set(["personal", "fam"]);
const SPEAK = ["radio", "notify", "hold_updates", "sunday"];
const P_COLS = "id,name,kind,colour,target_date,status,whose,owner,members,settings_edit,step_owner,alice,sections,feeds,speak,at,updated_at,done_at";
const T_COLS = "id,parent_id,title,state,date,pos,done_at";
const I_COLS = "id,project_id,section,title,body,date,start_at,end_at,status,by,owner,link_id,data,source,pos,at,updated_at,shared_at";

type Sec = { key: string; label: string; on: boolean };
function cleanSections(input: unknown, base: Sec[]): Sec[] | string {
  if (!Array.isArray(input)) return "sections must be a list";
  const out: Sec[] = []; const seen = new Set<string>();
  for (const s of input.slice(0, 20)) { const key = String(s?.key ?? ""); if (!KEY_RE.test(key)) return `section key "${key.slice(0, 30)}" is not valid`; if (seen.has(key)) continue; seen.add(key);
    const old = base.find((x) => x.key === key); out.push({ key, label: line(s?.label, 40) || old?.label || key, on: s?.on === undefined ? (old ? old.on : true) : !!s.on }); }
  // a section left out of the list keeps its place and its switch, so a partial list changes only what it names
  for (const old of base) if (!seen.has(old.key)) out.push(old);
  return out;
}
function cleanSpeak(input: any, base: any, members: string[]): any {
  const out: any = { brief: {} };
  for (const m of members) { const b = input?.brief, o = base?.brief; out.brief[m] = typeof b === "boolean" ? b : b && typeof b[m] === "boolean" ? b[m] : typeof o === "boolean" ? o : o && typeof o[m] === "boolean" ? o[m] : true; }
  for (const k of SPEAK) out[k] = typeof input?.[k] === "boolean" ? input[k] : typeof base?.[k] === "boolean" ? base[k] : k !== "hold_updates";
  return out;
}
function cleanFeeds(input: any, base: any, name: string): any | string {
  const f = input && typeof input === "object" ? input : {}; const o = base && typeof base === "object" ? base : {};
  const out: any = {};
  const mail = has(f, "mail") ? f.mail : o.mail; out.mail = [];
  if (mail != null) { if (!Array.isArray(mail)) return "feeds.mail must be a list"; for (const m of mail.slice(0, 20)) { const from = line(typeof m === "string" ? m : m?.from, 80); if (from) out.mail.push({ from, ...(m?.area ? { area: line(m.area, 30) } : {}) }); } }
  const cals = has(f, "calendars") ? f.calendars : o.calendars; out.calendars = [];
  if (cals != null) { if (!Array.isArray(cals)) return "feeds.calendars must be a list"; for (const c of cals) { const v = String(c ?? "").toLowerCase(); if (!CALS.has(v)) return `calendar "${v.slice(0, 30)}" is not offered (personal or fam only)`; if (!out.calendars.includes(v)) out.calendars.push(v); } }
  const spoken = has(f, "spoken") ? f.spoken : o.spoken; out.spoken = [];
  if (spoken != null) { if (!Array.isArray(spoken)) return "feeds.spoken must be a list"; for (const s of spoken.slice(0, 6)) { const v = line(s, 40).toLowerCase(); if (v && !out.spoken.includes(v)) out.spoken.push(v); } }
  out.drive_folder = line(has(f, "drive_folder") ? f.drive_folder : o.drive_folder, 200);
  const r = has(f, "rhythm") ? f.rhythm : o.rhythm; out.rhythm = null;
  if (r != null) { const wd = Number(r.weekday); if (!Number.isInteger(wd) || wd < 0 || wd > 6) return "feeds.rhythm.weekday must be 0 to 6"; out.rhythm = { weekday: wd, skip: line(r.skip, 20), label: line(r.label, 120) }; }
  out.list_project = line(has(f, "list_project") ? f.list_project : o.list_project, 60) || name.slice(0, 60);
  return out;
}
function cleanTrail(input: unknown): { title: string; milestones: { title: string; date: string | null; state: string }[] }[] | string {
  if (!Array.isArray(input)) return "trail must be a list of chapters";
  const out = [];
  for (const c of input.slice(0, 12)) { const title = line(c?.title, 80); if (!title) return "a chapter needs a title"; const ms = [];
    for (const m of (Array.isArray(c?.milestones) ? c.milestones : []).slice(0, 30)) { const t = line(m?.title, 120); if (!t) return "a milestone needs a title"; const state = ["done", "here", "upcoming"].includes(m?.state) ? m.state : "upcoming"; ms.push({ title: t, date: isDate(m?.date) ? String(m.date) : null, state }); }
    out.push({ title, milestones: ms }); }
  let here = 0; for (const c of out) for (const m of c.milestones) if (m.state === "here" && ++here > 1) m.state = "upcoming";
  return out;
}

// v3: tell the other members of an "ours" project about something they can now see (zone-notify decides by each person's "projects" switch)
const TELL = new Set(["updates", "visits", "questions", "paperwork"]);
function tell(sb: any, key: string, p: any, by: string, r: any) {
  try {
    if (!key || p.whose !== "ours" || p.speak?.notify === false || !TELL.has(r.section)) return;
    if (r.section === "updates" && (r.status !== "shared" || r.data?.kind === "heart")) return;
    const to = (p.members || []).filter((m: string) => m !== by); if (!to.length) return;
    const job = (async () => { for (const person of to) { try { await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/zone-notify?part=project`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": key }, body: JSON.stringify({ person, by, project: { id: p.id, name: p.name }, item: { id: r.id, section: r.section, title: r.title || "", body: r.body || "", date: r.date || null, start_at: r.start_at || null, reply: !!r.link_id && r.section === "updates" } }) }); } catch { /* a missed push is not a failed write */ } } })();
    // @ts-ignore EdgeRuntime exists on Supabase
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(job);
  } catch { /* never fail the write */ }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const part = new URL(req.url).searchParams.get("part") || "list"; const b: any = await req.json().catch(() => ({}));
    // who is asking
    let person = "";
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    if (KEY && req.headers.get("x-zone-key") === KEY) { const want = String(b.person || "").toLowerCase(); const { data: p } = await sb.from("zone_people").select("person").eq("person", want).limit(1); person = p?.[0]?.person || ""; if (!person) return bad("unknown person"); }
    else { const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (!jwt) return json({ error: "not allowed" }, 401); const { data: u } = await sb.auth.getUser(jwt); const email = String(u?.user?.email || "").toLowerCase(); if (!email) return json({ error: "not allowed" }, 401); const { data: p } = await sb.from("zone_people").select("person").eq("email", email).maybeSingle(); person = p?.person || ""; if (!person) return json({ error: "not allowed" }, 401); }

    const fail = (e: any) => json({ ok: false, error: String(e?.message || e) }, 500);
    // a project, only if the asker is a member (anything else looks exactly like "not found")
    const load = async (id: unknown) => { if (!isId(id)) return null; const { data } = await sb.from("zone_projects").select(P_COLS).eq("id", String(id)).maybeSingle(); return data && (data.members || []).includes(person) ? data : null; };
    const canSettings = (p: any) => p.owner === person || p.settings_edit === "both";
    const view = async (p: any) => {
      const { data: t } = await sb.from("zone_project_trail").select(T_COLS).eq("project_id", p.id).order("pos", { ascending: true }).order("at", { ascending: true });
      const chapters = (t || []).filter((r: any) => !r.parent_id).map((c: any) => ({ id: c.id, title: c.title, pos: c.pos, milestones: (t || []).filter((m: any) => m.parent_id === c.id).map((m: any) => ({ id: m.id, title: m.title, state: m.state || "upcoming", date: m.date, pos: m.pos, done_at: m.done_at })) }));
      const on = (p.sections || []).filter((s: Sec) => s.on).map((s: Sec) => s.key);
      const { data: it } = await sb.from("zone_project_items").select(I_COLS).eq("project_id", p.id).order("date", { ascending: true, nullsFirst: false }).order("at", { ascending: true }).limit(2000);
      const items = (it || []).filter((r: any) => on.includes(r.section) && !(r.status === "held" && r.by !== person));
      return { ok: true, me: person, can_settings: canSettings(p), project: p, trail: chapters, items };
    };

    if (part === "kinds") { const { data, error } = await sb.from("zone_project_kinds").select("id,name,colour,sections,trail,speak,builtin,person").eq("active", true).order("pos", { ascending: true }).order("at", { ascending: true }); if (error) return fail(error); return json({ ok: true, kinds: data || [] }); }

    if (part === "list") {
      const st = b.done ? ["active", "paused", "done"] : ["active", "paused"];
      const { data: ps, error } = await sb.from("zone_projects").select(P_COLS).contains("members", [person]).in("status", st).order("at", { ascending: true }); if (error) return fail(error);
      const ids = (ps || []).map((p: any) => p.id); let tr: any[] = [], its: any[] = [];
      if (ids.length) { const a = await sb.from("zone_project_trail").select("project_id,title,date").in("project_id", ids).eq("state", "here"); tr = a.data || [];
        const c = await sb.from("zone_project_items").select("project_id,section,title,date,start_at,status").in("project_id", ids).in("section", ["visits", "questions"]).limit(5000); its = c.data || []; }
      const t0 = today();
      const projects = (ps || []).map((p: any) => { const on = (p.sections || []).filter((s: Sec) => s.on).map((s: Sec) => s.key); const h = tr.find((r) => r.project_id === p.id);
        const nv = on.includes("visits") ? its.filter((r) => r.project_id === p.id && r.section === "visits" && r.date && r.date >= t0 && r.status !== "cancelled" && r.status !== "done").sort((x, y) => String(x.start_at || x.date).localeCompare(String(y.start_at || y.date)))[0] : null;
        const q = on.includes("questions") ? its.filter((r) => r.project_id === p.id && r.section === "questions" && r.status === "open").length : 0;
        return { id: p.id, name: p.name, kind: p.kind, colour: p.colour, status: p.status, whose: p.whose, owner: p.owner, members: p.members, target_date: p.target_date, list_project: p.feeds?.list_project || p.name, speak: p.speak, here: h ? { title: h.title, date: h.date } : null, next_visit: nv ? { title: nv.title, date: nv.date, start_at: nv.start_at } : null, open_questions: q }; });
      return json({ ok: true, me: person, today: t0, projects });
    }

    if (part === "draft") { // v4
      const text = str(b.text, 4000); if (text.length < 8) return bad("say a little more");
      const { data: ks } = await sb.from("zone_project_kinds").select("id,name,sections").eq("active", true).order("pos", { ascending: true }).order("at", { ascending: true }); const kinds = ks || []; if (!kinds.length) return fail("no kinds");
      const d0 = today(); const wd = new Date(d0 + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long" });
      const kindLines = kinds.map((k: any) => `- ${k.id}: ${k.name} (sections: ${(k.sections || []).filter((s: Sec) => s.on && s.key !== "trail" && s.key !== "steps").map((s: Sec) => s.label).join(", ") || "none"})`).join("\n");
      const msg = `TODAY: ${d0} (${wd})\nWHOSE: ${b.whose === "ours" ? "ours (shared by the two of them)" : "mine (only the writer)"}\nKINDS:\n${kindLines}\n\nDESCRIPTION:\n${text}`;
      const TOOL = { name: "project_draft", description: "The drafted project.", input_schema: { type: "object", required: ["name", "kind", "trail", "steps", "questions"], properties: {
        name: { type: "string", description: "A short name, 2 to 6 words." }, kind: { type: "string", enum: kinds.map((k: any) => k.id) }, target_date: { type: ["string", "null"], description: "YYYY-MM-DD the project aims to be done by, or null." },
        trail: { type: "array", maxItems: 6, items: { type: "object", required: ["title", "milestones"], properties: { title: { type: "string" }, milestones: { type: "array", maxItems: 6, items: { type: "object", required: ["title"], properties: { title: { type: "string" }, date: { type: ["string", "null"] } } } } } } },
        steps: { type: "array", maxItems: 6, items: { type: "object", required: ["title"], properties: { title: { type: "string" }, due: { type: ["string", "null"] } } } },
        questions: { type: "array", maxItems: 6, items: { type: "string" } } } } };
      let r: Response, j: any; try { r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ key: "projects.draft", person, messages: msg, tool: TOOL, max_tokens: 1500, budget_ms: 60000 }) }); j = await r.json().catch(() => ({})); } catch (e) { return fail(e); }
      const g = j?.json; if (!r.ok || !j?.ok || !g || typeof g !== "object") return json({ ok: false, error: "the draft didn't come back. Try again?" }, 502);
      const dt = (v: unknown) => isDate(v) && String(v) >= d0 ? String(v) : null;
      const kind = kinds.some((k: any) => k.id === g.kind) ? g.kind : (kinds.find((k: any) => k.id === "blank")?.id || kinds[0].id);
      const tr = cleanTrail((Array.isArray(g.trail) ? g.trail : []).slice(0, 6).map((c: any) => ({ title: c?.title, milestones: (Array.isArray(c?.milestones) ? c.milestones : []).slice(0, 6).map((m: any) => ({ title: m?.title, date: dt(m?.date) })).filter((m: any) => line(m.title, 120)) })).filter((c: any) => line(c.title, 80)));
      const steps = (Array.isArray(g.steps) ? g.steps : []).slice(0, 6).map((x: any) => ({ title: line(x?.title, 120), due: dt(x?.due) })).filter((x: any) => x.title);
      const questions = (Array.isArray(g.questions) ? g.questions : []).slice(0, 6).map((q: any) => line(q, 200)).filter(Boolean);
      return json({ ok: true, draft: { name: line(g.name, 80), kind, target_date: dt(g.target_date), trail: typeof tr === "string" ? [] : tr, steps, questions } });
    }

    if (part === "get") { const p = await load(b.id); if (!p) return bad("not found", 404); return json(await view(p)); }

    if (part === "create") {
      const name = line(b.name, 80); if (!name) return bad("name?");
      const { data: kind } = await sb.from("zone_project_kinds").select("*").eq("id", String(b.kind || "")).eq("active", true).maybeSingle(); if (!kind) return bad("kind?");
      const whose = b.whose === "ours" ? "ours" : b.whose === "mine" || b.whose == null ? "mine" : ""; if (!whose) return bad("whose must be mine or ours");
      let members = [person]; if (whose === "ours") { const { data: all } = await sb.from("zone_people").select("person").order("person"); members = [person, ...(all || []).map((r: any) => r.person).filter((x: string) => x !== person)]; }
      const { data: mine } = await sb.from("zone_projects").select("id,name").contains("members", [person]); if ((mine || []).some((r: any) => r.name.toLowerCase() === name.toLowerCase())) return bad("a project with that name already exists", 409);
      const sections = has(b, "sections") ? cleanSections(b.sections, kind.sections || []) : kind.sections || []; if (typeof sections === "string") return bad(sections);
      const feeds = cleanFeeds(b.feeds, {}, name); if (typeof feeds === "string") return bad(feeds);
      const trail = cleanTrail(has(b, "trail") ? b.trail : kind.trail || []); if (typeof trail === "string") return bad(trail);
      if (has(b, "target_date") && b.target_date != null && !isDate(b.target_date)) return bad("target_date must be YYYY-MM-DD");
      const step_owner = has(b, "step_owner") ? String(b.step_owner) : "adder"; if (step_owner !== "adder" && !members.includes(step_owner)) return bad("step_owner must be a member or adder");
      const row = { name, kind: kind.id, colour: line(b.colour, 20) || kind.colour || "", target_date: b.target_date || null, whose, owner: person, members, settings_edit: b.settings_edit === "both" ? "both" : "owner", step_owner, alice: !!b.alice, sections, feeds, speak: cleanSpeak(b.speak, kind.speak, members) };
      const { data: p, error } = await sb.from("zone_projects").insert(row).select(P_COLS).single(); if (error) return fail(error);
      for (let i = 0; i < trail.length; i++) { const { data: c, error: e1 } = await sb.from("zone_project_trail").insert({ project_id: p.id, title: trail[i].title, pos: i }).select("id").single(); if (e1) { await sb.from("zone_projects").delete().eq("id", p.id); return fail(e1); }
        if (trail[i].milestones.length) { const { error: e2 } = await sb.from("zone_project_trail").insert(trail[i].milestones.map((m, j) => ({ project_id: p.id, parent_id: c.id, title: m.title, date: m.date, state: m.state, pos: j, done_at: m.state === "done" ? new Date().toISOString() : null }))); if (e2) { await sb.from("zone_projects").delete().eq("id", p.id); return fail(e2); } } }
      return json(await view(p));
    }

    if (part === "update") {
      const p = await load(b.id); if (!p) return bad("not found", 404); if (!canSettings(p)) return bad("settings are view-only for you on this project", 403);
      const up: any = {}; let members: string[] = p.members;
      if (has(b, "name")) { const name = line(b.name, 80); if (!name) return bad("name?"); if (name.toLowerCase() !== p.name.toLowerCase()) { const { data: mine } = await sb.from("zone_projects").select("id,name").contains("members", [person]); if ((mine || []).some((r: any) => r.id !== p.id && r.name.toLowerCase() === name.toLowerCase())) return bad("a project with that name already exists", 409); } up.name = name; }
      if (has(b, "colour")) up.colour = line(b.colour, 20);
      if (has(b, "target_date")) { if (b.target_date != null && b.target_date !== "" && !isDate(b.target_date)) return bad("target_date must be YYYY-MM-DD"); up.target_date = b.target_date || null; }
      if (has(b, "status")) { if (!["active", "paused", "done"].includes(b.status)) return bad("status must be active, paused or done"); up.status = b.status; up.done_at = b.status === "done" ? (p.done_at || new Date().toISOString()) : null; }
      if (has(b, "whose") && b.whose !== p.whose) { if (p.owner !== person) return bad("only the owner can change whose it is", 403); if (b.whose !== "mine" && b.whose !== "ours") return bad("whose must be mine or ours");
        if (b.whose === "ours") { const { data: all } = await sb.from("zone_people").select("person").order("person"); members = [p.owner, ...(all || []).map((r: any) => r.person).filter((x: string) => x !== p.owner)]; } else members = [p.owner]; up.whose = b.whose; up.members = members; }
      if (has(b, "settings_edit")) { if (p.owner !== person) return bad("only the owner can change who edits settings", 403); if (b.settings_edit !== "owner" && b.settings_edit !== "both") return bad("settings_edit must be owner or both"); up.settings_edit = b.settings_edit; }
      if (has(b, "step_owner")) { const so = String(b.step_owner); if (so !== "adder" && !members.includes(so)) return bad("step_owner must be a member or adder"); up.step_owner = so; } else if (up.members && p.step_owner !== "adder" && !members.includes(p.step_owner)) up.step_owner = "adder";
      if (has(b, "alice")) up.alice = !!b.alice;
      if (has(b, "sections")) { const s = cleanSections(b.sections, p.sections || []); if (typeof s === "string") return bad(s); up.sections = s; }
      if (has(b, "feeds")) { const f = cleanFeeds(b.feeds, p.feeds, up.name || p.name); if (typeof f === "string") return bad(f); up.feeds = f; }
      if (has(b, "speak") || up.members) up.speak = cleanSpeak(b.speak, p.speak, members);
      if (!Object.keys(up).length) return bad("nothing to change");
      up.updated_at = new Date().toISOString();
      const { data, error } = await sb.from("zone_projects").update(up).eq("id", p.id).select(P_COLS).single(); if (error) return fail(error);
      return json(await view(data));
    }

    if (part === "delete") { const p = await load(b.id); if (!p) return bad("not found", 404); if (p.owner !== person) return bad("only the owner can delete a project", 403); if (String(b.confirm ?? "") !== p.name) return bad("confirm must be the project's exact name");
      const { error } = await sb.from("zone_projects").delete().eq("id", p.id); if (error) return fail(error); return json({ ok: true, deleted: p.id }); }

    if (part === "save_kind") { const p = await load(b.id); if (!p) return bad("not found", 404); if (!canSettings(p)) return bad("settings are view-only for you on this project", 403); const name = line(b.name, 40); if (!name) return bad("name?");
      const { data: ks } = await sb.from("zone_project_kinds").select("id,name").eq("active", true); if ((ks || []).some((r: any) => r.name.toLowerCase() === name.toLowerCase())) return bad("a kind with that name already exists", 409);
      const v = await view(p); const trail = v.trail.map((c: any) => ({ title: c.title, milestones: c.milestones.map((m: any) => ({ title: m.title })) }));
      const speak: any = { brief: Object.values(p.speak?.brief || {}).some(Boolean) }; for (const s of SPEAK) speak[s] = !!p.speak?.[s];
      const id = (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 24) || "kind") + "-" + crypto.randomUUID().slice(0, 6);
      const { data, error } = await sb.from("zone_project_kinds").insert({ id, name, colour: p.colour || "", sections: p.sections, trail, speak, builtin: false, person }).select("id,name,colour,sections,trail,speak,builtin,person").single(); if (error) return fail(error);
      return json({ ok: true, kind: data }); }

    if (part === "trail") {
      const op = String(b.op || "");
      if (op === "add") { const p = await load(b.project); if (!p) return bad("not found", 404); const title = line(b.title, 120); if (!title) return bad("title?");
        let parent: string | null = null; if (b.parent != null) { if (!isId(b.parent)) return bad("parent?"); const { data: c } = await sb.from("zone_project_trail").select("id,parent_id").eq("id", b.parent).eq("project_id", p.id).maybeSingle(); if (!c || c.parent_id) return bad("parent must be a chapter of this project"); parent = c.id; }
        let q = sb.from("zone_project_trail").select("pos").eq("project_id", p.id); q = parent ? q.eq("parent_id", parent) : q.is("parent_id", null); const { data: sib } = await q; const pos = (sib || []).reduce((m: number, r: any) => Math.max(m, r.pos + 1), 0);
        const state = parent ? (["done", "here", "upcoming"].includes(b.state) ? b.state : "upcoming") : null;
        if (state === "here") await sb.from("zone_project_trail").update({ state: "done", done_at: new Date().toISOString() }).eq("project_id", p.id).eq("state", "here");
        const { error } = await sb.from("zone_project_trail").insert({ project_id: p.id, parent_id: parent, title, state, date: parent && isDate(b.date) ? b.date : null, pos, done_at: state === "done" ? new Date().toISOString() : null }); if (error) return fail(error);
        return json(await view(p)); }
      if (op === "set" || op === "remove") { if (!isId(b.id)) return bad("id?"); const { data: r } = await sb.from("zone_project_trail").select("id,project_id,parent_id,state").eq("id", b.id).maybeSingle(); const p = r ? await load(r.project_id) : null; if (!r || !p) return bad("not found", 404);
        if (op === "remove") { const { error } = await sb.from("zone_project_trail").delete().eq("id", r.id); if (error) return fail(error); return json(await view(p)); }
        const up: any = {}; if (has(b, "title")) { const t = line(b.title, 120); if (!t) return bad("title?"); up.title = t; }
        if (has(b, "pos")) { const n = Number(b.pos); if (!Number.isInteger(n) || n < 0 || n > 999) return bad("pos?"); up.pos = n; }
        if (r.parent_id) { if (has(b, "date")) { if (b.date != null && b.date !== "" && !isDate(b.date)) return bad("date must be YYYY-MM-DD"); up.date = b.date || null; }
          if (has(b, "state")) { if (!["done", "here", "upcoming"].includes(b.state)) return bad("state must be done, here or upcoming"); up.state = b.state; up.done_at = b.state === "done" ? new Date().toISOString() : null;
            if (b.state === "here" && r.state !== "here") await sb.from("zone_project_trail").update({ state: "done", done_at: new Date().toISOString() }).eq("project_id", p.id).eq("state", "here"); } }
        else if (has(b, "state") || has(b, "date")) return bad("a chapter has no state or date");
        if (!Object.keys(up).length) return bad("nothing to change");
        const { error } = await sb.from("zone_project_trail").update(up).eq("id", r.id); if (error) return fail(error); return json(await view(p)); }
      return bad("op must be add, set or remove");
    }

    // fields shared by item_add and item_set
    const itemFields = async (p: any, section: string, cur: any | null): Promise<any | string> => {
      const up: any = {};
      if (has(b, "title")) up.title = line(b.title, 200);
      if (has(b, "body")) up.body = str(b.body, 8000);
      for (const [f, col] of [["start", "start_at"], ["end", "end_at"]]) if (has(b, f)) { if (b[f] == null || b[f] === "") up[col] = null; else { const t = Date.parse(String(b[f])); if (Number.isNaN(t)) return `${f} is not a time`; up[col] = new Date(t).toISOString(); } }
      if (has(b, "date")) { if (b.date != null && b.date !== "" && !isDate(b.date)) return "date must be YYYY-MM-DD"; up.date = b.date || null; }
      else if (up.start_at && !cur?.date) up.date = new Date(up.start_at).toLocaleDateString("en-CA", { timeZone: TZ });
      if (has(b, "status")) { const s = String(b.status); if (!/^[a-z_]{1,20}$/.test(s)) return "status?"; if (section === "updates") return "an update's status changes only through share"; if (s === "held") return "held is for updates only"; up.status = s; }
      if (has(b, "owner")) { if (b.owner != null && b.owner !== "" && !p.members.includes(String(b.owner))) return "owner must be a member"; up.owner = b.owner || null; }
      if (has(b, "link")) { if (b.link == null || b.link === "") up.link_id = null; else { if (!isId(b.link) || b.link === cur?.id) return "link?"; const { data: l } = await sb.from("zone_project_items").select("id,status,by").eq("id", b.link).eq("project_id", p.id).maybeSingle(); if (!l || (l.status === "held" && l.by !== person)) return "link must be an item in this project"; up.link_id = l.id; } }
      if (has(b, "data")) { if (b.data == null || typeof b.data !== "object" || Array.isArray(b.data)) return "data must be an object"; if (JSON.stringify(b.data).length > 4000) return "data is too large"; up.data = b.data; }
      if (has(b, "pos")) { const n = Number(b.pos); if (!Number.isInteger(n) || n < 0 || n > 9999) return "pos?"; up.pos = n; }
      return up;
    };

    if (part === "item_add") { const p = await load(b.project); if (!p) return bad("not found", 404); const section = String(b.section || "");
      if (NOT_ITEMS.has(section)) return bad(section === "steps" ? "steps are List tasks, not items" : "use ?part=trail"); const sec = (p.sections || []).find((s: Sec) => s.key === section); if (!sec) return bad("section?"); if (!sec.on) return bad("that section is switched off for this project");
      const up = await itemFields(p, section, null); if (typeof up === "string") return bad(up); if (!up.title && !up.body) return bad("title or body?");
      const row: any = { ...up, project_id: p.id, section, by: person, source: ["app", "ring", "mail", "visit", "alice"].includes(b.source) ? b.source : "app" };
      if (section === "updates") { const held = b.share === true ? false : b.share === false ? true : !!p.speak?.hold_updates; row.status = held ? "held" : "shared"; row.shared_at = held ? null : new Date().toISOString(); }
      const { data, error } = await sb.from("zone_project_items").insert(row).select(I_COLS).single(); if (error) return fail(error); tell(sb, KEY, p, person, data); /* v3 */ return json({ ok: true, item: data }); }

    if (part === "item_set" || part === "item_remove" || part === "share") { if (!isId(b.id)) return bad("id?");
      const { data: r } = await sb.from("zone_project_items").select(I_COLS).eq("id", b.id).maybeSingle(); const p = r ? await load(r.project_id) : null; if (!r || !p || (r.status === "held" && r.by !== person)) return bad("not found", 404);
      if (part === "item_remove") { const { error } = await sb.from("zone_project_items").delete().eq("id", r.id); if (error) return fail(error); return json({ ok: true, removed: r.id }); }
      if (part === "share") { if (r.section !== "updates") return bad("only updates are shared"); if (r.by !== person) return bad("only its writer can share an update", 403); if (r.status !== "held") return json({ ok: true, already: true, item: r });
        const now = new Date().toISOString(); const { data, error } = await sb.from("zone_project_items").update({ status: "shared", shared_at: now, updated_at: now }).eq("id", r.id).eq("status", "held").select(I_COLS).single(); if (error) return fail(error); tell(sb, KEY, p, person, data); /* v3 */ return json({ ok: true, already: false, item: data }); }
      if (r.section === "updates" && r.by !== person) return bad("only its writer can change an update", 403);
      const up = await itemFields(p, r.section, r); if (typeof up === "string") return bad(up); if (!Object.keys(up).length) return bad("nothing to change");
      if ((has(up, "title") ? up.title : r.title) === "" && (has(up, "body") ? up.body : r.body) === "") return bad("title or body?");
      up.updated_at = new Date().toISOString(); const { data, error } = await sb.from("zone_project_items").update(up).eq("id", r.id).select(I_COLS).single(); if (error) return fail(error); return json({ ok: true, item: data }); }

    return json({ error: "unknown part" }, 400);
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
