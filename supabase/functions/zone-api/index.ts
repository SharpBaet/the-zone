// zone-api v10 (Oct 30: notion-trash-page — moves a list row to Notion's trash, recoverable there for 30 days; list databases only; v9 Oct 22: Notion calls time out at 15s and retry; v8 Oct 16): the Zone app's own connection to Notion, standing in for Claude's Notion connector when the dashboard
// runs as a standalone app. It speaks the connector's language so the dashboard barely changes:
//   POST { tool: "notion-fetch", args: { id } }                                   -> { payload: { text: "<properties>{...}</properties>..." } }
//   POST { tool: "notion-update-page", args: { page_id, properties } }             -> { payload: { ok: true, id } }
//   POST { tool: "notion-create-pages", args: { parent: { data_source_id }, pages: [{ properties }] } } -> { payload: { pages: [{ id, url }] } }
//   POST { tool: "notion-trash-page", args: { page_id } }                          -> { payload: { ok: true, id } }   (v10; Zone List, V · List, Us · List rows only)
//   POST ?part=me                                                                   -> who's signed in + their dashboard setup (ids, features)
//   GET  ?part=check                                                                -> is the Notion key set and can it see The Zone (yes/no only)
// v8: two people. Who's allowed and what they can touch comes from the private table zone_people (email -> person, config).
// Claire's config is access "all" (unchanged from v7). Victoria's is "scoped": she can only read, edit, or create rows in her own
// three databases (V · Daily Log, V · List, V · Settings) plus the shared Us · List, and only her own Victoria's Zone page.
// The check happens on the server after Notion answers and before anything is returned, so nothing of Claire's can leak to her.
// v7: the temporary ?part=selftest is gone (it ran before the sign-in check). v6: page content now steps into column layouts and synced blocks.
// Properties come and go in the connector's flat format: plain strings, numbers, "__YES__"/"__NO__" for checkboxes,
// and "date:Due:start" style keys for dates. Writes are converted using each database's own schema.
// Access: every data request needs a Supabase Auth session for a person in zone_people, checked here on the server; the
// platform's JWT check is off so browsers can make the CORS preflight request. The Notion key never leaves this function.
import { createClient } from "npm:@supabase/supabase-js@2";
const NOTION = "https://api.notion.com/v1";
const VERSION = "2022-06-28";
const FALLBACK = (Deno.env.get("ZONE_ALLOWED_EMAILS") || "REDACTED_CLAIRE_EMAIL").split(/[,\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
// the connector addresses databases by their data source id; the Notion API wants the database id
const DATA_SOURCES: Record<string, string> = {
  "20ce7447d82241e79f8db05ec181ee7f": "5cb2de36bcc44b5c805e17857a584a26", // Zone List
  "898ef44532cf831fb17407678a767661": "0d6ef44532cf82be900981656f36aaa5", // Daily Log
  "d2f68aec62a6483eb28a8db9a5eb25cc": "0dedda3c14784c82a33fe1c886e10acc", // Zone Settings
};
// v10: the only databases whose rows the app may send to the trash
const TRASHABLE = new Set(["5cb2de36bcc44b5c805e17857a584a26", "96aded526f124090be036f2c40f48c75", "f4ea835d08b84a10a93ecdd0a7a186e2"]); // Zone List, V · List, Us · List
const TARGETS: Record<string, { kind: "page" | "database"; id: string }> = {
  "The Zone (page)": { kind: "page", id: "673ef44532cf82fba5b881b27d2e0456" },
  "Daily Log": { kind: "database", id: "0d6ef44532cf82be900981656f36aaa5" },
  "Zone List": { kind: "database", id: "5cb2de36bcc44b5c805e17857a584a26" },
  "Zone Settings": { kind: "database", id: "0dedda3c14784c82a33fe1c886e10acc" },
};
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const notionKey = () => (Deno.env.get("NOTION_TOKEN") || Deno.env.get("NOTION_KEY") || "").trim();
const plainId = (s: string) => String(s || "").replace(/^.*?([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}).*$/i, "$1").replace(/-/g, "").toLowerCase();

class ApiError extends Error { constructor(public status: number, public code: string, msg: string) { super(msg); } }
// v9 (Oct 22): every Notion call gives up after 15s and is retried (twice for reads, once for writes). A Notion call that never
// answered kept a write open until the platform killed it at 150s, so the app's button just sat there (Claire's Mark as read).
async function notion(path: string, init: RequestInit = {}, attempt = 1): Promise<any> {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 15000);
  let r: Response;
  try { r = await fetch(`${NOTION}${path}`, { ...init, signal: ctl.signal, headers: { Authorization: `Bearer ${notionKey()}`, "Notion-Version": VERSION, "Content-Type": "application/json", ...(init.headers || {}) } }); }
  catch (_e) { clearTimeout(timer); const max = (init.method && init.method !== "GET") ? 2 : 3; if (attempt < max) { console.error(`zone-api notion ${path} timed out (try ${attempt})`); return notion(path, init, attempt + 1); } throw new ApiError(504, "notion_timeout", "Notion didn't answer in time. Try again in a moment."); }
  clearTimeout(timer);
  if ((r.status === 429 || r.status >= 500) && attempt < 4) { await new Promise((res) => setTimeout(res, 600 * attempt)); return notion(path, init, attempt + 1); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, d?.code || "notion_error", String(d?.message || `Notion ${r.status}`));
  return d;
}

// ---- who's who: zone_people (private table, service role only)
type Person = { email: string; person: string; config: any };
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const peopleCache = new Map<string, { at: number; p: Person | null }>();
async function personFor(email: string): Promise<Person | null> {
  const hit = peopleCache.get(email); if (hit && Date.now() - hit.at < 60000) return hit.p;
  let p: Person | null = null;
  try { const { data } = await admin.from("zone_people").select("email, person, config").eq("email", email).maybeSingle(); if (data) p = data as Person; } catch { p = null; }
  if (!p && FALLBACK.includes(email)) p = { email, person: "claire", config: { name: "Claire", access: "all", dashboard: null } }; // table unreachable: Claire keeps working
  peopleCache.set(email, { at: Date.now(), p }); return p;
}
const scoped = (who: Person) => who.config?.access !== "all";
const allowedDbs = (who: Person) => new Set([...(who.config?.databases || []), ...(who.config?.shared_databases || [])].map(plainId));
function guardDb(who: Person, dbId: string) {
  if (!scoped(who)) return;
  if (!dbId || !allowedDbs(who).has(plainId(dbId))) throw new ApiError(403, "not_yours", "That isn't part of your Zone");
}
const dataSourceDb = (who: Person, ds: string) => DATA_SOURCES[plainId(ds)] || (who.config?.data_sources || {})[plainId(ds)] || "";

// ---- reading: flatten Notion properties into the connector's format
const plain = (rt: any[]) => (Array.isArray(rt) ? rt.map((t) => t?.plain_text ?? "").join("") : "");
function flatten(props: Record<string, any>) {
  const out: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(props || {})) {
    switch (p?.type) {
      case "title": case "rich_text": out[name] = plain(p[p.type]); break;
      case "number": out[name] = p.number; break;
      case "checkbox": out[name] = p.checkbox ? "__YES__" : "__NO__"; break;
      case "select": case "status": out[name] = p[p.type]?.name ?? null; break;
      case "multi_select": out[name] = JSON.stringify((p.multi_select || []).map((o: any) => o.name)); break;
      case "date": out[`date:${name}:start`] = p.date?.start ?? null; out[`date:${name}:end`] = p.date?.end ?? null; out[`date:${name}:is_datetime`] = p.date?.start ? (String(p.date.start).includes("T") ? 1 : 0) : null; break;
      case "created_time": case "last_edited_time": out[name] = p[p.type]; break;
      case "url": case "email": case "phone_number": out[name] = p[p.type]; break;
      case "people": out[name] = JSON.stringify((p.people || []).map((u: any) => u.id)); break;
      case "relation": out[name] = JSON.stringify((p.relation || []).map((r: any) => `https://www.notion.so/${String(r.id).replace(/-/g, "")}`)); break;
      case "formula": out[name] = p.formula?.[p.formula?.type] ?? null; break;
      case "unique_id": out[name] = p.unique_id?.number != null ? `${p.unique_id.prefix ? p.unique_id.prefix + "-" : ""}${p.unique_id.number}` : null; break;
      default: break;
    }
  }
  return out;
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const CONTAINERS = new Set(["column_list", "column", "synced_block"]);
async function blockText(id: string, depth: number, parts: string[]) {
  let cursor = "";
  for (let i = 0; i < 3; i++) {
    const d = await notion(`/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`);
    for (const b of d.results || []) {
      if (b.type === "callout") { const icon = b.callout?.icon?.emoji || ""; parts.push(`<callout icon="${esc(icon)}">\n${esc(plain(b.callout?.rich_text))}\n</callout>`); }
      else if (CONTAINERS.has(b.type) && b.has_children && depth < 3) await blockText(b.id, depth + 1, parts);
      else if (b[b.type]?.rich_text) parts.push(esc(plain(b[b.type].rich_text)));
    }
    if (!d.has_more) break; cursor = d.next_cursor;
  }
}
async function pageContent(id: string) { const parts: string[] = []; await blockText(id, 0, parts); return parts.join("\n"); }
async function fetchPage(who: Person, args: any) {
  const id = plainId(args?.id);
  if (!/^[0-9a-f]{32}$/.test(id)) throw new ApiError(400, "bad_id", "id must be a Notion page id");
  const page = await notion(`/pages/${id}`);
  if (scoped(who)) { // checked before anything is read further or returned
    const db = page.parent?.type === "database_id" ? plainId(page.parent.database_id) : "";
    const okPage = (who.config?.pages || []).map(plainId).includes(id);
    if (!(db && allowedDbs(who).has(db)) && !okPage) throw new ApiError(403, "not_yours", "That isn't part of your Zone");
  }
  const props = flatten(page.properties);
  const content = page.parent?.type === "database_id" ? "" : await pageContent(id);
  const text = `<page url="${page.url}">\n<properties>\n${JSON.stringify(props)}\n</properties>\n<content>\n${content}\n</content>\n</page>`;
  return { text, id, url: page.url, last_edited_time: page.last_edited_time };
}

// ---- writing: convert connector-format properties using the database's schema
const schemaCache = new Map<string, { at: number; props: Record<string, { type: string }> }>();
async function schemaOf(dbId: string) {
  const hit = schemaCache.get(dbId); if (hit && Date.now() - hit.at < 600000) return hit.props;
  const db = await notion(`/databases/${dbId}`);
  const props = Object.fromEntries(Object.entries(db.properties || {}).map(([k, v]: [string, any]) => [k, { type: v.type }]));
  schemaCache.set(dbId, { at: Date.now(), props }); return props;
}
const rich = (v: unknown) => { const s = v == null ? "" : String(v); const out: any[] = []; for (let i = 0; i < s.length; i += 1900) out.push({ type: "text", text: { content: s.slice(i, i + 1900) } }); return out.slice(0, 100); };
const READ_ONLY = new Set(["created_time", "last_edited_time", "created_by", "last_edited_by", "formula", "rollup", "unique_id"]);
function toNotion(schema: Record<string, { type: string }>, props: Record<string, unknown>) {
  const out: Record<string, unknown> = {}; const skipped: string[] = [];
  const dates: Record<string, { start?: unknown; end?: unknown }> = {};
  for (const [k, v] of Object.entries(props || {})) {
    const dm = k.match(/^date:(.+):(start|end|is_datetime)$/);
    if (dm) { if (dm[2] !== "is_datetime") (dates[dm[1]] ||= {})[dm[2] as "start" | "end"] = v; continue; }
    const t = schema[k]?.type;
    if (!t || READ_ONLY.has(t)) { skipped.push(k); continue; }
    if (t === "title") out[k] = { title: rich(v) };
    else if (t === "rich_text") out[k] = { rich_text: rich(v) };
    else if (t === "number") out[k] = { number: v === null || v === "" || v === undefined ? null : Number(v) };
    else if (t === "checkbox") out[k] = { checkbox: v === true || v === "__YES__" || v === "true" };
    else if (t === "select" || t === "status") out[k] = { [t]: v ? { name: String(v) } : null };
    else if (t === "multi_select") { let list: unknown = v; if (typeof v === "string") { try { list = JSON.parse(v); } catch { list = v.split(","); } } out[k] = { multi_select: (Array.isArray(list) ? list : []).map((x) => String(x).trim()).filter(Boolean).map((name) => ({ name })) }; }
    else if (t === "url" || t === "email" || t === "phone_number") out[k] = { [t]: v ? String(v) : null };
    else skipped.push(k);
  }
  for (const [name, d] of Object.entries(dates)) {
    if (schema[name]?.type !== "date") { skipped.push(`date:${name}`); continue; }
    out[name] = { date: d.start ? { start: String(d.start), end: d.end ? String(d.end) : null } : null };
  }
  return { properties: out, skipped };
}
async function updatePage(who: Person, args: any) {
  const id = plainId(args?.page_id);
  if (!/^[0-9a-f]{32}$/.test(id)) throw new ApiError(400, "bad_id", "page_id must be a Notion page id");
  const page = await notion(`/pages/${id}`);
  const dbId = page.parent?.database_id ? plainId(page.parent.database_id) : "";
  if (!dbId) throw new ApiError(400, "not_a_row", "only database rows can be updated through the app");
  guardDb(who, dbId);
  const { properties, skipped } = toNotion(await schemaOf(dbId), args?.properties || {});
  if (Object.keys(properties).length) await notion(`/pages/${id}`, { method: "PATCH", body: JSON.stringify({ properties }) });
  return { ok: true, id, updated: Object.keys(properties), skipped };
}
// v10: a list row goes to Notion's trash (still recoverable from Notion's Trash for 30 days)
async function trashPage(who: Person, args: any) {
  const id = plainId(args?.page_id);
  if (!/^[0-9a-f]{32}$/.test(id)) throw new ApiError(400, "bad_id", "page_id must be a Notion page id");
  const page = await notion(`/pages/${id}`);
  const dbId = page.parent?.database_id ? plainId(page.parent.database_id) : "";
  if (!dbId || !TRASHABLE.has(dbId)) throw new ApiError(403, "not_deletable", "Only list items can be deleted from the app");
  guardDb(who, dbId);
  await notion(`/pages/${id}`, { method: "PATCH", body: JSON.stringify({ archived: true }) });
  return { ok: true, id };
}
async function createPages(who: Person, args: any) {
  const p = args?.parent || {};
  const dbId = p.database_id ? plainId(p.database_id) : dataSourceDb(who, p.data_source_id || "");
  if (!dbId) throw new ApiError(400, "bad_parent", "unknown parent database");
  guardDb(who, dbId);
  const schema = await schemaOf(dbId);
  const pages: { id: string; url: string; skipped: string[] }[] = [];
  for (const pg of (Array.isArray(args?.pages) ? args.pages : []).slice(0, 10)) {
    const { properties, skipped } = toNotion(schema, pg?.properties || {});
    const made = await notion(`/pages`, { method: "POST", body: JSON.stringify({ parent: { database_id: dbId }, properties }) });
    pages.push({ id: made.id, url: made.url, skipped });
  }
  return { pages };
}

// ---- access: a Supabase Auth session for a person in zone_people
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
async function signedInPerson(req: Request): Promise<Person> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new ApiError(401, "not_signed_in", "Sign in to use the Zone app");
  const { data, error } = await sb.auth.getUser(token);
  const email = String(data?.user?.email || "").toLowerCase();
  if (error || !email) throw new ApiError(401, "not_signed_in", "Your session has expired. Sign in again.");
  const who = await personFor(email);
  if (!who) throw new ApiError(403, "not_allowed", "This account isn't allowed into this Zone");
  return who;
}

