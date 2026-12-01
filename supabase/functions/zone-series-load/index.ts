// zone-series-load v1 (Oct 31): loads a public-domain text into zone_us_series for the Us episode's nightly reading. One-time, by hand.
//   POST (x-zone-key) { series: "prophet" }  -> fetches Kahlil Gibran, The Prophet (1923; Project Gutenberg #58585, public domain in the US),
//   splits it into its 28 sections (The Coming of the Ship, On Love … On Death, The Farewell), reflows the hard-wrapped lines, keeps stanza breaks,
//   and splits any section over ~650 words into near-equal parts at paragraph breaks (about four minutes read aloud each).
import { createClient } from "npm:@supabase/supabase-js@2";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const words = (s: string) => (s.match(/\S+/g) || []).length;
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: k } = await sb.from("zone_config").select("value").eq("key", "zone_job_key").maybeSingle();
    if (!k?.value || req.headers.get("x-zone-key") !== k.value) return json({ error: "not allowed" }, 401);
    const body: any = await req.json().catch(() => ({})); if ((body.series || "prophet") !== "prophet") return json({ error: "only prophet for now" }, 400);
    const raw = await (await fetch("https://www.gutenberg.org/files/58585/58585-0.txt")).text();
    let t = raw.replace(/\r/g, "");
    const a = t.indexOf("Almustafa, the chosen"), z = t.indexOf("*** END OF THE PROJECT GUTENBERG"); if (a < 0 || z < 0) throw new Error("unexpected text layout");
    t = t.slice(a, z).replace(/^\[Illustration:[^\]]*\]\s*$/gm, "");
    const parts = t.split(/\*{5}\s+\*{5}/).map((p) => p.trim()).filter(Boolean);
    // the last part holds On Death and The Farewell
    const last = parts.pop()!; const cut = last.indexOf("And now it was evening."); if (cut < 0) throw new Error("no farewell marker");
    parts.push(last.slice(0, cut).trim(), last.slice(cut).trim());
    const reflow = (s: string) => s.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => p === "*****" ? "" : p.replace(/\s*\n\s*/g, " ")).join("\n\n").replace(/\n{3,}/g, "\n\n").replace(/_/g, "").trim();
    const sections = parts.map((p, i) => {
      let title = i === 0 ? "The Coming of the Ship" : i === parts.length - 1 ? "The Farewell" : "";
      if (!title) { const m = p.match(/_([^_]+)_/); title = m ? "On " + m[1].replace(/\s+/g, " ").trim() : `Part ${i + 1}`; }
      return { title, text: reflow(p) };
    });
    const rows: any[] = []; let n = 0;
    for (const s of sections) {
      const w = words(s.text);
      if (w <= 650) { rows.push({ series: "prophet", n: ++n, title: s.title, body: s.text, words: w, source: "Kahlil Gibran, The Prophet (1923), Project Gutenberg #58585" }); continue; }
      const paras = s.text.split(/\n\n/); const k2 = Math.ceil(w / 600); const target = w / k2; const chunks: string[][] = [[]]; let acc = 0;
      for (const p of paras) { if (acc >= target && chunks.length < k2) { chunks.push([]); acc = 0; } chunks[chunks.length - 1].push(p); acc += words(p); }
      chunks.forEach((c, j) => rows.push({ series: "prophet", n: ++n, title: `${s.title} (${j + 1} of ${chunks.length})`, body: c.join("\n\n"), words: words(c.join(" ")), source: "Kahlil Gibran, The Prophet (1923), Project Gutenberg #58585" }));
    }
    await sb.from("zone_us_series").delete().eq("series", "prophet");
    const { error } = await sb.from("zone_us_series").insert(rows); if (error) throw new Error(error.message);
    return json({ ok: true, sections: sections.length, nights: rows.length, list: rows.map((r) => `${r.n}. ${r.title} (${r.words})`) });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
