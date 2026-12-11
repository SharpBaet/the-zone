// Parses every inline <script> in a page; exits 1 on a syntax error (like a // comment eating a minified line).
const fs = require('fs'); const vm = require('vm');
const src = fs.readFileSync(process.argv[2], 'utf8'); let n = 0, bad = 0;
for (const m of src.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
  const attrs = m[1] || ''; if (/type=["']?(application\/ld\+json|text\/template|module)/i.test(attrs) || /\ssrc=/i.test(attrs)) continue;
  n++; try { new vm.Script(m[2], {filename: 'script' + n}); } catch (e) { bad++; console.log(`script ${n}: ${e.name}: ${e.message}`); }
}
console.log(`${process.argv[2]}: ${n} inline scripts, ${bad} with syntax errors`); process.exit(bad ? 1 : 0);
