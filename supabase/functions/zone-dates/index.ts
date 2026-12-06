// zone-dates: decides which date-night slots need ideas, and merges new ideas into the ones Claire hasn't passed on.
//   POST ?part=scout {date, personal, fam, ideas, history, full}
//     -> slots needing ideas (with how many and what to avoid), the idea lines to keep, and how many are needed in total.
//        full=true (Tue/Thu) refreshes every slot but still keeps ideas she picked; otherwise only gaps get researched
//        (a night that lost an idea to a thumbs-down, or a newly open evening).
//     Dec 4 2026 (v8): plan-ahead ideas, 2 weeks to 3 months out. Their kind field is "ahead;<event|place|easy>;<book-by YYYY-MM-DD or ->;<short booking note>".
//        Only when the caller sends ahead:true (the Make scout, from v8 on). Researched on Tuesdays (or any day none are left), topped up to 4, kept until passed or past, and never counted as a night's ideas.
//   POST ?part=merge {keep, add} -> kept + new IDEA lines, deduped, split into three Notion-sized chunks
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const TZ = "America/Chicago";
const ctParts = (d: Date) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }; };
const addD = (iso: string, n: number) => { const t = new Date(iso + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const ROUTINE = /birdie|walk|trash|skincare|labubu|weekly check-?in|prep block|\$\$|payday/i;
const hmF = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; const h12 = ((h + 11) % 12) + 1; return mm ? `${h12}:${String(mm).padStart(2, "0")}` : `${h12}`; };
const apF = (m: number) => (Math.floor(m / 60) % 24 < 12 ? "am" : "pm");
const rangeF = (s: number, e: number) => (apF(s) === apF(e) ? `${hmF(s)}-${hmF(e)}${apF(e)}` : `${hmF(s)}${apF(s)}-${hmF(e)}${apF(e)}`);
const DOWN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
async function get(url: string) { const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000); try { const r = await fetch(url, { signal: ctl.signal }); return r.ok ? await r.json() : null; } catch { return null; } finally { clearTimeout(t); } }

// same slot rules as before: the next Date Night on the calendar, plus up to two open weekend evenings in the next 9 days
async function slots(personal: any[], fam: any[], today: string) {
  const w = await get("https://api.open-meteo.com/v1/forecast?latitude=30.22&longitude=-97.78&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=fahrenheit&timezone=America%2FChicago&forecast_days=16");
  const daily = w?.daily || {};
  const evs: any[] = [];
  for (const list of [personal, fam]) for (const ev of (Array.isArray(list) ? list : [])) {
    const name = str(ev?.summary).trim(); if (!name) continue;
    if (ev?.start?.date && !ev?.start?.dateTime) { evs.push({ s: ev.start.date, sm: 0, e: addD(str(ev.end?.date || ev.start.date), -1), em: 1439, allDay: true, name }); continue; }
    const a = ctParts(new Date(ev.start.dateTime)), b = ctParts(new Date(ev.end?.dateTime || ev.start.dateTime));
    evs.push({ s: a.date, sm: a.min, e: b.date, em: b.date === a.date ? b.min : 1439, allDay: false, name });
  }
  const wx = (d: string) => { const i = (daily.time || []).indexOf(d); if (i < 0) return "forecast not out yet"; return `high ${Math.round(daily.temperature_2m_max[i])}°, low ${Math.round(daily.temperature_2m_min[i])}°, ${daily.precipitation_probability_max?.[i] ?? 0}% rain`; };
  const out: { date: string; line: string; dn: boolean }[] = [];
  const dn = evs.filter((x) => /date night/i.test(x.name) && !x.allDay && x.s >= today).sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : a.sm - b.sm))[0];
  if (dn) out.push({ date: dn.s, dn: true, line: `${dn.s} · ${DOWN[new Date(dn.s + "T12:00:00Z").getUTCDay()]} · ${rangeF(dn.sm, dn.em)} · Date Night (on the calendar) · ${wx(dn.s)}` });
  for (let i = 0; i <= 9 && out.length < 3; i++) {
    const d = addD(today, i); const dow = new Date(d + "T12:00:00Z").getUTCDay(); if (dow !== 0 && dow !== 6) continue; if (dn && d === dn.s) continue;
    const busy = evs.some((x) => !ROUTINE.test(x.name) && (x.allDay ? x.s <= d && x.e >= d : x.s === d && x.em > 17 * 60));
    if (!busy) out.push({ date: d, dn: false, line: `${d} · ${DOWN[dow]} · evening · open evening · ${wx(d)}` });
  }
  return out;
}
const ideaLines = (t: string) => str(t).split(/\n+/).map((l) => l.trim()).filter((l) => /^IDEA\|\d{4}-\d{2}-\d{2}\|/.test(l));
const field = (l: string, i: number) => (l.split("|")[i] || "").trim();
const isAhead = (l: string) => /^ahead;/i.test(field(l, 2));
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const AHEAD_N = 4;
function history(t: string) { const m: Record<string, string> = {}; for (const l of str(t).split(/\n+/)) { const [, title, st] = l.split("|"); if (title && st) m[title.trim().toLowerCase()] = st.trim(); } return m; }

