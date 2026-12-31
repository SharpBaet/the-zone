// Layout check: after anything changes, the page must look like the same page opened fresh.
// usage: node tests/layout.js <index.html> <fixtures dir> <switches, comma separated> <report.md to append to> [concurrency]
// The screenshots in render.js only see a page that was just opened. This one resizes the window, presses something, sends in a
// switch that turned on since the last visit, and turns each switch off by itself. It compares where every card sits, not how it looks.
// Exits 1 when a card is missing, moved, sticking out or on top of another one.
const {chromium} = require('playwright'); const fs = require('fs'); const path = require('path');
const [,, html, fixDir, sw = '', report, conc = '6'] = process.argv;
const ALL = sw.split(',').filter(Boolean), PAGE = 'file://' + path.resolve(html), H = 900;
const SW_PAGE = '433ef44532cf8169b4b6db11d254f8f2'; // Zone Settings, "Switches"
const DAYS = {wk: {date: '2026-12-10', data: '2026-12-10', time: '10:30'}, sat: {date: '2026-12-12', data: '2026-12-12', time: '10:30'}, night: {date: '2026-12-10', data: '2026-12-10', time: '21:30'}, late: {date: '2026-12-10', data: '2026-12-10', time: '17:06'}};
const caches = {}; const cacheFor = d => caches[d] || (caches[d] = JSON.parse(fs.readFileSync(path.join(fixDir, `cache-${d}.json`))));

// where everything sits: runs in the page
const measure = () => {
  const seen = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const out = {boxes: {}, bad: []}; const count = {};
  for (const e of document.querySelectorAll('header,header .mark,#zlHead,nav,#main,#znD2 .znd-col,#znD2 .znd-slot,#znDeskPanel,#znToday > *')) {
    if (!seen(e)) continue; const r = e.getBoundingClientRect(); let k = e.id || e.dataset.slot || e.dataset.col || String(e.className).split(' ').slice(0, 2).join('.') || e.tagName; count[k] = (count[k] || 0) + 1; if (count[k] > 1) k += '#' + count[k];
    out.boxes[k] = [r.x, r.y + scrollY, r.width, r.height].map(Math.round); }
  if (document.documentElement.scrollWidth > innerWidth + 1) out.bad.push(`the page is ${document.documentElement.scrollWidth}px wide in a ${innerWidth}px window`);
  const slots = [...document.querySelectorAll('#znD2 .znd-slot')].filter(seen), box = e => e.getBoundingClientRect();
  slots.forEach((a, i) => slots.slice(i + 1).forEach(b => { const p = box(a), q = box(b); if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 3 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 3) out.bad.push(`${a.dataset.slot} is on top of ${b.dataset.slot}`); }));
  const all = root => [...root.querySelectorAll('*')].flatMap(e => e.shadowRoot ? [e, ...all(e.shadowRoot)] : [e]);
  const cut = (e, stop) => { for (let c = e.parentNode; c && c !== stop; c = c.parentNode || c.host) { if (c.host) { c = c.host; if (c === stop) return false; } if (c.nodeType === 1 && /hidden|auto|scroll|clip/.test(getComputedStyle(c).overflowX)) return true; } return false; };
  for (const s of slots) { const r = box(s); const e = all(s).find(x => { const q = box(x); return q.width > 2 && q.height > 2 && (q.right > r.right + 16 || q.left < r.left - 16) && seen(x) && !cut(x, s); }); if (e) out.bad.push(`something sticks out of ${s.dataset.slot} (${e.tagName.toLowerCase()} ${String(e.className.baseVal ?? e.className).slice(0, 40)})`); }
  return out; };
const diff = (want, got) => { const d = []; for (const k of new Set([...Object.keys(want.boxes), ...Object.keys(got.boxes)])) { const a = want.boxes[k], b = got.boxes[k];
  if (!a) d.push(`${k} should not be there`); else if (!b) d.push(`${k} is missing`); else if (a.some((x, i) => Math.abs(x - b[i]) > 2)) d.push(`${k} is at ${b.join(',')} instead of ${a.join(',')}`); } return d.sort((x, y) => /missing|not be/.test(y) - /missing|not be/.test(x)); };

