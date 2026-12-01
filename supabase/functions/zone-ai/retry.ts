// zone-ai retry core (v3, Nov 13). No Deno or network in here, so it can be tested offline.
// A try that fails in a way worth retrying (the AI service unavailable, overloaded or rate-limited, a network error, an error
// page that is not JSON) is retried after 3s, 8s, 15s, 25s and 40s: six tries over about a minute and a half, never more.
// It stops early when the time left (this worker's own wall clock, or the caller's budget_ms, whichever ends first) could not
// hold the wait plus one typical call for this prompt, or when the caller has hung up.
export const WAITS = [3000, 8000, 15000, 25000, 40000];
export type Try = { ok: boolean; status: number; d: any; retryable: boolean; err: string; retryAfter: number; logged?: boolean };
export type Clock = { now: () => number; sleep: (ms: number) => Promise<void> };
export type State = { tries: number; waited: number; gaveUp: string };
export async function withRetry(once: () => Promise<Try>, o: { end: number; typical: () => Promise<number>; aborted: () => boolean; onFail: (t: Try) => Promise<void>; clock: Clock; st: State }): Promise<Try> {
  let reserve = -1;
  for (;;) {
    o.st.tries++;
    const a = await once();
    if (a.ok) return a;
    if (!a.retryable) { o.st.gaveUp = "not retryable"; return a; }
    await o.onFail(a);
    if (o.st.tries > WAITS.length) { o.st.gaveUp = "tries"; return a; }
    if (o.aborted()) { o.st.gaveUp = "caller gone"; return a; }
    if (reserve < 0) reserve = await o.typical();
    const room = o.end - o.clock.now() - reserve; // how long we can wait and still fit one typical call
    if (room < 1500) { o.st.gaveUp = "time"; return a; }
    const wait = Math.min(Math.max(WAITS[o.st.tries - 1], a.retryAfter), room);
    await o.clock.sleep(wait); o.st.waited += wait;
  }
}
const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 529]);
// turns one HTTP answer (or a thrown fetch) into a Try
export function classify(status: number, raw: string, retryAfterHeader: string | null, thrown?: unknown): Try {
  if (thrown !== undefined) return { ok: false, status: 0, d: null, retryable: true, err: `network error: ${String((thrown as Error)?.message || thrown).slice(0, 200)}`, retryAfter: 0 };
  let d: any = null; try { d = JSON.parse(raw); } catch { d = null; }
  if (d === null || typeof d !== "object") d = null;
  const good = status >= 200 && status < 300;
  if (good && d && d.type !== "error") return { ok: true, status, d, retryable: false, err: "", retryAfter: 0 };
  const type = String(d?.error?.type || "");
  const err = d?.error?.message ? String(d.error.message) : d ? `api ${status}` : `api ${status}, not JSON: ${String(raw).replace(/\s+/g, " ").slice(0, 140)}`;
  const retryable = RETRY_STATUS.has(status) || status >= 500 || /overloaded_error|rate_limit_error|api_error|timeout_error/.test(type) || (good && !d);
  const ra = Number(retryAfterHeader); const retryAfter = Number.isFinite(ra) && ra > 0 ? Math.min(60000, Math.round(ra * 1000)) : 0;
  return { ok: false, status, d, retryable, err, retryAfter };
}
