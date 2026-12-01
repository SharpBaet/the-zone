// zone-check: the 5:25am morning check. Verifies everything Claude looks at when Claire says "check".
// POST { today: Notion page (today's Daily Log row), yesterday: Notion page, ideas: Notion page (Date Ideas row) }
// -> { ok, count, line (for the dashboard), title + text (for the calendar alert when something failed), checks[] }
// Oct 16 (v6): check 10, Alice. Reads her items from the Zone Index; idle 2+ days is flagged on the morning check but is
// "quiet": it never counts toward ok/count or the calendar alert, because a quiet assistant isn't a broken system.
// Oct 23 (v8): the engine's run notes say "list ok" / "facts ok" instead of HTTP codes; both forms count as passing
// (the engine morning on Oct 23 was flagged "the list step didn't run" by mistake).
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const TZ = "America/Chicago";
const FEED = "REDACTED_FEED_FOLDER";
const ZONE_INDEX = "3f4ef44532cf81e881d7f26e66698eb6";
const text = (p: any) => (p?.title || p?.rich_text || []).map((t: any) => str(t?.plain_text ?? t?.text?.content)).join("");
const prop = (page: any, k: string) => text(page?.properties?.[k]);
const clockCT = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).replace(" ", "").toLowerCase();
type Check = { name: string; ok: boolean; detail: string; quiet?: boolean };

export function aliceCheck(idx: any, today: string) {
  const list: any[] = Array.isArray(idx?.list) ? idx.list : [];
  const mine = list.filter((x) => x?.own === "Alice" && x?.s === "Open");
  if (!mine.length) return { ok: true, detail: "nothing on her desk" };
  const days = (d: string) => Math.round((Date.parse(today + "T12:00:00Z") - Date.parse(String(d).slice(0, 10) + "T12:00:00Z")) / 86400000);
  const md = (d: string) => { const t = new Date(String(d).slice(0, 10) + "T12:00:00Z"); return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][t.getUTCDay()]} ${t.getUTCMonth() + 1}/${t.getUTCDate()}`; };
  const notes = (x: any) => (Array.isArray(x.an) ? x.an : String(x.an || "").split(/\n+/)).map((l: string) => String(l).trim()).filter(Boolean);
  const asks = (x: any) => { const n = notes(x); const last = n[n.length - 1] || ""; return /\?\s*\)?\.?\s*$/.test(last) || /\b(asked claire|waiting on claire|need(s)? (your|claire's) (answer|ok|okay|decision|pick))\b/i.test(last); };
  const touched = (x: any) => String(x.au || x.c || "").slice(0, 10);
  const waiting = mine.filter((x) => x.as === "Needs Claire" || (x.as !== "Done" && asks(x)));
  const idle = mine.filter((x) => !waiting.includes(x) && touched(x) && days(touched(x)) >= 2);
  const last = mine.map(touched).filter(Boolean).sort().pop() || "";
  const ago = (d: string) => { const n = days(d); return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`; };
  const bits: string[] = [];
  if (idle.length) { const since = idle.map(touched).sort()[0]; bits.push(`${idle.length} item${idle.length === 1 ? "" : "s"} idle since ${md(since)}`); }
  if (waiting.length) { const since = waiting.map(touched).sort()[0]; bits.push(`${waiting.length} question${waiting.length === 1 ? "" : "s"} waiting on you since ${md(since)}`); }
  const working = mine.filter((x) => x.as === "Working" && !waiting.includes(x)).length, queued = mine.filter((x) => (!x.as || x.as === "Assigned") && !waiting.includes(x)).length;
  if (!bits.length) bits.push(`${working} working, ${queued} queued`);
  bits.push(`last update ${last ? ago(last) : "never"}`);
  return { ok: !idle.length, detail: bits.join(" · ") };
}

