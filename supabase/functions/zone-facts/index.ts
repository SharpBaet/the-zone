// zone-facts: deterministic schedule + weather facts for The Zone writer (no AI, no guessing).
// Oct 15: days off. A date on the Time Off list (table zone_time_off) or an all-day calendar event like Vacation, PTO, OOO,
// Day off, or Sick day runs like a weekend: no work blocks, no gym, weekend timing. A "rest" day goes further: no Birdie
// adventure, no mobility routine, nothing physical suggested. FACTS.off_day and FACTS.day_note tell the writers.
// Oct 16: the work calendar's Out of office (when the brief asks Google for eventType) makes 6+ hours of 8am-5pm a day
// off, and OOO blocks, meetings inside them, and meetings she declined stop counting as work. Top 3 placement rules:
// a line starting with ★ or ending in !! is a must-do; on a rest day only must-dos get a time; on a day off, work tasks
// wait for a workday unless they're must-dos; on workdays nothing is placed before 8:30am unless she gives a time; and
// "during / after / before <event>" ties a task to that event on today's calendar.
import { mindfulFor } from "./library.ts";
import { pathwayFor } from "./pathway.ts";
import { sportsFacts } from "./sports.ts";
const TZ = "America/Chicago";
const MOBILITY = ["gentle recovery and breathing", "hips", "upper back and thoracic spine", "hamstrings and calves", "neck and shoulders", "full-body flow", "hips and ankles"];
const SKINCARE = ["rest night, no treatment", "niacinamide", "azelaic acid", "niacinamide", "azelaic acid", "niacinamide", "azelaic acid"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
// Mobility routine: the same move library and rotation the dashboard uses (keep the two in step).
const MOVE_NAMES: Record<string, string> = {
  catcow: "Cat-cow", child: "Child's pose with side reach", croc: "Crocodile breathing", twist: "Supine twist", legswall: "Legs up the wall",
  ninety: "90/90 hip switch", hipflex: "Half-kneeling hip flexor stretch", fig4: "Figure-four stretch", frog: "Frog stretch", squat: "Deep squat hold",
  needle: "Thread the needle", openbook: "Open book", quadrot: "Quadruped T-spine rotation", angels: "Wall angels", fold: "Standing forward fold",
  hamlie: "Lying hamstring stretch", dogpedal: "Downward dog calf pedal", calfwall: "Wall calf stretch", chintuck: "Chin tucks", neckside: "Neck side stretch",
  rolls: "Shoulder rolls and arm circles", crossbody: "Cross-body shoulder stretch", worlds: "World's greatest stretch", kneewall: "Knee-to-wall ankle rocks", cossack: "Cossack shift",
};
const FOCUS_MOVES: Record<string, string[]> = {
  "gentle recovery and breathing": ["croc", "child", "twist", "legswall", "catcow"],
  "hips": ["ninety", "hipflex", "fig4", "frog", "squat"],
  "upper back and thoracic spine": ["catcow", "needle", "openbook", "quadrot", "angels", "child"],
  "hamstrings and calves": ["fold", "hamlie", "dogpedal", "calfwall", "squat"],
  "neck and shoulders": ["chintuck", "neckside", "rolls", "crossbody", "angels", "needle"],
  "full-body flow": ["catcow", "worlds", "dogpedal", "squat", "hipflex", "openbook"],
  "hips and ankles": ["kneewall", "squat", "cossack", "ninety", "fig4"],
};
function mobilityFor(focus: string, date: string) {
  const list = FOCUS_MOVES[focus] || FOCUS_MOVES["full-body flow"];
  const day = Math.max(0, Math.round((Date.parse(date + "T12:00:00Z") - Date.parse("2026-09-30T12:00:00Z")) / 86400000));
  const start = day % list.length;
  const ids = Array.from({ length: Math.min(4, list.length) }, (_, i) => list[(start + i) % list.length]);
  return { focus, moves: ids.map((id) => MOVE_NAMES[id]), minutes: ids.length * 2 + 1 };
}

type Item = { s: number; e: number; text: string; kind: string; id?: string; desc?: string; iso?: string };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const parts = (d: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
};
const hm = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; const h12 = ((h + 11) % 12) + 1; return mm ? `${h12}:${String(mm).padStart(2, "0")}` : `${h12}`; };
const ap = (m: number) => (Math.floor(m / 60) % 24 < 12 ? "am" : "pm");
const range = (s: number, e: number) => (ap(s) === ap(e) ? `${hm(s)}-${hm(e)}${ap(e)}` : `${hm(s)}${ap(s)}-${hm(e)}${ap(e)}`);
const at = (m: number) => `${hm(m)}${ap(m)}`;
const hh = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
// all-day calendar events that mean she isn't working
const OFF_WORDS = /\b(vacation|pto|ooo|out of office|day off|holiday|sick day|rest day|time off)\b/i;
const GYM = /\b(gym|workout|lifting|weights|spin class|pilates|crossfit|run club)\b/i;

Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    const { date, personal, fam, busy, labels, weather, top3, plan, settings } = await req.json();
    const dow = new Date(`${date}T12:00:00-05:00`).getUTCDay();
    let weekend = dow === 0 || dow === 6;

    // days off: her Time Off list first, then all-day calendar events like Vacation or PTO
    let off: { label: string; rest: boolean; place: string; source: string } | null = null;
    try {
      const u = Deno.env.get("SUPABASE_URL"), k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (u && k && /^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
        const r = await fetch(`${u}/rest/v1/zone_time_off?start_date=lte.${date}&end_date=gte.${date}&select=label,kind,place&order=created_at.desc&limit=1`, { headers: { apikey: k, Authorization: `Bearer ${k}` } });
        const rows = r.ok ? await r.json() : [];
        if (Array.isArray(rows) && rows[0]) off = { label: String(rows[0].label || "Day off"), rest: rows[0].kind === "rest", place: String(rows[0].place || ""), source: "time off list" };
      }
    } catch { off = null; }
    if (!off) for (const list of [personal, fam]) for (const ev of (Array.isArray(list) ? list : [])) {
      const name = String(ev?.summary || "").trim();
      if (!off && name && ev?.start?.date && !ev?.start?.dateTime && ev.start.date <= date && (!ev.end?.date || ev.end.date > date) && OFF_WORDS.test(name)) off = { label: name, rest: /\b(sick|rest|recover)/i.test(name), place: "", source: "calendar" };
    }
    // her work calendar's Out of office: only visible when the brief asks Google for eventType (older runs: no change)
    const busyRaw: any[] = Array.isArray(busy) ? busy.filter((ev: any) => ev && ev.status !== "cancelled") : [];
    const msOf = (x: any) => (x?.dateTime ? Date.parse(x.dateTime) : x?.date ? Date.parse(`${x.date}T00:00:00-05:00`) : NaN);
    const oooRanges = busyRaw.filter((ev: any) => ev.eventType === "outOfOffice").map((ev: any) => [msOf(ev.start), msOf(ev.end)] as [number, number]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a);
    const declinedEv = (ev: any) => Array.isArray(ev?.attendees) && ev.attendees.some((a: any) => a?.self && a.responseStatus === "declined");
    const inOoo = (ev: any) => { const a = Date.parse(ev.start.dateTime), b = Date.parse(ev.end.dateTime); return oooRanges.some(([x, y]) => a < y && b > x); };
    if (!off && oooRanges.length) {
      const spans: [number, number][] = [];
      for (const [a, b] of oooRanges) {
        const s0 = parts(new Date(a)), e0 = parts(new Date(b));
        if (s0.date > date || e0.date < date) continue;
        const from = Math.max(s0.date < date ? 0 : s0.min, 480), to = Math.min(e0.date > date ? 1440 : e0.min, 1020);
        if (to > from) spans.push([from, to]);
      }
      let mins = 0, cs = -1, ce = -1;
      for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) { if (a > ce) { if (ce > cs) mins += ce - cs; cs = a; ce = b; } else ce = Math.max(ce, b); }
      if (ce > cs) mins += ce - cs;
      if (mins >= 360) off = { label: "Out of office", rest: false, place: "", source: "work calendar" };
    }
    if (off) weekend = true; // a day off runs like a weekend: sleep in, no gym, no work

    // labels: "11:30-13:30 · CSP review · prep"
    // her labels for today's work blocks: "10:30-11:30 · Renee 1:1 · prep", or "· not attending" to free that time up
    const lab: Record<string, { label: string; prep: boolean; skip: boolean }> = {};
    for (const line of String(labels || "").split("\n")) {
      const m = line.trim().match(/^(\d{2}:\d{2})-(\d{2}:\d{2})\s*·\s*(.*)$/);
      if (!m) continue;
      const bits = m[3].split(/\s*·\s*/); let prep = false, skip = false;
      while (bits.length) { const t = bits[bits.length - 1].toLowerCase(); if (t === "prep") { prep = true; bits.pop(); } else if (t === "not attending") { skip = true; bits.pop(); } else break; }
      lab[`${m[1]}-${m[2]}`] = { label: bits.join(" · ").trim() || "work block", prep: prep && !skip, skip };
    }

    const items: Item[] = [];
    const allDay: string[] = [];
    const skip = /skincare|labubu/i;
    // health-type appointments never reach the AI by name: they become a private placeholder
    const PRIVATE = /(therap|counsel|psychiatr|psycholog|doctor|\bdr\.?\s|dentist|dental|dermatolog|clinic|medical|\bpt\b|physical therapy|consult|results|lab work|\blabs?\b|gyn|urgent care|telehealth|sex coach|pre.?op|post.?op|surgery|surgical|procedure|biopsy|\bmri\b|x-?ray|ultrasound|mammo|infusion|pharmacy|prescription|\bappt\b)/i;
    const shown = (n: string) => n; // Claire's choice: show every event by its real name (PRIVATE kept only for reference)
    for (const [src, list] of [["personal", personal], ["fam", fam]] as const) {
      for (const ev of (Array.isArray(list) ? list : [])) {
        const name = String(ev?.summary || "").trim();
        if (!name) continue;
        const hidden = skip.test(name); // never shown by name, but the time is still taken
        if (ev?.start?.date && !ev?.start?.dateTime) {
          if (!hidden && ev.start.date <= date && (!ev.end?.date || ev.end.date > date)) allDay.push(shown(name));
          continue;
        }
        const s = parts(new Date(ev.start.dateTime)), e = parts(new Date(ev.end?.dateTime || ev.start.dateTime));
        if (s.date !== date) continue;
        items.push({ s: s.min, e: e.date === date ? e.min : 24 * 60 - 1, text: hidden ? "" : shown(name), kind: hidden ? "hidden" : src, id: ev?.id, desc: ev?.description || "", iso: ev.start.dateTime });
      }
    }
    // same event on two calendars (same start/end, one name contains the other): keep the more descriptive one
    for (let i = items.length - 1; i >= 0; i--) {
      const a = items[i];
      const dup = items.find((b, j) => j !== i && b.s === a.s && b.e === a.e && (b.text.toLowerCase().includes(a.text.toLowerCase()) || a.text.toLowerCase().includes(b.text.toLowerCase())) && (b.text.length > a.text.length || (b.text.length === a.text.length && j < i)));
      if (dup) items.splice(i, 1);
    }
    // a day off: no gym, and the day says so at the top
    if (off) {
      for (let i = items.length - 1; i >= 0; i--) if (GYM.test(items[i].text)) items.splice(i, 1);
      if (off.source !== "calendar") allDay.unshift(`🛋️ ${off.label} · ${off.rest ? "off work, taking it easy" : "off work"}`);
    }
    // work meetings: one entry per meeting (an array of events with times only), or Google's merged free/busy as a fallback
    const workList: { start: string; end: string }[] = (() => {
      let list: { start: string; end: string }[] = [];
      if (Array.isArray(busy)) list = busyRaw.filter((ev: any) => ev.transparency !== "transparent" && ev.eventType !== "outOfOffice" && ev.eventType !== "workingLocation" && !declinedEv(ev) && ev.start?.dateTime && ev.end?.dateTime && !inOoo(ev)).map((ev: any) => ({ start: ev.start.dateTime, end: ev.end.dateTime }));
      else if (busy && typeof busy === "object") list = ((Object.values(busy)[0] as any)?.busy) || [];
      const seen = new Set<string>();
      return list.filter((b) => { const k = `${Date.parse(b.start)}|${Date.parse(b.end)}`; if (seen.has(k)) return false; seen.add(k); return true; });
    })();
    const workKeys: { s: number; e: number; label: string; prep: boolean }[] = [];
    const skipped: string[] = [];
    for (const b of workList) {
      if (off) break; // off work: today's meetings don't apply
      const s = parts(new Date(b.start)), e = parts(new Date(b.end));
      if (s.date !== date) continue;
      const end = e.date === date ? e.min : 24 * 60 - 1;
      const l = lab[`${hh(s.min)}-${hh(end)}`];
      if (l?.skip) { skipped.push(range(s.min, end)); continue; } // not attending: the time is free
      const wl = shown(l?.label || "work block");
      if (items.some((i) => i.s === s.min && i.e === end)) continue; // already on her own calendar
      workKeys.push({ s: s.min, e: end, label: wl, prep: !!l?.prep && !wl.startsWith("🔒") });
      items.push({ s: s.min, e: end, text: wl, kind: "work" });
    }

    // prep windows: up to 30 min right before flagged blocks, only in genuinely free time
    const occupied = () => items.map((i) => [i.s, i.e] as [number, number]);
    const free = (s: number, e: number) => occupied().every(([a, b]) => e <= a || s >= b);
    const prep: string[] = [];
    for (const w of workKeys.filter((w) => w.prep)) {
      for (const len of [30, 20, 15]) {
        if (free(w.s - len, w.s)) { items.push({ s: w.s - len, e: w.s, text: `prep for ${w.label}`, kind: "prep" }); prep.push(`${range(w.s - len, w.s)} · prep for ${w.label}`); break; }
      }
    }

    // the Mindful Moment follows her chosen path: the Letting Go pathway (from its start date) or the four traditions
    const mind: any = (settings?.pathway?.name === "Letting Go" && pathwayFor(date, settings.pathway.start)) || mindfulFor(date);
    if (weekend) mind.when = "with your morning coffee, before the Birdie adventure";
    if (off?.rest) mind.when = "whenever it feels right today; lying down is completely fine";
    else if (off) mind.when = "with your morning coffee";
    {
      const ms = weekend ? 7 * 60 + 45 : 7 * 60 + 15, me = ms + Math.max(10, mind.minutes + 5);
      if (!off?.rest && free(ms, me)) items.push({ s: ms, e: me, text: `🧘 Mindful Moment sit · ${mind.minutes} min`, kind: "mindful" });
    }
    // her teams' games today (weekends): on the timeline so errands and the Birdie adventure plan around them
    const sports = await sportsFacts(Array.isArray(settings?.teams) ? settings.teams : undefined).catch(() => null);
    const games: string[] = [];
    if (weekend) {
      const today = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "numeric", day: "numeric" }).format(new Date(`${date}T12:00:00-05:00`)).replace(",", "");
      const LEN: Record<string, number> = { football: 210, basketball: 150, soccer: 120, baseball: 180, hockey: 150 };
      for (const t of (sports?.teams || []) as any[]) {
        const g = t?.next_game; const gd = String(g?.date || "").replace(/,/g, "").replace(/\s+/g, " ").trim(); // ESPN gives "Sat 10/10, 2:30pm"
        if (!gd.startsWith(today + " ")) continue;
        const tm = gd.slice(today.length + 1).match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i); if (!tm) continue;
        let h = Number(tm[1]) % 12; if (tm[3].toLowerCase() === "pm") h += 12; const st = h * 60 + Number(tm[2] || 0);
        const lg = String(t.league || "").toLowerCase(); const sport = /football|nfl|ncaaf|cfb|sec/.test(lg) ? "football" : /nwsl|mls|soccer|premier|epl|uswnt|international/.test(lg) ? "soccer" : /mlb/.test(lg) ? "baseball" : /nhl/.test(lg) ? "hockey" : "basketball";
        const icon = sport === "football" ? "🏈" : sport === "soccer" ? "⚽" : sport === "baseball" ? "⚾" : sport === "hockey" ? "🏒" : "🏀";
        const txt = `${icon} ${t.team} ${g.home_away === "home" ? "vs" : "at"} ${g.opponent}${g.tv ? ` · ${g.tv}` : ""}`;
        items.push({ s: st, e: Math.min(st + (LEN[sport] || 150), 24 * 60 - 1), text: txt, kind: "game" }); games.push(`${range(st, st + (LEN[sport] || 150))} · ${txt}`);
      }
    }
    // weekends: a longer mid-morning Birdie adventure in the best free window (unless she already put a walk on the calendar).
    // She takes Birdie to parks and trails and judges the heat herself, so pavement temperature doesn't decide the time.
    // A rest day gets no adventure at all.
    let adventure = "";
    if (off?.rest) adventure = "none";
    else if (weekend && !items.some((i) => /birdie|walk|adventure|hike|trail/i.test(i.text))) {
      let spot: number | null = null, len = 90;
      for (const st of [540, 570, 600, 630, 510, 660, 690, 480]) if (spot === null && free(st, st + 90)) spot = st;
      if (spot === null) { len = 60; for (const st of [480, 510, 450, 720]) if (spot === null && free(st, st + 60)) spot = st; }
      if (spot !== null) { items.push({ s: spot, e: spot + len, text: len === 90 ? "🐕 Birdie adventure · about 90 min" : "🐕 Birdie adventure · about an hour", kind: "adventure" }); adventure = range(spot, spot + len); }
      else adventure = "none";
    }
    // WALK MOVER: her afternoon Birdie walk moves itself only when it overlaps something on her calendars (she walks
    // Birdie off pavement and judges the heat herself, so pavement temperature never moves it or limits where it goes).
    // It tries her own 1-3pm window first (nearest the original time), then 4-8pm (earliest first), in time that's free
    // on both calendars. Only today's instance of the event moves.
    let move: any = null; let moveNote = "";
    {
      const walk = items.find((i) => i.kind === "personal" && i.id && /birdie/i.test(i.text) && /walk/i.test(i.text) && i.s >= 11 * 60);
      if (walk) {
        const len = walk.e - walk.s;
        const clash = (a: number, b: number) => items.find((i) => i !== walk && !(b <= i.s || a >= i.e));
        const hit = clash(walk.s, walk.e);
        if (hit) {
          const near: number[] = []; for (let st = 13 * 60; st + len <= 15 * 60; st += 15) near.push(st);
          near.sort((a, b) => Math.abs(a - walk.s) - Math.abs(b - walk.s));
          const late: number[] = []; for (let st = 16 * 60; st + len <= 20 * 60; st += 15) late.push(st);
          const to = [...near, ...late].find((st) => st !== walk.s && !clash(st, st + len));
          const why = `it overlapped ${hit.kind === "work" ? "a work meeting" : hit.kind === "hidden" ? "something on your calendar" : hit.text}`;
          if (to !== undefined) {
            const off2 = String(walk.iso || "").match(/([+-]\d{2}:\d{2}|Z)$/)?.[1] || "-05:00";
            const isoAt = (m: number) => `${date}T${hh(m)}:00${off2}`;
            const desc = `${walk.desc ? walk.desc + "\n\n" : ""}🔧 Moved by the Zone from ${range(walk.s, walk.e)} because ${why}.`;
            move = { id: walk.id, start: isoAt(to), end: isoAt(to + len), orig_start: isoAt(walk.s), orig_end: isoAt(walk.e), desc_json: JSON.stringify(desc), line: `Moved Birdie's walk ${at(walk.s)} → ${at(to)} because ${why}` };
            const origS = walk.s; walk.s = to; walk.e = to + len; walk.text = `${walk.text} (moved from ${at(origS)})`;
            moveNote = move.line;
          } else moveNote = `Birdie's walk stays at ${at(walk.s)}: ${why}, and there's no free hour between 1 and 8pm`;
        }
      }
    }
    // place the top 3 priorities into real free time, in her order, honoring simple hints
    const dayStartP = weekend ? 8 * 60 : 7 * 60 + 15, dayEndP = weekend ? 20 * 60 : 18 * 60;
    const placed: { start: string; end: string; title: string; line: string }[] = [];
    const pri = String(top3 || "").split(/\n+/).map((l) => l.replace(/^\s*(\d+[.)]|[-•*])\s*/, "").trim()).filter((l) => l && l.toLowerCase() !== "none").slice(0, 3);
    // ★ (anywhere) or !! (at the end) marks a must-do. Rest days: only must-dos get a time. Days off: work tasks wait.
    const rawPri = String(top3 || "").split(/\n+/).map((l) => l.trim()).filter((l) => { const t = l.replace(/^\s*(\d+[.)]|[-•*])\s*/, "").trim(); return t && t.toLowerCase() !== "none"; }).slice(0, 3);
    const mustDo = new Set<number>(); rawPri.forEach((l, i) => { if (/★|!!\s*$/.test(l)) mustDo.add(i + 1); });
    const WORKISH = /\b(work|uat|meetings?|deck|sow|seismic|collateral|enablement|sku|pricing|procore|salesforce|stakeholders?|clients?|1:1|one-on-one|onboarding|certs?|slides?|jira|tickets?)\b/i;
    const untimed: string[] = [];
    const WORK_START = 8 * 60 + 30; // workdays: nothing before 8:30am unless she gives a time
    // "during my sync with Stacie": the event on today's calendar that best matches the task's words (names count most)
    const STOP = new Set(["with", "during", "after", "before", "our", "the", "and", "for", "my", "her", "about", "into", "from", "this", "that", "review", "work", "block"]);
    const anchorItem = (title: string) => {
      const words = (title.match(/[A-Za-z][A-Za-z0-9'-]+/g) || []).map((w, i) => ({ w: w.toLowerCase(), cap: i > 0 && /^[A-Z]/.test(w) })).filter((x) => x.w.length >= 3 && !STOP.has(x.w));
      let best: Item | null = null, bestN = 0, tie = false;
      for (const it of items) {
        if (!it.text || it.text === "work block" || !["work", "personal", "fam", "game"].includes(it.kind)) continue;
        const iw = new Set((it.text.toLowerCase().match(/[a-z][a-z0-9'-]+/g) || []));
        const n = words.reduce((acc, x) => acc + (iw.has(x.w) ? (x.cap ? 3 : 1) : 0), 0);
        if (n > bestN) { best = it; bestN = n; tie = false; } else if (n === bestN && n > 0) tie = true;
      }
      return bestN >= 2 && !tie ? best : null;
    };
    const hinted = (t: string) => /\b(morning|afternoon|evening|tonight|\d+\s*(min|mins|minutes|h|hr|hrs|hour|hours))\b/i.test(t) || /\b(after|before|by|at)\s+(noon|\d{1,2}(:\d{2})?\s*(am|pm)?\b)/i.test(t);
    // errands happen during business hours unless she says otherwise
    const ERRAND = /\b(inspect\w*|notar\w*|pick\s?up|drop\s?off|pickup|dropoff|bank|post office|usps|ups store|fedex|dmv|pharmacy|dry clean\w*|return|errand|store|grocer\w*|haircut|oil change|car wash|mechanic|vet|registration|license)\b/i;
    // clock hint like "after 10", "before 2pm", "at 3:30", "by noon": returns minutes after midnight
    const clock = (raw: string) => {
      const t = raw.trim().toLowerCase();
      if (t === "noon") return 12 * 60;
      const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
      if (!m) return null;
      let h = Number(m[1]); const mi = Number(m[2] || 0);
      if (m[3] === "pm" && h < 12) h += 12; else if (m[3] === "am" && h === 12) h = 0; else if (!m[3] && h >= 1 && h <= 6) h += 12; // "after 2" means 2pm
      return h * 60 + mi;
    };
    type Task = { n: number; title: string; min: number | null; hint: string; dep: number | null; guidance: string };
    // planner lines look like TASK|1|Update name with USAA|30|-|-|guidance ; more guidance
    const planned: Task[] = String(plan || "").split(/\n+/).map((l) => l.trim()).filter((l) => l.startsWith("TASK|")).map((l) => {
      const f = l.split("|");
      const minutes = Number(f[3]);
      return { n: Number(f[1]) || 0, title: (f[2] || "").trim(), min: Number.isFinite(minutes) && minutes > 0 ? minutes : null, hint: (f[4] || "-").trim(), dep: f[5] && f[5].trim() !== "-" && Number(f[5]) ? Number(f[5]) : null, guidance: f.slice(6).join(" ").trim() };
    }).filter((t) => t.title).slice(0, 5).map((t) => {
      if (!/third-party/i.test(t.guidance)) return t;
      const g = t.guidance
        .replace(/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?(?:\d{4}|[A-Z]{4})\b/g, "the number on their official site")
        .replace(/\bhttps?:\/\/\S+/gi, "their official site")
        .replace(/\b(?:www\.)?[a-z0-9-]+\.(?:com|org|gov|net|edu|us)(?:\/[^\s;,)]*)?/gi, (m: string, off3: number, all: string) => (/\(per [^)]*$/i.test(all.slice(0, off3)) ? m : "their official site"));
      return { ...t, guidance: g };
    });
    const tasks: Task[] = planned.length ? planned : pri.map((t, i) => ({ n: i + 1, title: t, min: null, hint: "-", dep: null, guidance: "" }));
    const unplaced: string[] = [];
    const endOf = new Map<number, number>();
    const failed = new Set<number>();
    // order: dependencies first, then time-hinted tasks, then the rest (her order within each group)
    const done = new Set<number>(); const order: Task[] = [];
    const ready = (t: Task) => t.dep === null || done.has(t.dep) || !tasks.some((x) => x.n === t.dep);
    for (let guard = 0; order.length < tasks.length && guard < 10; guard++) {
      const batch = tasks.filter((t) => !order.includes(t) && ready(t));
      const hintedFirst = [...batch.filter((t) => hinted(`${t.title} ${t.hint}`)), ...batch.filter((t) => !hinted(`${t.title} ${t.hint}`))];
      for (const t of hintedFirst) { order.push(t); done.add(t.n); }
      if (!batch.length) { for (const t of tasks) if (!order.includes(t)) order.push(t); }
    }
    for (const task of order) {
      const title = task.title;
      const low = `${title} ${task.hint === "-" ? "" : task.hint}`.toLowerCase();
      const isCall = /\bcall\b/.test(low) || /\bcall\b/i.test(task.guidance);
      let dur = isCall ? 30 : 45;
      const mm = low.match(/(\d+)\s*(min|mins|minutes)\b/); const hr = low.match(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours)\b/);
      if (mm) dur = Number(mm[1]); else if (hr) dur = Math.round(Number(hr[1]) * 60); else if (task.min) dur = Math.min(Math.max(task.min, 10), 240);
      let lo = isCall ? Math.max(dayStartP, 9 * 60) : dayStartP, hi = dayEndP;
      if (ERRAND.test(low)) { lo = Math.max(lo, 9 * 60); hi = Math.min(hi, 17 * 60); }
      if (/\bmorning\b/.test(low)) { hi = 12 * 60; } else if (/\bafternoon\b/.test(low)) { lo = Math.max(lo, 12 * 60); hi = Math.max(hi, 17 * 60); } else if (/\b(evening|tonight)\b/.test(low)) { lo = 17 * 60; hi = 21 * 60; }
      const after = low.match(/\bafter\s+(noon|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/), before = low.match(/\b(?:before|by)\s+(noon|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/), atT = low.match(/\bat\s+(noon|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/);
      if (after) { const v = clock(after[1]); if (v !== null) { lo = v; if (hi <= lo) hi = Math.min(lo + 4 * 60, 22 * 60); } }
      if (before) { const v = clock(before[1]); if (v !== null) { hi = v; if (lo >= hi) lo = Math.max(hi - 4 * 60, 6 * 60); } }
      if (atT) { const v = clock(atT[1]); if (v !== null) { lo = v; hi = v + dur; } }
      const clean = title.replace(/\s*\([^)]*\)\s*$/, "").replace(/★/g, "").replace(/\s*!{2,}\s*$/, "").trim() || title;
      if (!weekend && !after && !before && !atT) lo = Math.max(lo, WORK_START);
      const must = mustDo.has(task.n) || /★/.test(title);
      if (off && !must && (off.rest || WORKISH.test(low))) {
        untimed.push(off.rest ? `🎯 ${clean} · no set time today · rest day, only if you feel like it` : `🎯 ${clean} · no set time · it's a day off, so this can wait for a workday`);
        failed.add(task.n); continue;
      }
      // a task that depends on another starts after it ends (and can't happen if that one didn't fit)
      if (task.dep !== null && tasks.some((x) => x.n === task.dep)) {
        if (failed.has(task.dep) || !endOf.has(task.dep)) { failed.add(task.n); unplaced.push(`${clean} (it comes after a step that didn't fit)`); continue; }
        lo = Math.max(lo, endOf.get(task.dep)!);
        if (hi < lo + dur) hi = Math.max(hi, Math.min(lo + dur, 21 * 60));
      }
      const anc = low.match(/\b(during|after|before)\s+(?:my|our|the|her)?\s*([a-z][^,;.]*)/);
      if (anc && !/^noon\b/.test(anc[2])) {
        const hit = anchorItem(title);
        if (hit && anc[1] === "during") {
          endOf.set(task.n, hit.e);
          placed.push({ start: hh(hit.s), end: hh(hit.e), title: clean, line: `🎯 ${clean} · during ${hit.text} (${range(hit.s, hit.e)})${task.guidance ? `\n   ↳ ${task.guidance}` : ""}`, guidance: task.guidance, order: hit.s } as any);
          continue;
        }
        if (hit && anc[1] === "after") { lo = Math.max(lo, hit.e); if (hi < lo + dur) hi = Math.min(lo + dur + 120, 22 * 60); }
        if (hit && anc[1] === "before") { hi = Math.min(hi, hit.s); if (lo > hi - dur) lo = Math.max(hi - dur - 120, 6 * 60); }
      }
      const busyNow = items.map((i) => [i.s, i.e] as [number, number]).sort((a, b) => a[0] - b[0]);
      let t = lo, spot: number | null = null;
      for (const [a, b] of [...busyNow, [hi, hi] as [number, number]]) {
        if (b <= t) continue;
        if (Math.min(a, hi) - t >= dur) { spot = t; break; }
        t = Math.max(t, b);
        if (t + dur > hi) break;
      }
      if (spot === null) { failed.add(task.n); unplaced.push(clean); continue; }
      endOf.set(task.n, spot + dur);
      items.push({ s: spot, e: spot + dur, text: `🎯 ${clean}`, kind: "top3" });
      placed.push({ start: hh(spot), end: hh(spot + dur), title: clean, line: `🎯 ${clean} · ${range(spot, spot + dur)}${task.guidance ? `\n   ↳ ${task.guidance}` : ""}`, guidance: task.guidance, order: spot } as any);
    }
    placed.sort((a: any, b: any) => a.order - b.order);
    const timelineItems = items.filter((i) => i.kind !== "top3" && i.kind !== "hidden");
    items.sort((a, b) => a.s - b.s || a.e - b.e);
    const timeline = [
      ...allDay.map((n) => `all day · ${n}`),
      ...timelineItems.sort((a, b) => a.s - b.s || a.e - b.e).map((i) => `${i.kind === "prep" ? "⏱️ " : ""}${range(i.s, i.e)} · ${i.text}`),
    ];

    // open gaps (>= 30 min) inside the usable day
    const dayStart = weekend ? 8 * 60 : 7 * 60 + 15, dayEnd = weekend ? 20 * 60 : 18 * 60;
    const iv = items.map((i) => [Math.max(i.s, dayStart), Math.min(i.e, dayEnd)] as [number, number]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const [a, b] of iv) { if (merged.length && a <= merged[merged.length - 1][1]) merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], b); else merged.push([a, b]); }
    const gaps: { start: string; end: string; minutes: number; text: string }[] = [];
    let cur = dayStart;
    for (const [a, b] of [...merged, [dayEnd, dayEnd] as [number, number]]) {
      if (a - cur >= 30) gaps.push({ start: hh(cur), end: hh(a), minutes: a - cur, text: `${range(cur, a)} (${a - cur} min)` });
      cur = Math.max(cur, b);
    }

    // paw check from hourly forecast (today only, 6am-9pm)
    const H = weather?.hourly || {};
    const pave: { m: number; t: number }[] = [];
    (H.time || []).forEach((t: string, i: number) => {
      if (!String(t).startsWith(date)) return;
      const m = Number(t.slice(11, 13)) * 60;
      if (m < 6 * 60 || m > 21 * 60) return;
      const temp = Number(H.temperature_2m?.[i]), uv = Number(H.uv_index?.[i] ?? 0);
      if (Number.isFinite(temp)) pave.push({ m, t: Math.round(temp + 5 + uv * 5.5) });
    });
    const peak = pave.reduce((a, b) => (b.t > a.t ? b : a), { m: 0, t: -999 });
    const safe: string[] = [];
    let run: number | null = null;
    pave.forEach((p, i) => {
      const ok = p.t < 110;
      if (ok && run === null) run = p.m;
      const last = i === pave.length - 1;
      if ((!ok || last) && run !== null) { const endM = ok ? p.m + 60 : p.m; if (endM - run >= 60) safe.push(range(run, endM)); run = null; }
    });
    const hourly = pave.map((p) => `${at(p.m)} ${p.t}°`);

    // the next 7 days of personal and Fam events, masked the same way, for horizon and Sunday
    const dayLabel = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "numeric", day: "numeric" }).format(d).replace(",", "");
    const seenWeek = new Set<string>();
    const week: string[] = [];
    for (const list of [personal, fam]) for (const ev of (Array.isArray(list) ? list : [])) {
      const name = String(ev?.summary || "").trim();
      if (!name || skip.test(name)) continue;
      const isAll = !!(ev?.start?.date && !ev?.start?.dateTime);
      const st = new Date(isAll ? `${ev.start.date}T12:00:00-05:00` : ev.start.dateTime);
      const sp = parts(st);
      if (sp.date <= date) continue;
      const when = isAll ? "all day" : range(sp.min, parts(new Date(ev.end?.dateTime || ev.start.dateTime)).min);
      const key = `${sp.date}|${when}|${shown(name)}`;
      if (!seenWeek.has(key)) { seenWeek.add(key); week.push(`${sp.date}|${String(sp.min).padStart(4, "0")}|${dayLabel(st)} · ${when} · ${shown(name)}`); }
    }
    week.sort();
    // Birdie: check each scheduled walk against the hourly pavement estimate
    const paveAt = (m: number) => { const h = pave.find((p) => p.m === Math.floor(m / 60) * 60); return h ? h.t : null; };
    const walks = timelineItems.filter((i) => /birdie|walk/i.test(i.text) && !/\bmindful\b/i.test(i.text));
    const walkNotes = walks.map((w) => {
      const t = paveAt(w.s);
      if (t === null) return `${at(w.s)} walk`;
      if (t >= 125) return `${at(w.s)} walk hits about ${t}° pavement, so keep it to a quick grass potty break`;
      if (t >= 110) return `${at(w.s)} walk is caution territory (about ${t}°), short and shady on grass`;
      return `${at(w.s)} walk is paw-safe (about ${t}°)`;
    });
    const eveningSafe = safe.length ? safe[safe.length - 1] : "";
    const needEvening = walks.some((w) => { const t = paveAt(w.s); return t !== null && t >= 110; });
    const birdie = moveNote ? `🐕 Birdie · ${moveNote}` : off?.rest ? "🐕 Birdie · rest day: short, easy potty walks are plenty today" : adventure === "none" ? "🐕 Birdie · no open hour for a longer outing this morning, so fit one in where you can" : "";
    const forecastBody = [
      timeline.join("\n"),
      [...placed.map((p) => p.line), ...untimed, ...unplaced.map((u) => `🎯 No clean window today for ${u}, fit it where you can`), ...(skipped.length ? [`↷ Not attending ${skipped.join(", ")} · that time is open`] : [])].join("\n"),
      birdie,
    ].filter((x) => x.trim()).join("\n\n");
    // work load per day for the week agenda: meetings counted one by one, minutes counted as time covered (overlaps once)
    const workWeek: Record<string, { n: number; m: number; s: number; e: number; iv: [number, number][] }> = {};
    for (const bb of workList) {
      const s = parts(new Date(bb.start)), e = parts(new Date(bb.end));
      if (s.date < date) continue;
      if (off && s.date === date) continue; // off work today
      const end = e.date === s.date ? e.min : 24 * 60 - 1;
      if (s.date === date && lab[`${hh(s.min)}-${hh(end)}`]?.skip) continue;
      const w = workWeek[s.date] || (workWeek[s.date] = { n: 0, m: 0, s: s.min, e: end, iv: [] });
      w.n++; w.iv.push([s.min, end]); w.s = Math.min(w.s, s.min); w.e = Math.max(w.e, end);
    }
    for (const w of Object.values(workWeek)) {
      let cs = -1, ce = -1;
      for (const [a, b] of w.iv.sort((x, y) => x[0] - y[0])) { if (a > ce) { if (ce > cs) w.m += ce - cs; cs = a; ce = b; } else ce = Math.max(ce, b); }
      if (ce > cs) w.m += ce - cs;
    }
    const D = weather?.daily || {};
    const fmtSun = (s?: string) => { if (!s) return ""; const m = Number(s.slice(11, 13)) * 60 + Number(s.slice(14, 16)); return at(m); };
    const dayNote = !off ? "" : off.rest
      ? "REST DAY: Claire is off work today and taking it easy. Treat it as a gentle weekend: no work, no gym, no Birdie adventure, no mobility routine, and no errands pushed. Suggest nothing physical or effortful; rest is the plan. Keep the vibe soft and unhurried. Don't speculate about why she's resting."
      : `DAY OFF: Claire is off work today (${off.label}). Treat it exactly like a weekend: no work, no meetings, no gym.`;

    return json({
      weekday: DAYS[dow],
      weekend,
      off_day: off,
      day_note: dayNote,
      mobility_focus: off?.rest ? "none today (rest day)" : MOBILITY[dow],
      mobility: off?.rest ? { focus: "none today (rest day)", moves: [], minutes: 0 } : mobilityFor(MOBILITY[dow], date),
      skincare_tonight: SKINCARE[dow],
      timeline,
      open_gaps: gaps,
      prep_windows: prep,
      work_blocks_today: workKeys.length,
      work_minutes_today: (() => { let m = 0, cs = -1, ce = -1; for (const w of [...workKeys].sort((a, b) => a.s - b.s)) { if (w.s > ce) { if (ce > cs) m += ce - cs; cs = w.s; ce = w.e; } else ce = Math.max(ce, w.e); } return ce > cs ? m + ce - cs : m; })(),
      paw: pave.length ? { peak_temp: peak.t, peak_time: at(peak.m), status: peak.t >= 125 ? "unsafe midday" : peak.t >= 110 ? "caution midday" : "paw-safe all day", safe_windows: safe, hourly } : null,
      sunrise: fmtSun(D.sunrise?.[0]),
      sunset: fmtSun(D.sunset?.[0]),
      forecast_body: forecastBody,
      birdie_line: birdie,
      top3_placed: placed.map(({ start, end, title, line, guidance }: any) => ({ start, end, title, line, guidance: guidance || "" })),
      top3_unplaced: unplaced,
      top3_untimed: untimed,
      top3_slots: placed.map((p) => `${p.start}-${p.end}|${p.title}`).join("\n"),
      week_events: week.map((w) => w.split("|").slice(2).join("|")),
      mindful: mind,
      weekend_games: games,
      birdie_adventure: adventure,
      move,
      actions_text: move ? `walk|${move.id}|${move.orig_start}|${move.orig_end}|${move.start}|${move.end}|${move.line}` : "",
      sports_schedule_verified: sports,
      sports_check: sports?.check || "",
      work_week: Object.keys(workWeek).sort().map((d) => ({ date: d, blocks: workWeek[d].n, minutes: workWeek[d].m, span: range(workWeek[d].s, workWeek[d].e) })),
    });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
