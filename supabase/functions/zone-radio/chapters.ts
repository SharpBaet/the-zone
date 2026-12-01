// Chapter helpers for Zone Radio: segment markers, exact MP3 durations, and an ID3v2.3 chapter tag.

// "[[Your day]]" on its own line starts a segment; markers are never sent to the voice.
export function segments(script: string): { title: string; text: string }[] {
  const out: { title: string; text: string }[] = [];
  let cur = { title: "", text: "" };
  for (const line of script.split("\n")) {
    const m = line.trim().match(/^\[\[\s*(.+?)\s*\]\]$/);
    if (m) { if (cur.text.trim()) out.push(cur); cur = { title: m[1].slice(0, 60), text: "" }; continue; }
    cur.text += line + "\n";
  }
  if (cur.text.trim()) out.push(cur);
  // stray text before the first marker joins the first real chapter instead of becoming its own
  if (out.length > 1 && !out[0].title) { out[1].text = out[0].text + "\n\n" + out[1].text; out.shift(); }
  return out.map((s, i) => ({ title: s.title || (i === 0 ? "Intro" : `Part ${i + 1}`), text: s.text.trim() }));
}

// Exact length of an MP3 stream by walking its frames (Layer III; MPEG-1 or MPEG-2/2.5).
const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SR: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
export function mp3Seconds(b: Uint8Array): number {
  let i = 0, secs = 0;
  while (i < b.length - 4) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) { i++; continue; }
    const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3;
    const bri = (b[i + 2] >> 4) & 15, sri = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1;
    const br = (ver === 3 ? BR1 : BR2)[bri], sr = SR[ver]?.[sri];
    if (layer !== 1 || ver === 1 || !br || !sr) { i++; continue; }
    const len = Math.floor(((ver === 3 ? 144 : 72) * br * 1000) / sr) + pad;
    if (len < 4) { i++; continue; }
    secs += (ver === 3 ? 1152 : 576) / sr;
    i += len;
  }
  return secs;
}

// ID3v2.3 tag with a table of contents (CTOC) and one CHAP frame per segment.
function u32(n: number) { return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]); }
function cat(parts: Uint8Array[]) { const o = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; }
const ascii = (s: string) => new TextEncoder().encode(s);
function textBody(s: string) {
  // ISO-8859-1 when possible, otherwise UTF-16 with a byte-order mark (both valid in ID3v2.3)
  if (/^[\x00-\xff]*$/.test(s)) return cat([new Uint8Array([0]), Uint8Array.from([...s].map((c) => c.charCodeAt(0))), new Uint8Array([0])]);
  const u = new Uint8Array(2 + s.length * 2 + 2); u[0] = 0xff; u[1] = 0xfe;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); u[2 + i * 2] = c & 255; u[3 + i * 2] = c >> 8; }
  return cat([new Uint8Array([1]), u]);
}
function frame(id: string, body: Uint8Array) { return cat([ascii(id), u32(body.length), new Uint8Array([0, 0]), body]); }
export function chapterTag(title: string, chapters: { title: string; start: number; end: number }[]): Uint8Array {
  const frames: Uint8Array[] = [frame("TIT2", textBody(title))];
  const ids = chapters.map((_, i) => `ch${i}`);
  frames.push(frame("CTOC", cat([ascii("toc"), new Uint8Array([0, 0x03, ids.length]), ...ids.map((id) => cat([ascii(id), new Uint8Array([0])])), frame("TIT2", textBody("Chapters"))])));
  chapters.forEach((c, i) => {
    frames.push(frame("CHAP", cat([ascii(ids[i]), new Uint8Array([0]), u32(Math.round(c.start * 1000)), u32(Math.round(c.end * 1000)), u32(0xffffffff), u32(0xffffffff), frame("TIT2", textBody(c.title))])));
  });
  const body = cat(frames);
  const n = body.length;
  const size = new Uint8Array([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]); // syncsafe
  return cat([ascii("ID3"), new Uint8Array([3, 0, 0]), size, body]);
}