let browser; const problems = []; let looks = 0;
async function open(w, day, on, cached) { // cached: the switches this device remembers; the full list arrives a moment later
  const D = DAYS[day], cache = cacheFor(D.data); const ctx = await browser.newContext({viewport: {width: w, height: H}, timezoneId: 'America/Chicago', reducedMotion: 'reduce'}); const p = await ctx.newPage();
  await p.exposeFunction('__ask', async k => { if (k.includes(SW_PAGE)) { await new Promise(r => setTimeout(r, 2500)); return {text: '<properties>\n' + JSON.stringify({Value: on.map(x => `${x} | on | on | 2099-01-01 | test`).join('\n')}) + '\n</properties>'}; } return cache[k] || (k.includes('notion-fetch') ? cache.__default : null); });
  await p.addInitScript(({T, date, seed}) => { const t0 = new Date(T).getTime(), real = Date.now(), D = Date;
    class FD extends D { constructor(...a) { if (a.length) super(...a); else super(t0 + (D.now() - real)); } static now() { return t0 + (D.now() - real); } } window.Date = FD;
    localStorage.setItem('zone:switches', seed); localStorage.setItem('zn-meet', JSON.stringify({d: date, at: 1, size: 'mid', auto: 'mid', ans: 'ok'}));
    const call = async (srv, tool, args) => { const k = srv + '|' + tool + '|' + (args.id || args.query || JSON.stringify(args)); const res = await window.__ask(k); if (res == null) { if (tool === 'execute_sql') return {payload: []}; throw new Error('nocache ' + k); } return {payload: res}; };
    window.claude = {use: async () => ({callTool: call, watchTool: (s, t, a, cb) => { call(s, t, a).then(x => cb({type: 'data', result: x})).catch(e => cb({type: 'error', error: {code: 'x', message: String(e)}})); return () => {}; }})};
  }, {T: `${D.date}T${D.time}:00-06:00`, date: D.date, seed: JSON.stringify(Object.fromEntries((cached || on).map(x => [x, {claire: true, victoria: true}])))});
  await p.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort()); await p.goto(PAGE); await p.waitForTimeout(6000); return p; }
const baseline = {}; const fresh = (w, day, on) => { const k = [w, day, on].join('|'); return baseline[k] || (baseline[k] = (async () => { const p = await open(w, day, on); const m = await p.evaluate(measure); await p.context().close(); return m; })()); };
const look = (name, lines) => { looks++; if (lines.length) problems.push(`${name}: ${lines.slice(0, 3).join('; ')}${lines.length > 3 ? ` (and ${lines.length - 3} more)` : ''}`); };
const press = p => p.evaluate(() => { const all = r => [...r.querySelectorAll('*')].flatMap(e => e.shadowRoot ? [e, ...all(e.shadowRoot)] : [e]); const b = all(document).find(e => e.tagName === 'BUTTON' && e.offsetWidth && /^(Start with me|Start)$/.test(e.textContent.trim())); if (b) b.click(); return !!b; });
// compare, and give a slow machine up to 8 more seconds to finish drawing (Dec 31: GitHub measured halfway through a redraw). A layout that stays wrong still fails.
async function settle(p, cmp) { const t = Date.now(); for (;;) { const d = cmp(await p.evaluate(measure)); if (!d.length || Date.now() - t > 8000) return d; await p.waitForTimeout(250); } }
async function resize(day, on, widths, name) { const p = await open(widths[0], day, on); let was = widths[0];
  for (const w of widths.slice(1)) { await p.setViewportSize({width: w, height: H}); await p.waitForTimeout(800); look(`${name}, window ${was} to ${w} wide`, await (async want => settle(p, m => diff(want, m)))(await fresh(w, day, on))); was = w; } await p.context().close(); }
