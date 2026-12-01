// zone-books v3 (Nov 14, same evening: an Ask answer now comes back through a tool, so the model's notes to itself around a web search
// are never shown; nothing else changed).
// zone-books v2 (Nov 14, bookshelf step 3): the companion card and Ask about the book, added to v1's finish (v1 is unchanged below).
//   Who is calling: Bearer = the person's Supabase session. The new parts (not finish) also accept the engine's own x-zone-key with
//   body.person, for jobs and tests.
//   POST ?part=finish { title, author?, pass?: { verdict? }, dry? }   (v1, session only)
//     -> marks the book read for that person in zone_library (read_claire / read_victoria = yes) where the title and, when both
//        sides have one, the author match. A book that is not in the library (Kindle, Audible) is skipped, never added.
//     -> with pass, sends the other person one push through zone-notify ?part=send (switch key "books" on her Notify row; on unless off).
//     -> { ok, person, library: rows marked, titles: [...], pushed: devices | "switched off" | null }
//   POST ?part=pack { title, author?, book_id? } -> { ok, status }   starts the book's card pack if it has none (once per book)
//   POST ?part=card { title, author?, book_id?, peek? } -> { ok, status: "ready" | "building" | "empty" | "failed", card?, again? }
//     deals this person her next card (only cards safe from page one) and marks it dealt for her; starts the pack if there is none.
//     again: true when she has seen every card and the pack is going round again. peek: true marks nothing.
//   POST ?part=say { card_id } -> { ok, url }   a "Say it" card spoken, through zone-voice; the address is kept on the card
//   POST ?part=ask { title, author?, where: "early" | "middle" | "late", q, history?: [{ q, a }] } -> { ok, answer }
//     where is used for this one answer and stored nowhere. The question and the answer are not stored either.
//   A pack is one zone_book_packs row and its zone_book_cards, shared by both readers of a Together book; each reader has her own
//   dealt mark on a card. The pack is written once by the prompt books.companion (zone-ai, web search); answers come from books.ask.
//   Costs show in zone_ai_calls under those two keys. This function never touches Notion; the app writes the Zone Books row.
import { createClient } from "npm:@supabase/supabase-js@2";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const BASE = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(BASE, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const NAME: Record<string, string> = { claire: "Claire", victoria: "Victoria" };
const norm = (s: unknown) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().replace(/^(the|a|an) /, "");
const keys = (t: unknown) => [...new Set([norm(t), norm(String(t || "").split(/[:(]/)[0])].filter(Boolean))];
const words = (a: unknown) => norm(a).split(" ").filter((w) => w.length >= 3);
// same title, and the authors share a name when both are known
export function matches(book: { title: string; author?: string }, row: { title: string; author?: string | null }) {
  const bk = keys(book.title), rk = keys(row.title); if (!bk.some((k) => rk.includes(k))) return false;
  const ba = words(book.author), ra = words(row.author); if (!ba.length || !ra.length) return true;
  return ba.some((w) => ra.includes(w));
}
async function personFromBearer(req: Request) { const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (!token) return null; const { data } = await sb.auth.getUser(token); const email = String(data?.user?.email || "").toLowerCase(); if (!email) return null; const { data: p } = await sb.from("zone_people").select("person").eq("email", email).maybeSingle(); return p?.person || (email === "REDACTED_CLAIRE_EMAIL" ? "claire" : null); }

// ---------- v2: companion cards and Ask ----------
const KINDS = ["who", "say", "behind", "author"], TIERS = ["early", "middle", "late"];
const one = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
async function jobKey() { const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle(); return String(k?.value || ""); }
async function ai(body: Record<string, unknown>) {
  const r = await fetch(`${BASE}/functions/v1/zone-ai`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": await jobKey() }, body: JSON.stringify(body) });
  const j: any = await r.json().catch(() => ({})); if (!r.ok || !j.ok) throw new Error(String(j.error || `zone-ai ${r.status}`)); return j;
}
const PACK_TOOL = { name: "save_pack", description: "Save the pack of companion cards for this book.", input_schema: { type: "object", required: ["known", "cards"], properties: {
  known: { type: "boolean", description: "false when you do not know this book well enough to write at least six cards you are sure of" },
  note: { type: "string", description: "one sentence: why known is false, or anything the app's builder should know" },
  cards: { type: "array", items: { type: "object", required: ["kind", "tier", "text"], properties: {
    kind: { type: "string", enum: KINDS }, tier: { type: "string", enum: TIERS }, text: { type: "string" },
    say: { type: "string", description: "say cards only: the name exactly as printed" }, respell: { type: "string", description: "say cards only: the respelling" } } } } } } };
// v3: the answer comes back through a tool, so anything the model wrote on the way to it (before or between searches) is never shown
const ASK_TOOL = { name: "give_answer", description: "Give the reader the finished answer. Call this once, after any search.", input_schema: { type: "object", required: ["answer"], properties: { answer: { type: "string", description: "The whole reply she will see: one to three plain sentences and nothing else." } } } };
// what the model sent, checked: known kinds and tiers, short, nothing that reads as a line from the book, no repeats
export function cleanPack(j: any) {
  const out: any[] = []; const seen = new Set<string>();
  for (const c of Array.isArray(j?.cards) ? j.cards : []) {
    const kind = String(c?.kind || "").toLowerCase(), tier = String(c?.tier || "").toLowerCase(); let text = one(c?.text, 400);
    if (!KINDS.includes(kind) || !TIERS.includes(tier)) continue;
    const say = one(c?.say, 60), respell = one(c?.respell, 80);
    if (kind === "say") { if (!say || !respell) continue; text = `${say} · ${respell}`; }
    if (text.length < 12 || text.length > 260) continue;
    if (/[“"][^”"]{40,}[”"]/.test(text)) continue;
    const k = norm(kind === "say" ? say : text).slice(0, 60); if (!k || seen.has(k)) continue; seen.add(k);
    out.push({ kind, tier, text, say: kind === "say" ? say : null, respell: kind === "say" ? respell : null });
  }
  return out.slice(0, 32);
}
// her next card: one she has not seen, of a different kind from the last one when there is one; when she has seen them all, the one she saw longest ago
export function pickCard<T extends { kind: string; n: number; d: string | null }>(cards: T[]): { card: T; again: boolean } | null {
  if (!cards.length) return null;
  const seen = cards.filter((c) => c.d).sort((a, b) => String(b.d).localeCompare(String(a.d))); const last = seen[0];
  const fresh = cards.filter((c) => !c.d).sort((a, b) => a.n - b.n);
  if (fresh.length) return { card: fresh.find((c) => !last || c.kind !== last.kind) || fresh[0], again: false };
  return { card: seen[seen.length - 1], again: true };
}
async function findPack(title: string, author: string) { const { data } = await sb.from("zone_book_packs").select("*").in("tkey", keys(title)); return (data || []).find((p: any) => matches({ title, author }, p)) || null; }
async function buildPack(p: any, person: string) {
  const done = (row: Record<string, unknown>) => sb.from("zone_book_packs").update({ ...row, built_at: new Date().toISOString() }).eq("id", p.id);
  try {
    const j = await ai({ key: "books.companion", person, messages: `Book: "${p.title}"${p.author ? ` by ${p.author}` : ""}.\nMake the pack.`, search: 4, tool: PACK_TOOL, thinking: false, max_tokens: 6000, budget_ms: 120000 });
    if (!j.json) throw new Error("the model did not send a pack");
    const cards = j.json.known === false ? [] : cleanPack(j.json); const note = one(j.json.note, 300) || null;
    if (cards.filter((c: any) => c.tier === "early").length < 4) { await done({ status: "empty", note: note || "too few cards safe from page one", cards: 0, error: null }); return; }
    await sb.from("zone_book_cards").delete().eq("pack_id", p.id);
    const { error } = await sb.from("zone_book_cards").insert(cards.map((c: any, i: number) => ({ pack_id: p.id, book_id: p.book_id, n: i, ...c }))); if (error) throw new Error(error.message);
    await done({ status: "ready", note, cards: cards.length, error: null });
  } catch (e) { await done({ status: "failed", error: String((e as Error).message || e).slice(0, 300) }); }
}
// the book's pack, started when there is none. One build at a time per book; a build that never reported back is taken over after 4 minutes;
// a failed one is tried again after 10, three tries in all; at most 8 packs are started in a day.
async function ensurePack(person: string, b: { title: string; author: string; book_id: string }) {
  let p: any = await findPack(b.title, b.author); const now = Date.now(); const age = p ? now - Date.parse(p.started_at) : 0;
  if (p && (p.status === "ready" || p.status === "empty")) return p;
  if (p && p.status === "building" && age < 4 * 60000) return p;
  if (p && (p.tries >= 3 || (p.status === "failed" && age < 10 * 60000))) return { ...p, status: "failed" };
  const { count } = await sb.from("zone_book_packs").select("id", { count: "exact", head: true }).gte("started_at", new Date(now - 86400000).toISOString());
  if ((count || 0) >= 8) return { ...(p || {}), status: "failed", error: "daily limit" };
  if (p) { const { data: got } = await sb.from("zone_book_packs").update({ status: "building", started_at: new Date().toISOString(), started_by: person, error: null, tries: (p.tries || 1) + 1 }).eq("id", p.id).eq("started_at", p.started_at).select("*").maybeSingle(); if (!got) return { ...p, status: "building" }; p = got; }
  else { const { data: got, error } = await sb.from("zone_book_packs").insert({ book_id: b.book_id || null, title: b.title, author: b.author || null, tkey: norm(b.title), akey: norm(b.author), status: "building", started_by: person }).select("*").maybeSingle(); if (error || !got) return (await findPack(b.title, b.author)) || { status: "building" }; p = got; }
  const job = buildPack(p, person);
  // @ts-ignore EdgeRuntime is provided by Supabase
  try { EdgeRuntime.waitUntil(job); } catch { await job; }
  return p;
}
async function v2(part: string, person: string, body: any) {
  const title = one(body.title, 200), author = one(body.author, 120), book_id = one(body.book_id, 40).replace(/[^0-9a-f]/gi, "");
  if (part === "pack" || part === "card") {
    if (!title) return json({ error: "no title" }, 400);
    const p: any = await ensurePack(person, { title, author, book_id });
    if (part === "pack" || p.status !== "ready") return json({ ok: true, status: p.status });
    const col = `dealt_${person}`;
    const { data: rows, error } = await sb.from("zone_book_cards").select(`id,kind,tier,text,say,n,${col}`).eq("pack_id", p.id).eq("tier", "early"); if (error) return json({ ok: false, error: error.message }, 500);
    const pick = pickCard((rows || []).map((r: any) => ({ ...r, d: r[col] as string | null }))); if (!pick) return json({ ok: true, status: "empty" });
    if (body.peek !== true) await sb.from("zone_book_cards").update({ [col]: new Date().toISOString() }).eq("id", pick.card.id);
    const c: any = pick.card; return json({ ok: true, status: "ready", again: pick.again, card: { id: c.id, kind: c.kind, tier: c.tier, text: c.text, listen: c.kind === "say" && !!c.say } });
  }
  if (part === "say") {
    const id = Number(body.card_id); if (!Number.isFinite(id)) return json({ error: "no card" }, 400);
    const { data: c } = await sb.from("zone_book_cards").select("id,kind,say,respell,audio_url").eq("id", id).maybeSingle(); if (!c || c.kind !== "say" || !c.say) return json({ error: "no such card" }, 404);
    if (c.audio_url) return json({ ok: true, url: c.audio_url });
    const r = await fetch(`${BASE}/functions/v1/zone-voice`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": await jobKey() },
      body: JSON.stringify({ voices: ["Kore"], text: `${c.say}.`, style: `Say this one name from a novel, once, clearly and naturally, at an unhurried pace, in a warm plain voice.${c.respell ? ` It is pronounced ${c.respell}.` : ""}`, tag: `bk${c.id}` }) });
    const j: any = await r.json().catch(() => ({})); const url = j?.samples?.[0]?.url; if (!r.ok || !url) return json({ ok: false, error: String(j?.errors?.[0]?.error || j?.error || `zone-voice ${r.status}`).slice(0, 200) }, 502);
    await sb.from("zone_book_cards").update({ audio_url: url }).eq("id", c.id); return json({ ok: true, url });
  }
  if (part === "ask") {
    const where = String(body.where || "").toLowerCase(); const q = one(body.q, 300);
    if (!title) return json({ error: "no title" }, 400); if (!TIERS.includes(where)) return json({ error: "where must be early, middle or late" }, 400); if (!q) return json({ error: "no question" }, 400);
    const { count } = await sb.from("zone_ai_calls").select("id", { count: "exact", head: true }).eq("key", "books.ask").eq("person", person).gte("at", new Date(Date.now() - 86400000).toISOString());
    if ((count || 0) >= 80) return json({ ok: false, error: "That is a lot of questions for one day. Ask again tomorrow." }, 429);
    const hist = (Array.isArray(body.history) ? body.history : []).slice(-4).map((h: any) => `She asked: ${one(h?.q, 300)}\nYou answered: ${one(h?.a, 600)}`).join("\n\n");
    const msg = `Book: "${title}"${author ? ` by ${author}` : ""}\nPosition: ${where}\n${hist ? `\nAlready asked in this sitting:\n${hist}\n` : ""}\nHer question: ${q}`;
    try { const j = await ai({ key: "books.ask", person, messages: msg, search: 2, tool: ASK_TOOL, thinking: false, max_tokens: 600, budget_ms: 60000 });
      const answer = String(j.json?.answer || j.text || "").replace(/<\/?cite[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 900); if (!answer) return json({ ok: false, error: "no answer" }, 502);
      return json({ ok: true, answer }); } catch (e) { return json({ ok: false, error: String((e as Error).message || e).slice(0, 200) }, 502); }
  }
  return json({ error: "unknown part" }, 400);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const part = new URL(req.url).searchParams.get("part") || ""; const body: any = await req.json().catch(() => ({}));
    let person = await personFromBearer(req);
    if (!person && part !== "finish") { const zk = req.headers.get("x-zone-key") || ""; if (zk && zk === await jobKey()) person = String(body.person || "").toLowerCase(); }
    if (!person || !NAME[person]) return json({ error: "not signed in" }, 401);
    if (part !== "finish") return await v2(part, person, body);
    const title = String(body.title || "").trim().slice(0, 200); const author = String(body.author || "").trim().slice(0, 120); if (!title) return json({ error: "no title" }, 400);
    const dry = body.dry === true;
    const { data: lib, error } = await sb.from("zone_library").select("id,title,author").limit(5000); if (error) return json({ ok: false, error: error.message }, 500);
    const hits = (lib || []).filter((r: any) => matches({ title, author }, r));
    if (hits.length && !dry) { const { error: e2 } = await sb.from("zone_library").update({ [`read_${person}`]: "yes", updated_at: new Date().toISOString() }).in("id", hits.map((r: any) => r.id)); if (e2) return json({ ok: false, error: e2.message }, 500); }
    let pushed: unknown = null;
    if (body.pass && !dry) {
      const other = person === "claire" ? "victoria" : "claire"; const verdict = String(body.pass.verdict || "").replace(/\s+/g, " ").trim().slice(0, 200);
      try { const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
        const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/zone-notify?part=send`, { method: "POST", headers: { "Content-Type": "application/json", "x-zone-key": k?.value || "" },
          body: JSON.stringify({ person: other, key: "books", title: `${NAME[person]} passed you a book`, body: verdict ? `${title.slice(0, 120)} · “${verdict}”` : title.slice(0, 120), tag: "books" }) });
        const j: any = await r.json().catch(() => ({})); pushed = j.skipped ? j.skipped : r.ok ? (j.sent ?? 0) : `failed: ${j.error || r.status}`; } catch (e) { pushed = `failed: ${String((e as Error).message || e)}`; }
    }
    return json({ ok: true, person, dry, library: hits.length, titles: hits.map((r: any) => r.title), pushed });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
