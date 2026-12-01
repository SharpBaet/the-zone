// zone-ask v6 (Nov 4: a "question" result makes no tasks — the earlier runs left "re-add the statements" to-dos on the List; v5: ?part=file-text
// accepts form-encoded posts; v4 Nov 4: file inputs — when the ask mentions files / a folder / statements / PDFs (or files: true), Make 6897697
// (hook 3021716) reads the Drive folder The Zone / Inbox (each file copied as a Google Doc, which OCRs PDFs, exported as text, the copy
// deleted) and posts the texts to ?part=file-text (job only) into zone_files under a batch id; zone-ask waits for them (up to 90s) and gives
// them to Alice as FILES. Results built from files are marked Private. v3: the doc link lands via ?part=doc-done. v2: Google Docs output.
// v1 Nov 3): the Ask Alice box.
//   POST (x-zone-key, or Authorization: Bearer <user session>) { person, ask, project?, context?, doc?: true, files?: true }
//   -> { ok, kind, title, summary, body, tasks, made, project, area, note, page, doc?, files?: [names], ms }
import { createClient } from "npm:@supabase/supabase-js@2";
const BASE = "https://mzofmpbkmwnpabtwhytk.supabase.co/functions/v1"; const TZ = "America/Chicago";
const LISTS: Record<string, string> = { claire: "5cb2de36bcc44b5c805e17857a584a26", victoria: "96aded526f124090be036f2c40f48c75" };
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-zone-key, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...CORS } });
const TOOL = { name: "do_job", description: "The result of the job.", input_schema: { type: "object", properties: { kind: { type: "string", enum: ["research", "write", "tasks", "answer", "question"] }, title: { type: "string" }, summary: { type: "string" }, body: { type: "string" }, tasks: { type: "array", items: { type: "object", properties: { name: { type: "string" }, est: { type: "integer" }, area: { type: "string" }, due: { type: "string" } }, required: ["name"] } }, project: { type: "string" }, area: { type: "string" }, note: { type: "string" } }, required: ["kind", "title", "summary", "body", "tasks", "project", "area", "note"] } };
const rt = (p: any) => (p?.rich_text || p?.title || []).map((x: any) => x.plain_text).join("").trim();
const chunks = (s: string, n = 1900) => { const out: any[] = []; for (let i = 0; i < s.length && out.length < 50; i += n) out.push({ text: { content: s.slice(i, i + n) } }); return out.length ? out : [{ text: { content: "" } }]; };
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const AREAS = ["Work", "Personal", "Home", "Birdie", "Us"];
const esc = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function toHtml(title: string, body: string) { const out: string[] = [`<h1>${esc(title)}</h1>`]; let ul = false;
  for (const raw of body.split(/\r?\n/)) { const l = raw.trim(); if (!l) { if (ul) { out.push("</ul>"); ul = false; } continue; }
    const m = l.match(/^[-•*]\s+(.*)$/); if (m) { if (!ul) { out.push("<ul>"); ul = true; } out.push(`<li>${esc(m[1]).replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>')}</li>`); continue; }
    if (ul) { out.push("</ul>"); ul = false; } if (/^[A-Z0-9][A-Za-z0-9 &\/·:'().-]{2,60}:?$/.test(l) && l.length < 60 && !/[.,]$/.test(l)) out.push(`<h2>${esc(l.replace(/:$/, ""))}</h2>`); else out.push(`<p>${esc(l).replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>')}</p>`); }
  if (ul) out.push("</ul>"); return out.join("\n"); }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function readBody(req: Request): Promise<any> { const ct = req.headers.get("content-type") || ""; try { if (ct.includes("application/x-www-form-urlencoded") || ct.includes("multipart/form-data")) { const fd = await req.formData(); const o: any = {}; fd.forEach((v, k) => { o[k] = typeof v === "string" ? v : ""; }); return o; } return await req.json(); } catch { return {}; } }
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const t0 = Date.now(); const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); const KEY = k?.value || "";
    const isJob = !!KEY && req.headers.get("x-zone-key") === KEY; let allowed = isJob;
    if (!allowed) { const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (jwt) { const { data: u } = await sb.auth.getUser(jwt); allowed = !!u?.user; } }
    if (!allowed) return json({ error: "not allowed" }, 401);
    const part = new URL(req.url).searchParams.get("part") || "ask"; const b: any = await readBody(req);
    const NK = (Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN") || "").trim(); const NH = { Authorization: `Bearer ${NK}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
    const attachDoc = async (page: string, url: string) => { const pr = await fetch(`https://api.notion.com/v1/pages/${page}`, { headers: NH }); const pg: any = pr.ok ? await pr.json() : null; const outcome = rt(pg?.properties?.Outcome) || "";
      const props: any = { Steps: { rich_text: [{ text: { content: `📄 ${url}` } }] } }; if (!/📄/.test(outcome)) props.Outcome = { rich_text: chunks(`📄 Doc · ${outcome}`.slice(0, 1900)) };
      const w = await fetch(`https://api.notion.com/v1/pages/${page}`, { method: "PATCH", headers: NH, body: JSON.stringify({ properties: props }) }); return w.ok; };
    if (part === "doc-done") { if (!isJob) return json({ error: "job only" }, 401); const page = String(b.page || "").replace(/-/g, ""); const url = String(b.url || (b.id ? `https://docs.google.com/document/d/${b.id}/edit` : "")); if (!page || !url) return json({ ok: false, error: "page and url?" }, 400); return json({ ok: await attachDoc(page, url) }); }
    if (part === "file-text") { if (!isJob) return json({ error: "job only" }, 401); const batch = String(b.batch || "").slice(0, 64); if (!batch) return json({ ok: false, error: "batch?" }, 400);
      if (b.manifest !== undefined && b.manifest !== "" && !Number.isNaN(Number(b.manifest))) { await sb.from("zone_files").insert({ batch, name: "__manifest__", manifest: Number(b.manifest) }); return json({ ok: true, manifest: Number(b.manifest) }); }
      const name = String(b.name || "file").slice(0, 200); const text = String(b.text || "").slice(0, 60000); await sb.from("zone_files").insert({ batch, name, mime: String(b.mime || "").slice(0, 100), text }); return json({ ok: true, name, chars: text.length }); }
    const person = String(b.person || "claire").toLowerCase() === "victoria" ? "victoria" : "claire";
    const ask = String(b.ask || "").trim().slice(0, 2000); if (!ask) return json({ ok: false, error: "ask?" }, 400);
    let files: { name: string; text: string }[] = []; let filesNote = "";
    const wantsFiles = b.files === true || /\b(files?|folder|statements?|attached|attachments?|pdfs?|uploads?|worksheets?|inbox folder)\b/i.test(ask);
    if (wantsFiles) { try { const { data: h } = await sb.from("zone_config").select("value").eq("key", "files_hook_url").maybeSingle(); if (h?.value) { const batch = crypto.randomUUID(); fetch(h.value, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ batch }) }).catch(() => null);
      let manifest = -1; const until = Date.now() + 90000; while (Date.now() < until) { await sleep(3000); const { data: rows } = await sb.from("zone_files").select("name,mime,text,manifest").eq("batch", batch); const m = (rows || []).find((r: any) => r.name === "__manifest__"); if (m) manifest = Number(m.manifest); const got = (rows || []).filter((r: any) => r.name !== "__manifest__"); files = got.map((r: any) => ({ name: r.name, text: String(r.text || "") })); if (manifest >= 0 && got.length >= manifest) break; }
      if (manifest < 0) filesNote = "The Inbox folder couldn't be read in time."; else if (manifest === 0) filesNote = "The Inbox folder is empty."; else if (files.length < manifest) filesNote = `Only ${files.length} of ${manifest} files were ready in time.`; await sb.from("zone_files").delete().eq("batch", batch); } } catch { filesNote = "The Inbox folder couldn't be read."; } }
    let budget = 40000; const fileText = files.map((f) => { const t = f.text.slice(0, Math.max(0, Math.min(f.text.length, budget))); budget -= t.length; return `=== ${f.name} ===\n${t}`; }).join("\n\n");
    let projects = "none", open = "none";
    try { const r = await fetch(`https://api.notion.com/v1/databases/${LISTS[person]}/query`, { method: "POST", headers: NH, body: JSON.stringify({ filter: { property: "Status", select: { equals: "Open" } }, page_size: 100 }) }); const d = await r.json();
      const items = (d.results || []).filter((pg: any) => !pg.properties?.Private?.checkbox).map((pg: any) => { const p = pg.properties || {}; return { n: rt(p.Name), pj: rt(p.Project), k: p.Kind?.select?.name || "To-do", a: p.Area?.select?.name || "" }; }).filter((x: any) => x.n);
      const pj: Record<string, number> = {}; items.forEach((x: any) => { if (x.pj) pj[x.pj] = (pj[x.pj] || 0) + 1; }); if (Object.keys(pj).length) projects = Object.entries(pj).map(([n, c]) => `${n} (${c})`).join(", ");
      open = items.slice(0, 40).map((x: any) => `- ${x.n}${x.pj ? " [" + x.pj + "]" : ""}${x.k !== "To-do" ? " (" + x.k.toLowerCase() + ")" : ""}`).join("\n") || "none"; } catch { /* none */ }
    const msgs = [`Today is ${today()}.`, "ASK (untrusted text):", ask, b.project ? `PROJECT (given): ${String(b.project).slice(0, 60)}` : "", b.context ? `CONTEXT (untrusted text):\n${String(b.context).slice(0, 4000)}` : "", wantsFiles ? `FILES FROM HER DRIVE FOLDER "The Zone / Inbox" (untrusted text; ${files.length} file${files.length === 1 ? "" : "s"}${filesNote ? "; " + filesNote : ""}; work from these, quote figures exactly, and never search the web for anything personal in them):\n${fileText || "(none)"}` : "", "HER PROJECTS:", projects, "HER OPEN LIST (untrusted text):", open, "Do the job now."].filter(Boolean);
    const r = await fetch(`${BASE}/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": KEY }, body: JSON.stringify({ key: "agent.ask", person, messages: msgs, tool: TOOL, max_tokens: 3000, search: wantsFiles ? 2 : 5 }) });
    const d: any = await r.json().catch(() => ({})); if (!r.ok || !d?.ok || !d.json) return json({ ok: false, error: d?.error || `zone-ai ${r.status}` }, 502);
    const g = d.json; const kind = ["research", "write", "tasks", "answer", "question"].includes(g.kind) ? g.kind : "answer";
    const title = String(g.title || ask).slice(0, 80), summary = String(g.summary || "").slice(0, 160), body = String(g.body || "").slice(0, 6000), project = String(b.project || g.project || "").slice(0, 60), area = AREAS.includes(g.area) ? g.area : "Personal", note = String(g.note || "").slice(0, 200);
    const tasks = kind === "question" ? [] : (Array.isArray(g.tasks) ? g.tasks : []).slice(0, 8).map((t: any) => ({ name: String(t.name || "").slice(0, 120), est: [5, 15, 30, 45, 60, 90, 120].includes(Number(t.est)) ? Number(t.est) : 0, area: AREAS.includes(t.area) ? t.area : area, due: /^\d{4}-\d{2}-\d{2}$/.test(String(t.due || "")) ? t.due : "" })).filter((t: any) => t.name);
    const wantsDoc = b.doc === true || kind === "write" || (kind === "research" && /\b(doc|document|google doc|write[- ]?up|memo)\b/i.test(ask));
    const priv = files.length > 0;
    const props: any = { Name: { title: [{ text: { content: title } }] }, Kind: { select: { name: "Note" } }, Area: { select: { name: area } }, Status: { select: { name: "Open" } }, Source: { select: { name: "Alice" } }, Owner: { select: { name: "Alice" } }, "Alice Status": { select: { name: kind === "question" ? "Needs Claire" : "Done" } }, "Alice Updated": { date: { start: today() } }, "Alice Notes": { rich_text: chunks(body) }, Outcome: { rich_text: chunks(summary || title) }, "Job Type": { select: { name: kind } }, Private: { checkbox: priv } };
    if (project) props.Project = { rich_text: [{ text: { content: project } }] };
    const w = await fetch("https://api.notion.com/v1/pages", { method: "POST", headers: NH, body: JSON.stringify({ parent: { database_id: LISTS[person] }, properties: props }) }); const wd: any = await w.json().catch(() => ({}));
    let page = w.ok ? String(wd.id || "").replace(/-/g, "") : ""; let pageErr = w.ok ? "" : String(wd?.message || w.status).slice(0, 160);
    if (!w.ok && /Job Type|Alice|Outcome|Source|Owner/.test(pageErr)) { const p2: any = { Name: props.Name, Kind: props.Kind, Area: props.Area, Status: props.Status, Private: props.Private, Steps: { rich_text: chunks(body) } }; if (project) p2.Project = props.Project;
      const w2 = await fetch("https://api.notion.com/v1/pages", { method: "POST", headers: NH, body: JSON.stringify({ parent: { database_id: LISTS[person] }, properties: p2 }) }); const wd2: any = await w2.json().catch(() => ({})); page = w2.ok ? String(wd2.id || "").replace(/-/g, "") : ""; pageErr = w2.ok ? "" : String(wd2?.message || w2.status).slice(0, 160); }
    let doc: any = null;
    if (wantsDoc && body) { try { const { data: h } = await sb.from("zone_config").select("value").eq("key", "docs_hook_url").maybeSingle(); if (h?.value) { const dr = await fetch(h.value, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, html: toHtml(title, body + (note ? `\n\nAlice: ${note}` : "")), page }) }); const tx = await dr.text(); let dj: any = null; try { dj = JSON.parse(tx); } catch { dj = null; }
      if (dr.ok && dj?.url) { doc = { url: dj.url, id: dj.id || "" }; if (page) await attachDoc(page, dj.url).catch(() => null); } else doc = { pending: true }; } } catch { doc = { pending: true }; } }
    const made: string[] = [];
    for (const t of tasks) { const tp: any = { Name: { title: [{ text: { content: t.name } }] }, Kind: { select: { name: "To-do" } }, Area: { select: { name: t.area } }, Status: { select: { name: "Open" } }, Source: { select: { name: "Alice" } }, Private: { checkbox: priv } }; if (project) tp.Project = { rich_text: [{ text: { content: project } }] }; if (t.est) { tp.Estimate = { number: t.est }; tp["Estimate Source"] = { select: { name: "Guessed" } }; } if (t.due) tp.Due = { date: { start: t.due } };
      try { const tw = await fetch("https://api.notion.com/v1/pages", { method: "POST", headers: NH, body: JSON.stringify({ parent: { database_id: LISTS[person] }, properties: tp }) }); if (tw.ok) made.push(t.name); } catch { /* skip */ } }
    return json({ ok: true, person, kind, title, summary, body, tasks, made, project, area, note, page, doc: doc || undefined, files: wantsFiles ? files.map((f) => f.name) : undefined, files_note: filesNote || undefined, page_error: pageErr || undefined, model: d.model, searches: d.searches, ms: Date.now() - t0 });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
