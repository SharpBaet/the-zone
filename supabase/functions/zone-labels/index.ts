// zone-labels v3 (Oct 23): no more guessing. Since Oct 22 the morning brief reads her Procore calendar with real meeting
// names, so pre-filling tomorrow's blocks from past labels at the same time slot only produced wrong names (Oct 22: two
// one-off meeting names reused on the wrong day). Labels she typed herself are passed through untouched; nothing is auto-filled.
// Same input and output shape as v2, so the 4pm Day Wrap needs no change (auto is always empty, filled is always 0).
// POST { date: "YYYY-MM-DD" (tomorrow), work, existing: <Block Labels text already on today's row>, history }
// -> { ok, date, blocks, filled: 0, unlabeled, auto: "", labels: her own lines }
const TZ = "America/Chicago";
const HM = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
type Block = { start: string; end: string };
function workBlocks(raw: unknown): Block[] {
  let j: any = raw;
  if (typeof raw === "string") { const t = raw.trim(); if (!t || /^none$/i.test(t)) return []; try { j = JSON.parse(t); } catch { return []; } }
  let list: Block[] = [];
  if (Array.isArray(j)) list = j.filter((ev: any) => ev && ev.status !== "cancelled" && ev.transparency !== "transparent" && ev.start?.dateTime && ev.end?.dateTime).map((ev: any) => ({ start: ev.start.dateTime, end: ev.end.dateTime }));
  else if (j && typeof j === "object") list = ((Object.values(j)[0] as any) || {}).busy || [];
  return list;
}
const keyOf = (b: Block) => `${HM.format(new Date(b.start))}-${HM.format(new Date(b.end))}`;
Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return json({ ok: true, about: "POST { date, work, existing, history }" });
    const b = await req.json().catch(() => ({}));
    const date = String(b.date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: "date must be YYYY-MM-DD" }, 400);
    const keys = [...new Set(workBlocks(b.work).map(keyOf))];
    const mine = String(b.existing || "").split(/\n+/).map((s) => s.trim()).filter(Boolean);
    const labeled = new Set(mine.map((l) => (l.match(/^(\d{2}:\d{2}-\d{2}:\d{2})/) || [])[1]).filter(Boolean));
    return json({ ok: true, date, blocks: keys.length, filled: 0, unlabeled: keys.filter((k) => !labeled.has(k)).length, learned_from_days: 0, auto: "", labels: mine.join("\n") });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message || e) }, 500);
  }
});
