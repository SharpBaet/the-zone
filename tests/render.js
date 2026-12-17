// Renders the Zone view set with made-up data and no network.
// usage: node tests/render.js <index.html> <out dir> <views.json> <fixtures dir> [concurrency]
// Writes <out>/<view id>.png and <out>/results.json (page errors, console errors, failed clicks).
const {chromium} = require('playwright'); const fs = require('fs'); const path = require('path');
const [,, html, out, viewsFile, fixDir, conc = '6'] = process.argv;
const views = JSON.parse(fs.readFileSync(viewsFile)); fs.mkdirSync(out, {recursive: true});
const src = fs.readFileSync(html, 'utf8');
const dir = path.dirname(path.resolve(html));
// Victoria's layout: the same page with the default person switched (written next to the page so art/ paths work).
const files = {claire: path.resolve(html), victoria: path.join(dir, '_zcheck_victoria_' + process.pid + '.html')};
const VIC_FROM = 'person:"claire",name:"Claire"}';
fs.writeFileSync(files.victoria, src.split(VIC_FROM).join('person:"victoria",name:"Victoria"}'));
const caches = {};
const cacheFor = d => caches[d] || (caches[d] = JSON.parse(fs.readFileSync(path.join(fixDir, `cache-${d}.json`))));
const results = {}; if (!src.includes(VIC_FROM)) results._warning = 'Victoria switch string not found; victoria views show Claire';

async function one(browser, v) {
  const cache = cacheFor(v.data); const r = {page: [], console: [], click: []};
  const ctx = await browser.newContext({viewport: {width: v.w, height: v.h}, deviceScaleFactor: 1, timezoneId: 'America/Chicago', reducedMotion: 'reduce'});
  const p = await ctx.newPage();
  p.on('pageerror', e => r.page.push(String(e).split('\n')[0]));
  p.on('console', m => { if (m.type() === 'error') r.console.push(m.text().split('\n')[0].slice(0, 300)); });
  await p.exposeFunction('__ask', k => cache[k] || (k.includes('notion-fetch') ? cache.__default : null));
  const T = `${v.date}T${v.time}:00-06:00`;
  await p.addInitScript(({T}) => {
    const t0 = new Date(T).getTime(), real = Date.now(), D = Date;
    class FD extends D { constructor(...a) { if (a.length) super(...a); else super(t0 + (D.now() - real)); } static now() { return t0 + (D.now() - real); } }
    window.Date = FD; Math.random = (() => { let s = 42; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
    const call = async (srv, tool, args) => { const k = srv + '|' + tool + '|' + (args.id || args.query || JSON.stringify(args)); const res = await window.__ask(k);
      if (res == null) { if (tool === 'execute_sql') return {payload: []}; throw new Error('nocache ' + k); } return {payload: res}; };
    const ns = {callTool: call, watchTool: (s, t, a, cb) => { call(s, t, a).then(x => cb({type: 'data', result: x})).catch(e => cb({type: 'error', error: {code: 'x', message: String(e)}})); return () => {}; }};
    window.claude = {use: async () => ns};
  }, {T});
  await p.route('**/*', rt => { const u = rt.request().url(); if (u.startsWith('file:')) return rt.continue(); return rt.abort(); });
  try {
    await p.goto('file://' + files[v.who] + (process.env.QUERY || '')); await p.waitForTimeout(5000);
    await p.evaluate(() => window.dispatchEvent(new Event('resize'))); await p.waitForTimeout(1000);
    for (const s of (v.click || '').split('||').filter(Boolean)) {
      // a leading ? marks an optional click: skipped when the switches under test hide its target (the staff switch removes the phone Today tabs)
      if (s[0] === '?') { const q = s.slice(1); if (!(await p.locator(q).first().isVisible().catch(() => false))) continue; try { await p.click(q, {timeout: 3000}); } catch (e) { r.click.push(q + ': ' + e.message.split('\n')[0]); } continue; }
      try { await p.click(s, {timeout: 3000}); } catch (e) { r.click.push(s + ': ' + e.message.split('\n')[0]); }
      await p.waitForTimeout(1500);
    }
    await p.addStyleTag({content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}'});
    await p.waitForTimeout(300);
    await p.screenshot({path: path.join(out, v.id + '.png')});
  } catch (e) { r.page.push('render failed: ' + e.message.split('\n')[0]); }
  await ctx.close(); results[v.id] = r;
}
(async () => {
  const browser = await chromium.launch(); const q = [...views]; const t = Date.now();
  await Promise.all(Array.from({length: +conc}, async () => { while (q.length) await one(browser, q.shift()); }));
  await browser.close(); fs.rmSync(files.victoria, {force: true});
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 1));
  console.log(`rendered ${views.length} views in ${Math.round((Date.now() - t) / 1000)}s`);
})();