Deno.serve(async (req) => {
  try {
    const part = new URL(req.url).searchParams.get("part") || "scout";
    const body: any = await req.json().catch(() => ({}));
    const today = str(body.date) || new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    if (part === "scout") {
      const hist = history(body.history); const full = body.full === true || body.full === "true";
      const status = (l: string) => hist[field(l, 3).toLowerCase()] || "";
      const liveAll = ideaLines(body.ideas).filter((l) => field(l, 1) >= today && status(l) !== "passed");
      const live = liveAll.filter((l) => !isAhead(l)); const aheadLive = liveAll.filter(isAhead);
      const S = await slots(body.personal, body.fam, today);
      const keep: string[] = []; const research: string[] = []; let need = 0;
      for (const s of S) {
        const here = live.filter((l) => field(l, 1) === s.date);
        const stay = full ? here.filter((l) => status(l) === "picked") : here;
        keep.push(...stay);
        const target = s.dn ? 3 : 1; const n = Math.max(0, target - stay.length);
        if (!n) continue; need += n;
        const passed = ideaLines(body.ideas).filter((l) => field(l, 1) === s.date && status(l) === "passed").map((l) => field(l, 3));
        const showing = stay.map((l) => `${field(l, 3)} (${field(l, 2)})`);
        const ask = s.dn && n === 3 ? "NEED 3 ideas: one event, one place, one easy" : `NEED ${n} idea${n === 1 ? "" : "s"}${showing.length ? `; already showing ${showing.join(", ")}, so pick different kinds or vibes` : ""}`;
        research.push(`${s.line} · ${ask}${passed.length ? `; they just passed on ${passed.join(", ")}, so go a different direction` : ""}`);
      }
      // ideas for nights that are no longer slots (plans changed) quietly drop off; picked ones stay
      keep.push(...live.filter((l) => status(l) === "picked" && !S.some((s) => s.date === field(l, 1)) && !keep.includes(l)));
      // plan-ahead ideas: every one not passed or past stays; on Tuesdays (or when none are left) top up to AHEAD_N
      keep.push(...aheadLive);
      const dow = new Date(today + "T12:00:00Z").getUTCDay(); let ahead = 0;
      if ((dow === 2 || !aheadLive.length) && aheadLive.length < AHEAD_N && (body.ahead === true || body.ahead === "true")) {
        ahead = AHEAD_N - aheadLive.length; need += ahead;
        const from = addD(today, 14), to = addD(today, 90);
        const covered = [...new Set(aheadLive.map((l) => MON[Number(field(l, 1).slice(5, 7)) - 1]))];
        const passedA = ideaLines(body.ideas).filter((l) => isAhead(l) && status(l) === "passed").map((l) => field(l, 3));
        const showingA = aheadLive.map((l) => `${field(l, 3)} (${field(l, 1)})`);
        const months: string[] = []; { const d = new Date(from.slice(0, 8) + "01T12:00:00Z"); while (d.toISOString().slice(0, 10) <= to && months.length < 5) { months.push(MON[d.getUTCMonth()]); d.setUTCMonth(d.getUTCMonth() + 1); } }
        research.push(`PLAN AHEAD · ${from} to ${to} · NEED ${ahead} plan-ahead idea${ahead === 1 ? "" : "s"} spread across ${months.join(", ")}${covered.length ? ` (${covered.join(", ")} already ${covered.length === 1 ? "has" : "have"} one, so favor the other months)` : ""}${showingA.length ? `; already showing ${showingA.join(", ")}` : ""}${passedA.length ? `; they passed on ${passedA.join(", ")}, so go a different direction` : ""}`);
      }
      return json({ mode: full ? "full refresh" : "refill", need, ahead, research_text: research.join("\n") || "none", keep_text: keep.join("\n"), slots: S.length });
    }
    if (part === "merge") {
      const add = ideaLines(body.add); const seen = new Set<string>(); const all: string[] = [];
      for (const l of [...ideaLines(body.keep), ...add]) { const k = field(l, 3).toLowerCase(); if (!k || seen.has(k)) continue; seen.add(k); all.push(l); }
      all.sort((a, b) => field(a, 1).localeCompare(field(b, 1)));
      const text = all.join("\n") || "NONE";
      return json({ c1: text.slice(0, 1900), c2: text.slice(1900, 3800) || " ", c3: text.slice(3800, 5700) || " ", count: all.length, added: add.length });
    }
    return json({ error: "unknown part" }, 400);
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
