// zone-usfeed v2 (Oct 31: also returns tonight's serial reading for the Us tab — the section the evening episode reads, or will read tonight;
// v1 Oct 31): the latest Zone Radio · Us episodes for the app's player, only for a signed-in person in zone_people.
// The Us feed's folder name is secret and the app's code is public (GitHub Pages), so the app asks here instead of knowing it.
//   POST (Bearer = the person's Supabase session) {}  -> { ok, feed, episodes: [...], reading: { series, n, of, title, body, source } | null }
import { createClient } from "npm:@supabase/supabase-js@2";
const US_FEED = "REDACTED_US_FEED_FOLDER"; // secret; never in Notion, the Build Log or the app
const SERIES = "prophet";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const todayCT = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim(); if (!token) return json({ error: "not signed in" }, 401);
    const { data } = await sb.auth.getUser(token); const email = String(data?.user?.email || "").toLowerCase(); if (!email) return json({ error: "not signed in" }, 401);
    const { data: p } = await sb.from("zone_people").select("person").eq("email", email).maybeSingle(); if (!p?.person && email !== "REDACTED_CLAIRE_EMAIL") return json({ error: "not allowed" }, 403);
    const base = `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/zone-radio/${US_FEED}`;
    const { data: idx } = await sb.storage.from("zone-radio").download(`${US_FEED}/episodes.json`);
    let eps: any[] = []; try { eps = JSON.parse(await idx!.text()); } catch { eps = []; }
    const episodes = eps.slice(0, 3).map((e) => ({ date: e.date, title: e.title, summary: e.summary, seconds: e.seconds, published: e.published, url: `${base}/episodes/${e.date}.mp3${e.rev ? `?r=${e.rev}` : ""}`, chapters: e.chapters || [] }));
    // v2: tonight's reading — today's logged section if the episode already read it, otherwise the next one
    let reading: any = null;
    try {
      const T = todayCT();
      const { data: tot } = await sb.from("zone_us_series").select("n").eq("series", SERIES).order("n", { ascending: false }).limit(1); const N = tot?.[0]?.n || 0;
      const { data: last } = await sb.from("zone_us_series_log").select("date,n").eq("series", SERIES).order("date", { ascending: false }).limit(1);
      let n = 1; if (last?.[0]) n = last[0].date === T ? last[0].n : last[0].n + 1; if (N && n > N) n = N;
      const { data: r } = await sb.from("zone_us_series").select("n,title,body,source").eq("series", SERIES).eq("n", n).maybeSingle();
      if (r) reading = { series: SERIES, book: "The Prophet", n: r.n, of: N, title: r.title, body: r.body, source: r.source, aired: !!(last?.[0] && last[0].date === T) };
    } catch { reading = null; }
    return json({ ok: true, feed: `${base}/feed.xml`, episodes, reading });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
