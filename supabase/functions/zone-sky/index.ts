import * as A from "npm:astronomy-engine@2.1.19";
import { skyNotes } from "./sky.ts";
// zone-sky v1 (Oct 10): today's sky notes for The Zone's morning brief, computed instead of researched.
// Replaces the Haiku sky researcher (2 web searches/day). POST or GET with optional {"date":"YYYY-MM-DD"} (defaults to now).
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
Deno.serve(async (req) => {
  try {
    let when = new Date();
    if (req.method === "POST") { try { const b = await req.json(); if (b?.date && /^\d{4}-\d{2}-\d{2}$/.test(b.date)) when = new Date(b.date + "T11:00:00Z"); } catch { /* no body */ } }
    const out = skyNotes(A, when);
    return json({ ok: true, ...out });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e), text: "none", moon_phase: "" }, 500); }
});