async function redraw(day, on, name) { const p = await open(1370, day, on); look(`${name}, opened`, (await p.evaluate(measure)).bad); const hit = await press(p); await p.evaluate(() => document.getElementById('znToday').append(document.createElement('i'))); await p.waitForTimeout(900);
  const a = await p.evaluate(measure); const can = await p.evaluate(() => { if (!window.__znRedraw) return false; window.__znRedraw(); return true; }); await p.waitForTimeout(900); look(`${name}, after ${hit ? 'pressing Start' : 'a small update'}`, can ? await settle(p, m => diff(m, a)) : ['window.__znRedraw is gone; this check needs it']); await p.context().close(); }
// scroll down the page: no column may scroll out of sight while the others go on (Dec 31: late in the day two of the three ended a full screen early)
async function scroll(day, w, h, on, name) { const p = await open(w, day, on); await p.setViewportSize({width: w, height: h}); await p.waitForTimeout(700);
  const bad = await p.evaluate(async () => { const out = []; const root = document.querySelector('#znD2.zl-desk .znd-cols'); if (!root) return ['the three columns are not there']; const head = 70;
    for (let y = 0; y <= document.documentElement.scrollHeight - innerHeight; y += 100) { scrollTo(0, y); await new Promise(r => requestAnimationFrame(() => setTimeout(r, 30))); const R = root.getBoundingClientRect(), end = Math.min(innerHeight, R.bottom), room = end - Math.max(head, R.top); if (room < 250) continue;
      for (const c of root.querySelectorAll('.znd-col')) { const r = c.getBoundingClientRect(); if (r.height < 1) continue; const seen = Math.min(end, r.bottom) - Math.max(head, r.top); if (seen < Math.min(150, r.height - 40)) out.push(`column ${c.dataset.col} is out of sight ${y}px down the page, with ${Math.round(room)}px of the others showing`); } }
    scrollTo(0, 0); return out; }); look(`${name}, scrolling at ${w} by ${h}`, bad); await p.context().close(); }
async function arrive(day, n) { const cached = ALL.slice(0, ALL.length - n); const p = await open(1370, day, ALL, cached); await p.waitForTimeout(1500); look(`${day}, ${n === ALL.length ? 'no switches remembered' : ALL.slice(-n).join(' and ') + ' turned on since the last visit'}`, await (async want => settle(p, m => diff(want, m)))(await fresh(1370, day, ALL))); await p.context().close(); }

(async () => { browser = await chromium.launch(); const t = Date.now(); const jobs = [];
  for (const day of ['wk', 'sat', 'night']) { jobs.push(() => resize(day, ALL, [1370, 1240, 1100, 800, 1100, 1370], day), () => resize(day, ALL, [800, 1370, 1440], day), () => redraw(day, ALL, day)); for (const n of new Set([1, 2, 4, ALL.length])) if (n && n <= ALL.length) jobs.push(() => arrive(day, n)); }
  if (['todaylist', 'staffmeet', 'halves', 'deskcalm'].every(x => ALL.includes(x))) for (const day of ['wk', 'sat', 'late']) for (const [w, h] of [[1309, 751], [1440, 900]]) jobs.push(() => scroll(day, w, h, ALL, day));
  jobs.push(() => resize('wk', [], [1370, 800, 1370], 'no switches on'), () => redraw('wk', [], 'no switches on'));
  for (const s of ALL) jobs.push(() => redraw('wk', ALL.filter(x => x !== s), `without ${s}`), () => resize('wk', ALL.filter(x => x !== s), [1370, 800, 1370], `without ${s}`));
  await Promise.all(Array.from({length: +conc}, async () => { while (jobs.length) { const j = jobs.shift(); try { await j(); } catch (e) { problems.push('did not finish: ' + e.message.split('\n')[0]); } } })); await browser.close();
  const md = `\n---\n### Layout after a change: ${problems.length ? '**failed**' : 'passed'}\n\n${looks} looks at Today after resizing, a press, a switch arriving, scrolling down, and with each switch off by itself. Each must match the same page opened fresh. **${problems.length} did not.**\n${problems.map(x => '- ' + x).join('\n')}\n`;
  if (report) fs.appendFileSync(report, md); console.log(md, `${Math.round((Date.now() - t) / 1000)}s`); process.exit(problems.length ? 1 : 0); })();
