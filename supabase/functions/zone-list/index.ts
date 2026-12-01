// zone-list: lists what's due today, and passes Claire's Top 3 through exactly as she picked it. No AI.
// POST { date: "YYYY-MM-DD", top3: "1. ...\n2. ...", rows: [Notion API page objects from the Zone List database] }
// v11 (Nov 2, the task model): Private items never reach the brief or the radio. They stay out of the due-today reminders and the
// candidate count, and a picked Top 3 line that names a Private item is passed through as "a private task" (the app still shows
// the real name). Also returns sizes: "name → est min, Energy" lines for the picked, non-private items, for the planner.
// v2 (Oct 9): items handed to Alice (Owner = Alice) stay out of Claire's day unless Alice set them to Needs Claire.
// v3 (Oct 16): the task model (carry unfinished Focus items first, then fill blank spots from the list).
// v8 (Oct 20): one picking flow. Picking is the only way something reaches her day: no carrying over and no filling blank
// spots. Unfinished items stay on the List; she picks them again on Ahead (Get tomorrow ready) or at the 4pm close-out.
// Output shape unchanged (filled and carried are always empty; candidates still counts what she could pick).
// v9 (Oct 22, List v2): items snoozed past today (Snooze Until > date) or waiting on someone (Waiting On set) stay out of
// the due-today reminders and the candidate count.
function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }
const text = (p: any) => (p?.title || p?.rich_text || []).map((t: any) => t?.plain_text || "").join("").trim();
export function fill(date: string, top3: unknown, rows: unknown) {
  const lines = String(top3 || "").split(/\n+/).map((l) => l.replace(/^\s*(\d+[.)]|[-•*])\s*/, "").trim()).filter((l) => l && l.toLowerCase() !== "none");
  const all = (Array.isArray(rows) ? rows : []).map((r: any) => {
    const p = r?.properties || {};
    return { name: text(p.Name), kind: p.Kind?.select?.name || "To-do", status: p.Status?.select?.name || "Open", due: String(p.Due?.date?.start || "").slice(0, 10),
      owner: p.Owner?.select?.name || "", astat: p["Alice Status"]?.select?.name || "",
      snooze: String(p["Snooze Until"]?.date?.start || "").slice(0, 10), waiting: text(p["Waiting On"]),
      priv: !!p.Private?.checkbox, est: Number(p.Estimate?.number || 0), energy: p.Energy?.select?.name || "" };
  });
  const match = (a: string, b: string) => { a = a.toLowerCase(); b = b.toLowerCase(); return a === b || a.includes(b) || b.includes(a); };
  const clean = (l: string) => l.replace(/★/g, "").replace(/\s*!{2,}\s*$/, "").trim();
  const privates = all.filter((it) => it.priv && it.name);
  const safeLines = lines.map((l) => privates.some((it) => match(clean(l), it.name)) ? "a private task" : l);
  const items = all.filter((it) => it.name && !it.priv && it.status === "Open" && (it.kind === "To-do" || it.kind === "Reminder") && (it.owner !== "Alice" || it.astat === "Needs Claire")
    && !(it.snooze && it.snooze > date) && !it.waiting);
  const ex = lines.map((l) => clean(l).toLowerCase());
  const cands = items.filter((it) => !ex.some((e) => e.includes(it.name.toLowerCase()) || it.name.toLowerCase().includes(e)));
  const due = items.filter((it) => it.due && it.due <= date).map((it) => `${it.owner === "Alice" ? "Alice needs your input: " : ""}${it.kind === "Reminder" ? "Reminder" : "To-do"}: ${it.name}${it.due < date ? ` (overdue since ${it.due})` : " (due today)"}`);
  const sizes = lines.map((l) => all.find((it) => !it.priv && it.name && match(clean(l), it.name))).filter((it) => it && (it.est || it.energy)).map((it: any) => `${it.name} → ${it.est ? it.est + " min" : "no estimate"}${it.energy ? ", " + it.energy : ""}`);
  return { top3: safeLines.length ? safeLines.map((x, i) => `${i + 1}. ${x}`).join("\n") : "none", filled: [], carried: [], open_spots: Math.max(0, 3 - lines.length), reminders: due.length ? due.join("\n") : "none", candidates: cands.length, sizes: sizes.length ? sizes.join("\n") : "none", private_hidden: privates.length };
}
if (import.meta.main) Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    const { date, top3, rows } = await req.json();
    return json(fill(date, top3, rows));
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