export async function runChecks(body: any, sb: any, nowMs = Date.now()) {
  const today = new Date(nowMs).toLocaleDateString("en-CA", { timeZone: TZ });
  const dow = new Date(today + "T12:00:00Z").getUTCDay();
  const C: Check[] = []; const add = (name: string, ok: boolean, detail: string) => C.push({ name, ok, detail });
  const T = body?.today && body.today.object === "page" ? body.today : null;

  // 1. brief
  const { data: runs } = await sb.from("zone_v2_runs").select("notes, brief, created_at").eq("run_date", today).not("brief", "is", null).order("id", { ascending: false }).limit(1);
  const run = runs?.[0]; const notes = str(run?.notes);
  const code = (k: string) => { const m = notes.match(new RegExp(`${k} (\\d{3}|ok)\\b`)); return m ? (m[1] === "ok" ? "200" : m[1]) : undefined; };
  if (!run) add("Brief", false, "the 4:30am brief didn't finish, so the dashboard may be showing yesterday");
  else { const bad = ["facts", "publish"].filter((k) => code(k) && code(k) !== "200"); add("Brief", !bad.length, bad.length ? `${bad.join(" and ")} step failed (${bad.map(code).join(", ")})` : `ran at ${clockCT(run.created_at)}`); }

  // 2. Zone Radio: in the feed, with chapters, and whether the 5am rescue had to rebuild it
  try {
    const { data: idx } = await sb.storage.from("zone-radio").download(`${FEED}/episodes.json`);
    const inFeed = idx ? JSON.parse(await idx.text()).some((e: any) => e.date === today) : false;
    const { data: mp3 } = await sb.storage.from("zone-radio").list(`${FEED}/episodes`, { search: today });
    const { data: ch } = await sb.storage.from("zone-radio").list(`${FEED}/chapters`, { search: today });
    const f = (mp3 || []).find((x: any) => x.name === `${today}.mp3`);
    const rescued = f && Date.parse(f.updated_at) - Date.parse(f.created_at) > 5 * 60e3;
    const hasCh = (ch || []).some((x: any) => x.name === `${today}.json`);
    if (!inFeed) add("Zone Radio", false, "today's episode isn't in the podcast feed; rerun it from the Zone Radio remake scenario in Make");
    else add("Zone Radio", !rescued && hasCh, rescued ? `published, but only after the 5am rescue rebuilt it${hasCh ? "" : " (no chapters)"}` : hasCh ? `published at ${clockCT(f?.created_at || run?.created_at)} with chapters` : "published, but without chapters");
  } catch { add("Zone Radio", false, "couldn't read the podcast feed"); }

  // 3. episodes: the brief lists what the code found
  if (run) {
    const found = Number((notes.match(/new eps (\d+)/) || [])[1] || 0);
    const listed = str(run.brief?.episodes_body).split("\n").filter((l) => l.trim().startsWith("🎧")).length;
    const want = Math.min(found, 7);
    add("Episodes", found === 0 ? listed === 0 : listed >= want - 1, found === 0 ? "nothing new in the last 48 hours" : `${listed} of ${found} new episode${found === 1 ? "" : "s"} listed${found > 7 ? " (capped at 7)" : ""}`);
  }

  // 4. weather: a fresh live reading the dashboard can read
  {
    let raw = prop(T, "Weather Now").trim(); let w: any = null;
    try { if (raw && raw[0] !== "{") raw = new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/\s+/g, "")), (c) => c.charCodeAt(0))); w = raw ? JSON.parse(raw) : null; } catch { w = null; }
    if (!T) add("Weather", false, "no row for today to check");
    else if (!w) add("Weather", false, "no readable live reading yet (the 5am update should have written one)");
    else { const age = (nowMs - Date.parse(w.at)) / 60000; add("Weather", w.date === today && age < 120, w.date !== today ? "the live reading is from another day" : age < 120 ? `${w.t}° at ${w.updated}` : `last reading is ${Math.round(age / 60)}h old`); }
  }

  // 5. the list step ("list 200" from the old pipeline, "list ok" from the engine)
  if (run) { const ls = code("list"); const filled = Number((notes.match(/filled (\d+)/) || [])[1] || 0);
    add("Your list", ls === "200", ls === "200" ? (filled ? `filled ${filled} open top 3 spot${filled === 1 ? "" : "s"}` : "ran") : ls ? `the list step failed (${ls}), so your top 3 is exactly what you wrote` : "the list step didn't run"); }

  // 6. walk mover: if it moved the walk, the move must be logged (it's only logged when the calendar update worked)
  if (run) { const moved = /walk moved/.test(notes); const acts = prop(T, "Zone Actions").trim();
    const line = acts.split("\n").find((l) => l.startsWith("walk|")); const what = line ? line.split("|")[6] || "moved" : "";
    add("Walk mover", !moved || !!line, moved ? (line ? what : "the walk was moved but the move wasn't logged, so Undo won't show") : "no conflicts, so the walk stayed put"); }

  // 7. date scout: Tue and Thu are full refreshes and always write; other days it only runs when a night needs ideas
  { const chk = prop(body?.ideas, "Check"); const md = `${Number(today.slice(5, 7))}/${Number(today.slice(8, 10))}`;
    const ranToday = new RegExp(`Updated \\w{3} ${md.replace("/", "\\/")}\\b`).test(chk);
    if (dow === 2 || dow === 4) add("Date scout", ranToday, ranToday ? chk.replace(/^Updated \w{3} \S+ /, "ran ").replace(/ · \d+ searches$/, "") : "today's full refresh didn't write any ideas");
    else add("Date scout", true, ranToday ? chk.replace(/^Updated \w{3} \S+ /, "ran ").replace(/ · \d+ searches$/, "") : "nothing to refill"); }

  // 8. yesterday's Day Wrap
  { const Y = body?.yesterday && body.yesterday.object === "page" ? body.yesterday : null; const ev = prop(Y, "Evening").trim();
    add("Day Wrap", !!ev, ev ? "yesterday's 4pm wrap landed" : "yesterday's 4pm Day Wrap didn't land"); }

  // 9. inbox
  { const { data: inbox } = await sb.from("zone_inbox").select("id").eq("run_date", today).eq("account", "_triage").limit(1);
    add("Inbox", !!inbox?.length, inbox?.length ? "4:20am rundown ran" : "the 4:20am Inbox Rundown didn't run"); }

  // 10. Alice (quiet: shows on the check, never in the calendar alert)
  try {
    const key = Deno.env.get("NOTION_KEY") || Deno.env.get("NOTION_TOKEN");
    if (key) {
      const r = await fetch(`https://api.notion.com/v1/pages/${ZONE_INDEX}`, { headers: { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28" } });
      const page = r.ok ? await r.json() : null;
      const raw = (page?.properties?.Value?.rich_text || []).map((t: any) => str(t?.plain_text)).join("");
      if (raw) { const a = aliceCheck(JSON.parse(raw), today); C.push({ name: "Alice", ok: a.ok, detail: a.detail, quiet: true }); }
    }
  } catch { /* the Alice line is optional; skip it rather than fail the check */ }

  const bad = C.filter((c) => !c.ok), loud = bad.filter((c) => !c.quiet);
  const at = clockCT(new Date(nowMs).toISOString());
  const head = bad.length ? `⚠️ Morning check ${at} · ${bad.length} need${bad.length === 1 ? "s" : ""} a look: ${bad.map((c) => c.name).join(", ")}` : `✅ Morning check ${at} · all ${C.length} passed`;
  const line = [head, ...C.map((c) => `${c.ok ? "✅" : "⚠️"} ${c.name} · ${c.detail}`)].join("\n");
  const title = loud.length ? `⚠️ The Zone: ${loud.map((c) => c.name).join(", ")}` : "";
  const textOut = loud.length ? ["The Zone's 5:25am check found:", ...loud.map((c) => `• ${c.name}: ${c.detail}`), "", "Everything else ran as usual. Tell Claude what the check flagged to dig in."].join("\n") : "";
  return { date: today, ok: !loud.length, count: loud.length, line, title, text: textOut, checks: C };
}

if (import.meta.main) Deno.serve(async (req) => {
  try {
    const body: any = await req.json().catch(() => ({}));
    const { createClient } = await import("npm:@supabase/supabase-js@2");
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    return json(await runChecks(body, sb));
  } catch (e) { console.error(`zone-check error: ${String((e as Error).message || e)}`); return json({ error: String((e as Error).message || e) }, 500); }
});
