// @ts-nocheck
// Zone Radio sound kit v2 (Oct 10): 80s FM electric-piano sting, longer curved fade on the intro.
// Zone Radio sound kit: an original intro theme, a transition sting, and an outro, synthesized in code (no samples, no licensing).
// renderKit(lame) -> { intro, sting, outro } as MP3 bytes (24 kHz mono, matching the voice track so they stitch cleanly).
const SR = 24000;
const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);
const N = { C3: 48, D3: 50, F2: 41, A2: 45, G2: 43, C4: 60, D4: 62, E4: 64, F4: 65, G4: 67, A4: 69, B4: 71, C5: 72, D5: 74, E5: 76, G5: 79, A5: 81, C6: 84 };
function buf(sec) { return new Float32Array(Math.ceil(sec * SR)); }
// a soft electric-piano voice: a few sine partials with a quick attack, gentle decay, and a slow tremolo
function keys(out, at, note, dur, amp) {
  const f = midi(note), s0 = Math.floor(at * SR), n = Math.floor((dur + 0.8) * SR);
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    const t = i / SR, env = Math.min(1, t / 0.008) * Math.exp(-t * (t < dur ? 2.2 : 6));
    const v = Math.sin(2 * Math.PI * f * t) + 0.28 * Math.sin(2 * Math.PI * 2 * f * t) * Math.exp(-t * 4) + 0.08 * Math.sin(2 * Math.PI * 3 * f * t) * Math.exp(-t * 7);
    out[s0 + i] += amp * env * v * (1 + 0.06 * Math.sin(2 * Math.PI * 4.5 * t));
  }
}
function pluck(out, at, note, amp) {
  const f = midi(note), s0 = Math.floor(at * SR), n = Math.floor(0.9 * SR);
  for (let i = 0; i < n && s0 + i < out.length; i++) { const t = i / SR, env = Math.min(1, t / 0.003) * Math.exp(-t * 5.5);
    out[s0 + i] += amp * env * (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(2 * Math.PI * 2 * f * t) * Math.exp(-t * 9)); }
}
function bass(out, at, note, dur, amp) {
  const f = midi(note), s0 = Math.floor(at * SR), n = Math.floor((dur + 0.3) * SR);
  for (let i = 0; i < n && s0 + i < out.length; i++) { const t = i / SR, env = Math.min(1, t / 0.01) * Math.exp(-t * 1.8) * (t > dur ? Math.exp(-(t - dur) * 12) : 1);
    out[s0 + i] += amp * env * (Math.sin(2 * Math.PI * f * t) + 0.15 * Math.sin(2 * Math.PI * 2 * f * t)); }
}
function kick(out, at, amp) {
  const s0 = Math.floor(at * SR), n = Math.floor(0.25 * SR); let ph = 0;
  for (let i = 0; i < n && s0 + i < out.length; i++) { const t = i / SR, f = 50 + 70 * Math.exp(-t * 30); ph += 2 * Math.PI * f / SR; out[s0 + i] += amp * Math.exp(-t * 14) * Math.sin(ph); }
}
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
function hat(out, at, amp) {
  const s0 = Math.floor(at * SR), n = Math.floor(0.05 * SR); let prev = 0;
  for (let i = 0; i < n && s0 + i < out.length; i++) { const t = i / SR, w = rnd(), hp = w - prev; prev = w; out[s0 + i] += amp * Math.exp(-t * 70) * hp; }
}
// the 80s FM electric piano (DX7-style): a sine carrier phase-modulated by a sine at the same pitch with a fast-decaying index,
// plus a high "tine" partial for the glassy attack, and a slightly detuned, delayed copy for chorus shimmer
function ep80(out, at, note, dur, amp) {
  const f = midi(note), s0 = Math.floor(at * SR), n = Math.floor((dur + 0.9) * SR);
  for (const [det, dly, g] of [[1, 0, 1], [1.0035, 0.011, 0.55]]) {
    const ff = f * det, d0 = Math.floor(dly * SR);
    for (let i = 0; i < n && s0 + d0 + i < out.length; i++) {
      const t = i / SR, idx = 2.6 * Math.exp(-t * 7) + 0.35;
      const env = Math.min(1, t / 0.002) * Math.exp(-t * (t < dur ? 2.6 : 9));
      const carrier = Math.sin(2 * Math.PI * ff * t + idx * Math.sin(2 * Math.PI * ff * t));
      const tine = 0.22 * Math.sin(2 * Math.PI * 14 * ff * t) * Math.exp(-t * 38);
      out[s0 + d0 + i] += g * amp * env * (carrier + tine);
    }
  }
}
function gatedSnare(out, at, amp) {
  const s0 = Math.floor(at * SR), n = Math.floor(0.26 * SR); let lp = 0;
  for (let i = 0; i < n && s0 + i < out.length; i++) { const t = i / SR, gate = t < 0.17 ? 1 : Math.exp(-(t - 0.17) * 60);
    const w = rnd(); lp += 0.35 * (w - lp); const body = 0.5 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 25);
    out[s0 + i] += amp * gate * (0.7 * lp * Math.exp(-t * 4) + body); }
}
function finish(x, fadeIn, fadeOut, peak) {
  let m = 0; for (const v of x) m = Math.max(m, Math.abs(v));
  const g = m ? peak / m : 1, fi = Math.floor(fadeIn * SR), fo = Math.floor(fadeOut * SR);
  for (let i = 0; i < x.length; i++) { let e = g; if (i < fi) e *= i / fi; if (i > x.length - fo) { const r = (x.length - i) / fo; e *= r * r * (3 - 2 * r); } x[i] *= e; }
  return x;
}
const BEAT = 60 / 92;
const CHORDS = [[N.F4, N.A4, N.C5, N.E5], [N.E4, N.G4, N.C5, N.D5], [N.D4, N.F4, N.A4, N.C5], [N.D4, N.G4, N.B4, N.D5]];
const ROOTS = [N.F2, N.C3 - 12 + 12 - 12 + 12, N.D3 - 12, N.G2];
function intro() {
  const x = buf(BEAT * 8 + 3.4);
  CHORDS.forEach((ch, k) => { const at = k * 2 * BEAT; ch.forEach((n, j) => keys(x, at + j * 0.012, n, 2 * BEAT, 0.16)); bass(x, at, [N.F2, N.C3 - 12, N.D3 - 12, N.G2][k] + 12, 2 * BEAT * 0.9, 0.32); });
  for (let b = 0; b < 8; b++) { kick(x, b * BEAT, b % 2 ? 0.25 : 0.42); hat(x, b * BEAT + BEAT / 2, 0.08); }
  [[N.C6, 0], [N.A5, 1], [N.G5, 2.5], [N.E5, 3.5], [N.D5, 5], [N.E5, 6]].forEach(([n, b]) => pluck(x, b * BEAT, n, 0.2));
  keys(x, BEAT * 8, N.F4, 2.6, 0.11); keys(x, BEAT * 8 + 0.012, N.A4, 2.6, 0.11); keys(x, BEAT * 8 + 0.024, N.C5, 2.6, 0.11); keys(x, BEAT * 8 + 0.036, N.E5, 2.6, 0.11); bass(x, BEAT * 8, N.F2 + 12, 2.4, 0.22);
  return finish(x, 0.02, 3.2, 0.5);
}
function sting() {
  const x = buf(1.75), step = 0.085;
  [N.G4, N.C5, N.E5, N.G5].forEach((n, k) => ep80(x, 0.01 + k * step, n, 0.09, 0.2));
  const at = 0.01 + 4 * step + 0.02;
  [N.C5, N.E5, N.G5, N.B4 + 12].forEach((n, k) => ep80(x, at + k * 0.006, n, 0.55, 0.15));
  bass(x, at, N.C3, 0.5, 0.3); gatedSnare(x, at, 0.32);
  return finish(x, 0.003, 0.7, 0.44);
}
function outro() {
  const x = buf(BEAT * 6 + 2.4);
  [[N.E5, 0], [N.D5, 1], [N.E5, 2], [N.G5, 3], [N.C6, 4]].forEach(([n, b]) => pluck(x, b * BEAT, n, 0.22));
  [CHORDS[3], CHORDS[0]].forEach((ch, k) => ch.forEach((n, j) => keys(x, k * 2 * BEAT + j * 0.015, n, k ? 3.5 : 2 * BEAT, 0.15)));
  bass(x, 0, N.G2 + 12, 2 * BEAT, 0.3); bass(x, 2 * BEAT, N.F2 + 12, 3, 0.32);
  for (let b = 0; b < 4; b++) { kick(x, b * BEAT, 0.35); hat(x, b * BEAT + BEAT / 2, 0.07); }
  return finish(x, 0.02, 2.2, 0.48);
}
function mp3(lame, x) {
  const enc = new lame.Mp3Encoder(1, SR, 48), pcm = new Int16Array(x.length), parts = [];
  for (let i = 0; i < x.length; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(x[i] * 32767)));
  for (let i = 0; i < pcm.length; i += 1152) { const b = enc.encodeBuffer(pcm.subarray(i, i + 1152)); if (b.length) parts.push(new Uint8Array(b)); }
  const e = enc.flush(); if (e.length) parts.push(new Uint8Array(e));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out;
}
export function renderKit(lame) { return { intro: mp3(lame, intro()), sting: mp3(lame, sting()), outro: mp3(lame, outro()) }; }
export function renderOne(lame, part) { return mp3(lame, part === "intro" ? intro() : part === "sting" ? sting() : outro()); }