async function check() {
  const token = notionKey();
  if (!token) { const similar = Object.keys(Deno.env.toObject()).filter((k) => /notion/i.test(k)); return { ok: false, key: "missing", similar_names: similar }; }
  const access: Record<string, string> = {};
  for (const [name, t] of Object.entries(TARGETS)) {
    try { await notion(`/${t.kind === "page" ? "pages" : "databases"}/${t.id}`); access[name] = "can see it"; }
    catch (e) { access[name] = (e as ApiError).status === 404 ? "can't see it (not shared with the integration)" : `error: ${(e as Error).message}`.slice(0, 140); }
  }
  return { ok: Object.values(access).every((v) => v === "can see it"), access };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const part = new URL(req.url).searchParams.get("part");
    if (part === "me") { const who = await signedInPerson(req); return json({ person: who.person, name: who.config?.name || who.person, dashboard: who.config?.dashboard || null }); }
    if (req.method === "GET" || part === "check") return json(await check());
    const who = await signedInPerson(req);
    const { tool, args } = await req.json().catch(() => ({}));
    if (tool === "notion-fetch") return json({ payload: await fetchPage(who, args) });
    if (tool === "notion-update-page") return json({ payload: await updatePage(who, args) });
    if (tool === "notion-create-pages") return json({ payload: await createPages(who, args) });
    if (tool === "notion-trash-page") return json({ payload: await trashPage(who, args) });
    return json({ error: { code: "unknown_tool", message: `unknown tool ${tool}` } }, 400);
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(500, "server_error", String((e as Error).message || e));
    if (err.status >= 500) console.error(`zone-api error: ${err.message}`);
    return json({ error: { code: err.code, message: err.message } }, err.status);
  }
});
