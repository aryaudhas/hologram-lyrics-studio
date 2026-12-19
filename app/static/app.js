"use strict";

/* ======================================================================
   Hologram Lyrics Studio — plain synced lyrics on a simulated 240x240 screen
   White Indie Flower handwriting on pure black.
   Lyrics come from LRCLIB. Playback can follow the Spotify app on this PC
   (Windows media sessions) or a Spotify account (Web API, PKCE).
   ====================================================================== */

const W = 240, H = 240;
const canvas = document.getElementById("screen");
const ctx = canvas.getContext("2d");
const audioEl = document.getElementById("audioEl");
const $ = (id) => document.getElementById(id);
const AUDIO_HINT_DEFAULT = "No audio file loaded — the preview plays silently. Load the song from your PC to hear it and lock the lyrics to the audio.";

/* ---------- small helpers ---------- */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = (ms) => Ticker.sleep(ms);   // worker-backed: stays accurate in a hidden tab

function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function setText(id, text) {
  const el = $(id);
  if (el && el.textContent !== text) el.textContent = text;
}

/* ======================================================================
   TEXT — Indie Flower handwriting font, white on pure black
   ====================================================================== */
const FONT_PX = 27;                                     // font size on the 240x240 screen
const FONT_STACK = "'Indie Flower', 'Segoe Print', 'Comic Sans MS', 'Nirmala UI', 'Segoe UI', cursive";
const LINE_H = 30;                                      // pixels from row to row
const MARGIN_X = 14;
const MAX_W = W - 2 * MARGIN_X;                         // widest row, in pixels
const MAX_ROWS = 7;
const INK = "#ffffff";

function fontCss(px) { return `${px}px ${FONT_STACK}`; }

/* Tidy a lyric string for drawing. Accents and other scripts stay. */
function normText(text) {
  return String(text == null ? "" : text)
    .replace(/[\u00A0\u2007\u202F\u2009\u200A]/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    // emoji and pictographs would draw in colour: drop them, the screen is black and white
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{20E3}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/* Wrap one paragraph into rows no wider than maxW pixels. */
function wrapRows(text, maxW) {
  const src = normText(text);
  if (!src) return [];
  ctx.save();
  ctx.font = fontCss(FONT_PX);
  const rows = [];
  const width = (s) => ctx.measureText(s).width;
  let cur = "";
  for (const word of src.split(" ")) {
    const test = cur ? cur + " " + word : word;
    if (width(test) <= maxW) { cur = test; continue; }
    if (cur) { rows.push(cur); cur = ""; }
    if (width(word) <= maxW) { cur = word; continue; }
    // one word is wider than a whole row: break it by characters
    let piece = "";
    for (const ch of word) {
      if (piece && width(piece + ch) > maxW) { rows.push(piece); piece = ch; }
      else piece += ch;
    }
    cur = piece;
  }
  if (cur) rows.push(cur);
  ctx.restore();
  return rows;
}

/* Several paragraphs, each wrapped, with one blank row between them. */
function paragraphRows(parts) {
  const rows = [];
  parts.forEach((p) => {
    const r = wrapRows(p, MAX_W);
    if (!r.length) return;
    if (rows.length) rows.push("");
    r.forEach((x) => rows.push(x));
  });
  return rows;
}

function clipRows(rows) {
  if (rows.length <= MAX_ROWS) return rows;
  const out = rows.slice(0, MAX_ROWS);
  while (out.length && out[out.length - 1] === "") out.pop();   // do not clip onto a paragraph gap
  if (!out.length) return out;
  let last = out[out.length - 1];
  ctx.save();
  ctx.font = fontCss(FONT_PX);
  while (last.length > 1 && ctx.measureText(last + "...").width > MAX_W) last = last.slice(0, -1);
  ctx.restore();
  out[out.length - 1] = last.replace(/\s+$/, "") + "...";
  return out;
}

/* Draw centered rows of text, white on the black screen. */
function drawCentered(rows) {
  rows = clipRows(rows);
  if (!rows.length) return;
  ctx.save();
  ctx.font = fontCss(FONT_PX);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = INK;
  // Indie Flower sits a little high in the line box, so nudge the block down.
  const top = (H - rows.length * LINE_H) / 2 + 5;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row) ctx.fillText(row, W / 2, Math.round(top + i * LINE_H + LINE_H / 2));
  }
  ctx.restore();
}

/* Draw one text block (paragraphs). Returns false when there is nothing to draw. */
function drawTextBlock(parts) {
  parts = parts.map((p) => String(p || "").trim()).filter(Boolean);
  if (!parts.length) return false;
  const rows = paragraphRows(parts);
  if (!rows.length) return false;
  drawCentered(rows);
  return true;
}

function lineIndexAt(lines, t) {
  let lo = 0, hi = lines.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= t + 1e-6) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return idx;
}

/* ======================================================================
   EARTH GLOBE — spinning Earth on the 240x240 screen
   Same look as earth_globe.ino: 768x384 RGB565 texture, drawn smaller (radius 72).
   ====================================================================== */
const GLOBE_TEX_W = 768, GLOBE_TEX_H = 384;
const GLOBE_R = 72;         // globe radius in pixels (144 px across on the 240x240 screen)
const GLOBE_SPIN = 84;      // texture pixels per second (about 9 s per turn)
const globe = { tex: null, loading: false, failed: false, count: 0, idx: null, lu: null, lv: null, ls: null, img: null, pixel: null, spin: 0, last: 0, r5: null, g6: null, b5: null };

function globeReady() { return !!globe.tex; }

function loadGlobe() {
  if (globe.tex || globe.loading || globe.failed) return;
  globe.loading = true;
  fetch("/static/earth_tex.bin")
    .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.arrayBuffer(); })
    .then((buf) => {
      const tex = new Uint16Array(buf);
      if (tex.length !== GLOBE_TEX_W * GLOBE_TEX_H) throw new Error("bad texture size");
      globe.tex = tex;
      buildGlobeLUT();
      draw();
    })
    .catch(() => { globe.failed = true; })   // keep the text screens
    .finally(() => { globe.loading = false; });
}

function buildGlobeLUT() {
  const T = 23.5 * Math.PI / 180, cT = Math.cos(T), sT = Math.sin(T);
  let Lx = -0.45, Ly = 0.35, Lz = 0.82;
  const ln = Math.hypot(Lx, Ly, Lz);
  Lx /= ln; Ly /= ln; Lz /= ln;
  const UMAX = GLOBE_TEX_W * 64;
  const cap = Math.ceil(Math.PI * (GLOBE_R + 1) * (GLOBE_R + 1));
  const idx = new Uint16Array(cap), lu = new Uint16Array(cap), lv = new Uint16Array(cap), ls = new Uint8Array(cap);
  let k = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let nx = (x - W / 2) / GLOBE_R;
      let ny = (H / 2 - y) / GLOBE_R;
      const r2 = nx * nx + ny * ny;
      const rr = Math.sqrt(r2);
      const cov = Math.min(1, Math.max(0, (1 - rr) * GLOBE_R + 0.5));   // soft edge
      if (cov <= 0) continue;
      let nz;
      if (r2 > 1) { nx /= rr; ny /= rr; nz = 0; } else nz = Math.sqrt(1 - r2);
      const gx = nx * cT + ny * sT;          // undo the 23.5 degree axial tilt
      const gy = -nx * sT + ny * cT;
      const lat = Math.asin(Math.max(-1, Math.min(1, gy)));
      const lon = Math.atan2(gx, nz);
      const uf = (lon / (2 * Math.PI) + 0.5) * GLOBE_TEX_W;
      let vf = (0.5 - lat / Math.PI) * GLOBE_TEX_H - 0.5;
      if (vf < 0) vf = 0;
      if (vf > GLOBE_TEX_H - 1.001) vf = GLOBE_TEX_H - 1.001;
      idx[k] = y * W + x;
      lu[k] = Math.floor(uf * 64) % UMAX;
      lv[k] = Math.floor(vf * 128);
      let s = Math.min(1, 0.38 + 0.75 * Math.max(0, nx * Lx + ny * Ly + nz * Lz));
      s *= 0.55 + 0.45 * Math.sqrt(nz);
      ls[k] = Math.floor(s * cov * 255);
      k++;
    }
  }
  globe.count = k; globe.idx = idx; globe.lu = lu; globe.lv = lv; globe.ls = ls;
  const img = ctx.createImageData(W, H);
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) d[i] = 255;   // pixels outside the globe stay black
  globe.img = img; globe.pixel = d;
  const r5 = new Uint8Array(32), g6 = new Uint8Array(64), b5 = new Uint8Array(32);
  for (let i = 0; i < 32; i++) { r5[i] = Math.round(i * 255 / 31); b5[i] = r5[i]; }
  for (let i = 0; i < 64; i++) g6[i] = Math.round(i * 255 / 63);
  globe.r5 = r5; globe.g6 = g6; globe.b5 = b5;
}

/* Draw one frame of the spinning globe (bilinear texture, shaded sphere). */
function drawGlobe() {
  if (!globeReady()) { loadGlobe(); return; }
  const now = performance.now();
  const dt = globe.last ? Math.min(0.1, (now - globe.last) / 1000) : 0;
  globe.last = now;
  globe.spin = (globe.spin + dt * GLOBE_SPIN) % GLOBE_TEX_W;
  const tex = globe.tex, data = globe.pixel, TW = GLOBE_TEX_W;
  const n = globe.count, idx = globe.idx, LU = globe.lu, LV = globe.lv, LS = globe.ls;
  const r5t = globe.r5, g6t = globe.g6, b5t = globe.b5;
  const UMAX = TW * 64;
  const shift = Math.floor(globe.spin * 64) % UMAX;
  for (let k = 0; k < n; k++) {
    let uf = LU[k] + UMAX - shift;
    if (uf >= UMAX) uf -= UMAX;
    const ui = uf >> 6, ui2 = ui + 1 === TW ? 0 : ui + 1;
    const vv = LV[k], vi = vv >> 7;
    const fu = (uf & 63) >> 1, fv = (vv & 127) >> 2;
    const o0 = vi * TW + ui, o1 = vi * TW + ui2, o2 = o0 + TW, o3 = o1 + TW;
    const c00 = tex[o0], c01 = tex[o1], c10 = tex[o2], c11 = tex[o3];
    const r = ((c00 >> 11) * (32 - fu) + (c01 >> 11) * fu) * (32 - fv) + ((c10 >> 11) * (32 - fu) + (c11 >> 11) * fu) * fv;
    const g = (((c00 >> 5) & 63) * (32 - fu) + ((c01 >> 5) & 63) * fu) * (32 - fv) + (((c10 >> 5) & 63) * (32 - fu) + ((c11 >> 5) & 63) * fu) * fv;
    const b = ((c00 & 31) * (32 - fu) + (c01 & 31) * fu) * (32 - fv) + ((c10 & 31) * (32 - fu) + (c11 & 31) * fu) * fv;
    const s = LS[k];
    const p = idx[k] * 4;
    data[p] = r5t[((r >> 10) * s) >> 8];
    data[p + 1] = g6t[((g >> 10) * s) >> 8];
    data[p + 2] = b5t[((b >> 10) * s) >> 8];
  }
  ctx.putImageData(globe.img, 0, 0);
}

/* ======================================================================
   SOLAR SYSTEM — Sun and eight planets orbiting on the 240x240 screen
   ====================================================================== */
const solar = { last: 0, t: 0 };
const SOLAR_SQUASH = 0.42;      // orbit height / width (tilted view)
const SOLAR_PLANETS = [
  { r: 20, size: 2.6, period: 2.4, phase: 0.4, rgb: [185, 179, 168] },                // Mercury
  { r: 29, size: 3.8, period: 3.6, phase: 2.1, rgb: [230, 194, 122] },                // Venus
  { r: 39, size: 4.2, period: 5.0, phase: 4.0, rgb: [79, 143, 232], moon: true },     // Earth
  { r: 49, size: 3.4, period: 7.0, phase: 1.2, rgb: [209, 96, 61] },                  // Mars
  { r: 63, size: 8.0, period: 12.0, phase: 3.3, rgb: [217, 160, 102], bands: true },  // Jupiter
  { r: 79, size: 6.4, period: 16.0, phase: 5.2, rgb: [227, 201, 138], ring: true },   // Saturn
  { r: 93, size: 4.8, period: 21.0, phase: 0.9, rgb: [143, 214, 224] },               // Uranus
  { r: 106, size: 4.6, period: 26.0, phase: 2.7, rgb: [79, 111, 224] },               // Neptune
];
const SOLAR_STARS = (() => {
  const stars = [];
  let seed = 7;
  for (let i = 0; i < 46; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    const x = seed % W;
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    const y = seed % H;
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    stars.push({ x, y, r: 0.5 + (seed % 10) / 12, sp: 0.8 + (seed % 7) / 3, ph: (seed % 100) / 16 });
  }
  return stars;
})();

/* Shaded ball: light from the upper left, dark on the lower right. */
function drawBall(x, y, rx, ry, rgb, bright) {
  const k = bright == null ? 1 : bright;
  const cr = Math.min(255, Math.round(rgb[0] * k)), cg = Math.min(255, Math.round(rgb[1] * k)), cb = Math.min(255, Math.round(rgb[2] * k));
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(rx, ry);
  const g = ctx.createRadialGradient(-0.35, -0.35, 0.1, 0, 0, 1.05);
  g.addColorStop(0, `rgb(${Math.min(255, cr + 80)},${Math.min(255, cg + 80)},${Math.min(255, cb + 80)})`);
  g.addColorStop(0.55, `rgb(${cr},${cg},${cb})`);
  g.addColorStop(1, `rgb(${Math.round(cr * 0.35)},${Math.round(cg * 0.35)},${Math.round(cb * 0.35)})`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawSolar() {
  const now = performance.now();
  const dt = solar.last ? Math.min(0.1, (now - solar.last) / 1000) : 0;
  solar.last = now;
  solar.t += dt;
  const t = solar.t;
  // twinkling stars
  for (const s of SOLAR_STARS) {
    const a = 0.25 + 0.5 * (0.5 + 0.5 * Math.sin(t * s.sp + s.ph));
    ctx.fillStyle = `rgba(210, 225, 255, ${a.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  // orbit rings
  ctx.strokeStyle = "rgba(150, 180, 255, 0.16)";
  ctx.lineWidth = 1;
  for (const p of SOLAR_PLANETS) {
    ctx.beginPath();
    ctx.ellipse(W / 2, H / 2, p.r, p.r * SOLAR_SQUASH, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  // planet positions
  const pos = SOLAR_PLANETS.map((p) => {
    const a = p.phase + t * (Math.PI * 2 / p.period);
    return { p, x: W / 2 + p.r * Math.cos(a), y: H / 2 + p.r * SOLAR_SQUASH * Math.sin(a), front: Math.sin(a) > 0 };
  });
  const drawPlanet = (o) => {
    const p = o.p;
    if (p.ring) {
      ctx.strokeStyle = "rgba(232, 217, 168, 0.85)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(o.x, o.y, p.size * 2.0, p.size * 0.62, -0.25, 0, Math.PI * 2);
      ctx.stroke();
    }
    drawBall(o.x, o.y, p.size, p.size, p.rgb, 1);
    if (p.bands) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(o.x, o.y, p.size, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = "rgba(120, 70, 40, 0.35)";
      ctx.fillRect(o.x - p.size, o.y - p.size * 0.35, p.size * 2, p.size * 0.22);
      ctx.fillRect(o.x - p.size, o.y + p.size * 0.15, p.size * 2, p.size * 0.2);
      ctx.restore();
    }
    if (p.moon) {
      const ma = t * (Math.PI * 2 / 1.3) + 1.1;
      drawBall(o.x + Math.cos(ma) * 8.5, o.y + Math.sin(ma) * 5.5, 1.5, 1.5, [200, 200, 205], 1);
    }
  };
  // back planets, then the Sun, then front planets
  for (const o of pos) if (!o.front) drawPlanet(o);
  const pulse = 1 + 0.05 * Math.sin(t * 2.2);
  const sg = ctx.createRadialGradient(W / 2, H / 2, 2, W / 2, H / 2, 34 * pulse);
  sg.addColorStop(0, "rgba(255, 250, 220, 1)");
  sg.addColorStop(0.28, "rgba(255, 214, 110, 0.95)");
  sg.addColorStop(0.6, "rgba(255, 140, 50, 0.35)");
  sg.addColorStop(1, "rgba(255, 110, 30, 0)");
  ctx.fillStyle = sg;
  ctx.beginPath();
  ctx.arc(W / 2, H / 2, 34 * pulse, 0, Math.PI * 2);
  ctx.fill();
  drawBall(W / 2, H / 2, 11, 11, [255, 205, 90], 1);
  for (const o of pos) if (o.front) drawPlanet(o);
}

/* ======================================================================
   IRON MAN SUIT — blue hologram Iron Man spinning around on the screen
   36 frames (one every 10 degrees): /static/suit/holo_0.png ... holo_35.png
   Model: Iron Man Mark VII GLB from github.com/ishaan1013/jarvis (frontend/public/3d/ironman.glb).
   ====================================================================== */
const SUIT_FRAMES = 36;
const SUIT_SPIN = Math.PI * 2 / 7;   // one full turn in 7 seconds
const suit = { last: 0, angle: 0, frames: [], failed: false };

function suitReady() {
  return suit.frames.length === SUIT_FRAMES && suit.frames.every((im) => im.complete && im.naturalWidth > 0);
}

function loadSuit() {
  if (suit.frames.length || suit.failed) return;
  for (let i = 0; i < SUIT_FRAMES; i++) {
    const im = new Image();
    im.onerror = () => { suit.failed = true; };
    im.src = "/static/suit/holo_" + i + ".png";
    suit.frames.push(im);
  }
}

function drawSuit() {
  const now = performance.now();
  const dt = suit.last ? Math.min(0.1, (now - suit.last) / 1000) : 0;
  suit.last = now;
  suit.angle = (suit.angle + dt * SUIT_SPIN) % (Math.PI * 2);
  const pos = suit.angle / (Math.PI * 2) * SUIT_FRAMES;
  const i = Math.floor(pos) % SUIT_FRAMES;
  const f = pos - Math.floor(pos);
  // Blend each frame smoothly into the next one for a smooth spin.
  const k = f;
  ctx.drawImage(suit.frames[i], 0, 0);
  if (k > 0.01) {
    ctx.globalAlpha = k;
    ctx.drawImage(suit.frames[(i + 1) % SUIT_FRAMES], 0, 0);
    ctx.globalAlpha = 1;
  }
}

/* ======================================================================
   SCREEN STATES
   ====================================================================== */
const state = {
  lines: [],
  title: "", artist: "",
  songDuration: 0, duration: 1,
  t: 0,
  playing: false,
  audioReady: false, audioName: "",
  busy: false,
  lastNow: performance.now(),
};
let scrubbing = false;

/* Idle screen: the spinning Earth when its texture is loaded, else a short text. */
function drawIdle(textParts) {
  if (globeReady()) { drawGlobe(); return; }
  loadGlobe();
  drawTextBlock(textParts || ["HOLOGRAM LYRICS", "PLAY A SONG ON SPOTIFY"]);
}

function drawTitle() {
  if (!drawTextBlock([state.title, state.artist])) drawIdle();
}

function drawTimeline() {
  const idx = lineIndexAt(state.lines, state.t);
  if (idx < 0) { drawTitle(); return; }
  // A line with nothing to show (blank or only emoji) leaves the screen black.
  drawTextBlock([state.lines[idx].text]);
}

function drawSpotify() {
  if (SP.screen === "ready") { drawTimeline(); return; }
  if (SP.screen === "loading") { drawTextBlock(["LOADING LYRICS..."]); return; }
  if (SP.screen === "nolyrics") { drawTextBlock(["NO SYNCED LYRICS"].concat(state.title ? [state.title] : [])); return; }
  if (SP.screen === "trouble") { drawTextBlock(["COULD NOT LOAD LYRICS", "TRYING AGAIN..."]); return; }
  if (SP.screen === "other") { drawTextBlock(["NOT A SONG", "PLAY A MUSIC TRACK"]); return; }
  if (SP.screen === "unavailable") { drawTextBlock(["LOCAL SYNC NOT AVAILABLE", "USE SPOTIFY ACCOUNT"]); return; }
  drawIdle(["START A SONG", "ON SPOTIFY"]);
}

function draw() {
  if (isSpotifyMode()) state.t = spotifyPosition();
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, W, H);
  if (VIEW.anim === "globe") {              // animation chosen: show it over everything
    if (globeReady()) { drawGlobe(); return; }
    loadGlobe();
    if (!globe.failed) return;               // texture is loading: keep the black screen for a moment
  } else if (VIEW.anim === "solar") { drawSolar(); return; }
  else if (VIEW.anim === "suit") {
    if (suitReady()) { drawSuit(); return; }
    loadSuit();
    if (!suit.failed) return;                // frames are loading: keep the black screen for a moment
  }
  // globe texture or suit frames failed: fall through to the normal screen
  if (isSpotifyMode()) { drawSpotify(); return; }
  if (state.lines.length) { drawTimeline(); return; }
  drawIdle();
}

/* ======================================================================
   BACKGROUND TICKER — keep the loop and USB pacing alive in a hidden tab
   Chrome pauses requestAnimationFrame and slows page timers in hidden tabs.
   Timers in a dedicated worker keep running, so the worker drives the main
   loop when rAF is paused and provides the short waits for the USB sender.
   ====================================================================== */
const Ticker = {
  worker: null,
  waits: new Map(),
  nextId: 1,
  onTick: null,
  fallback: null,
  init(onTick) {
    this.onTick = onTick;
    try {
      this.worker = new Worker("/static/ticker-worker.js");
      this.worker.onmessage = (e) => {
        const m = e.data || {};
        if (m.type === "tick") { if (this.onTick) this.onTick(); }
        else if (m.type === "done") {
          const fn = this.waits.get(m.id);
          if (fn) { this.waits.delete(m.id); fn(); }
        }
      };
      this.worker.onerror = () => {
        this.worker = null;
        const pending = Array.from(this.waits.values());
        this.waits.clear();
        for (const fn of pending) setTimeout(fn, 0);   // do not leave a send waiting forever
        this.startFallback();
      };
      this.worker.postMessage({ type: "start", ms: 33 });
    } catch (e) {
      this.worker = null;
      this.startFallback();
    }
  },
  startFallback() {
    if (this.fallback) return;
    this.fallback = setInterval(() => { if (this.onTick) this.onTick(); }, 33);
  },
  after(ms, fn) {
    if (!this.worker) {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    }
    const id = this.nextId++;
    this.waits.set(id, fn);
    this.worker.postMessage({ type: "wait", id, ms });
    return () => {
      if (!this.waits.delete(id)) return;
      this.worker.postMessage({ type: "cancel", id });
    };
  },
  sleep(ms) {
    return new Promise((resolve) => { this.after(ms, resolve); });
  },
};

/* ======================================================================
   ESP32 USB DISPLAY — mirror the 240x240 canvas on the real TFT
   Web Serial (Chrome or Edge on this PC) sends frames over USB-C to
   firmware/hologram_display/hologram_display.ino.
   Frame: "HLM1" + uint32 payload length + uint16 CRC16-CCITT + PackBits RGB565.
   ====================================================================== */
const ESP_FRAME_MS = 64;               // at most about 15 frames per second (every 4th frame on a 60 Hz screen)
const ESP_ACK_TIMEOUT_MS = 1500;       // the board answers each frame with ACK (0x06) or NAK (0x15)
const ESP_WRITE_CHUNK = 4096;          // send frames in small pieces so the board's USB receive buffer never overflows
const ESP_WRITE_GAP_MS = 8;            // pause between pieces; with USB write time this is about 0.25 MB/s
const ESP_HEADER = 10;                 // magic (4) + payload length (4) + CRC (2)
const ESP_PAYLOAD_MAX = 120000;        // worst case for one 240x240 frame is 115,650 bytes
const ESP_MAGIC = [0x48, 0x4C, 0x4D, 0x31];   // "HLM1"
const ESP_NO_REPLY_MSG = "No reply from the ESP32. Check the port and cable. In Arduino IDE, set USB CDC On Boot to Enabled and upload again.";
const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let j = 0; j < 8; j++) c = (c & 0x8000) ? (((c << 1) ^ 0x1021) & 0xFFFF) : ((c << 1) & 0xFFFF);
    t[i] = c;
  }
  return t;
})();

function crc16(bytes, start, end) {
  let c = 0xFFFF;
  for (let i = start; i < end; i++) c = ((c << 8) & 0xFFFF) ^ CRC_TABLE[((c >> 8) ^ bytes[i]) & 0xFF];
  return c;
}

const ESP = {
  supported: typeof navigator !== "undefined" && "serial" in navigator,
  port: null, writer: null, reader: null, readLoop: null, sendTask: null,
  connecting: false, connected: false, busy: false, lastSent: 0,
  acks: 0, naks: 0, fails: 0, frames: 0, reply: null,
  buf: new Uint8Array(ESP_HEADER + ESP_PAYLOAD_MAX),
  px: new Uint16Array(W * H),
};

/* Copy the canvas into RGB565 pixels (row by row, with optional flips) and
   PackBits-encode them into ESP.buf. Returns the full packet length. */
function espPackFrame(flipH, flipV) {
  const img = ctx.getImageData(0, 0, W, H).data;
  const px = ESP.px, buf = ESP.buf;
  let k = 0;
  for (let y = 0; y < H; y++) {
    const row = (flipV ? H - 1 - y : y) * W;
    for (let x = 0; x < W; x++) {
      const o = (row + (flipH ? W - 1 - x : x)) << 2;
      px[k++] = ((img[o] & 0xF8) << 8) | ((img[o + 1] & 0xFC) << 3) | (img[o + 2] >> 3);
    }
  }
  const total = W * H;
  let out = ESP_HEADER, i = 0;
  while (i < total) {
    const c = px[i];
    let run = 1;
    while (i + run < total && run < 129 && px[i + run] === c) run++;
    if (run >= 2) {
      buf[out++] = 126 + run;             // 128..255: repeat the next pixel (run) times
      buf[out++] = c & 0xFF;
      buf[out++] = c >> 8;
      i += run;
    } else {
      const start = i;
      let lit = 0;
      while (i < total && lit < 128) {
        if (i + 1 < total && px[i] === px[i + 1]) break;
        i++; lit++;
      }
      buf[out++] = lit - 1;               // 0..127: lit literal pixels follow
      for (let j = 0; j < lit; j++) {
        const p = px[start + j];
        buf[out++] = p & 0xFF;
        buf[out++] = p >> 8;
      }
    }
  }
  const len = out - ESP_HEADER;
  const crc = crc16(buf, ESP_HEADER, out);
  buf[0] = ESP_MAGIC[0]; buf[1] = ESP_MAGIC[1]; buf[2] = ESP_MAGIC[2]; buf[3] = ESP_MAGIC[3];
  buf[4] = len & 0xFF; buf[5] = (len >>> 8) & 0xFF; buf[6] = (len >>> 16) & 0xFF; buf[7] = (len >>> 24) & 0xFF;
  buf[8] = crc & 0xFF; buf[9] = crc >> 8;
  return out;
}

function setEspState(kind, msg) {
  ESP.state = kind;
  const btn = $("btnEsp"), st = $("espState");
  if (btn) {
    btn.textContent = kind === "connecting" ? "Connecting..." : (kind === "live" ? "Disconnect ESP32" : "Connect ESP32");
    btn.disabled = kind === "connecting";
    btn.setAttribute("aria-pressed", kind === "live" ? "true" : "false");
  }
  if (st) {
    st.textContent = msg;
    st.dataset.kind = kind;
  }
}

async function espReadLoop(port, reader) {
  try {
    while (ESP.port === port) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      for (let i = 0; i < value.length; i++) {
        if (value[i] === 0x06) { ESP.acks++; if (ESP.reply) ESP.reply("ack"); }
        else if (value[i] === 0x15) { ESP.naks++; if (ESP.reply) ESP.reply("nak"); }
      }
    }
  } catch (e) { /* unplugged, or cancelled when disconnecting */ }
  try { reader.releaseLock(); } catch (e) { /* ignore */ }
  if (ESP.reader === reader) ESP.reader = null;
  if (ESP.port === port) {
    // The board was unplugged or its port closed while connected.
    if (ESP.reply) ESP.reply("closed");
    ESP.port = null; ESP.connected = false; ESP.busy = false; ESP.readLoop = null; ESP.sendTask = null;
    const writer = ESP.writer;
    ESP.writer = null;
    if (writer) { try { writer.releaseLock(); } catch (e) { /* ignore */ } }
    try { await port.close(); } catch (e) { /* ignore */ }
    setEspState("error", "ESP32 disconnected. Plug it in again, then press Connect.");
  }
}

async function espDisconnect(showMsg, fromSend) {
  const port = ESP.port, reader = ESP.reader, writer = ESP.writer, loop = ESP.readLoop, task = ESP.sendTask;
  ESP.port = null; ESP.reader = null; ESP.writer = null; ESP.readLoop = null; ESP.sendTask = null;
  ESP.connected = false; ESP.busy = false;
  if (ESP.reply) ESP.reply("closed");
  if (reader) { try { await reader.cancel(); } catch (e) { /* ignore */ } }
  if (loop) { try { await loop; } catch (e) { /* ignore */ } }
  if (task && !fromSend) {
    // Let a normal send finish briefly. If a chunk write is still pending,
    // abort it so the writer lock and the port can be released.
    let finished = false;
    try { finished = await Promise.race([task.then(() => true, () => true), Ticker.sleep(300).then(() => false)]); } catch (e) { finished = true; }
    if (!finished && writer) { try { await writer.abort(); } catch (e) { /* ignore */ } }
  }
  if (writer) { try { writer.releaseLock(); } catch (e) { /* ignore */ } }
  if (port) { try { await port.close(); } catch (e) { /* ignore */ } }
  if (showMsg) setEspState("off", "Not connected. Plug in the ESP32 by USB, then press Connect.");
}

async function espFail(msg) {
  if (!ESP.connected) return;
  ESP.fails++;
  if (ESP.fails >= 3) {
    await espDisconnect(false, true);
    setEspState("error", msg);
  }
}

/* Resolve as soon as the board's ACK or NAK arrives, or after the timeout. */
function espWaitReply(a0, n0, ms) {
  if (ESP.acks > a0) return Promise.resolve("ack");
  if (ESP.naks > n0) return Promise.resolve("nak");
  return new Promise((resolve) => {
    let done = false;
    let cancelTimer = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (cancelTimer) cancelTimer();
      if (ESP.reply === finish) ESP.reply = null;
      resolve(v);
    };
    cancelTimer = Ticker.after(ms, () => finish("timeout"));
    ESP.reply = finish;
  });
}

/* One frame at a time: send it, then wait for the board's ACK before the next. */
async function espSend(len) {
  const port = ESP.port, writer = ESP.writer;
  if (!port || !writer) return;
  const a0 = ESP.acks, n0 = ESP.naks;
  const started = performance.now();
  try {
    // A board that does not read the port fills the PC's send buffer, and
    // writer.write() then waits forever. Give the write its own deadline.
    const writeTask = (async () => {
      for (let off = 0; off < len; off += ESP_WRITE_CHUNK) {
        await writer.write(ESP.buf.subarray(off, Math.min(len, off + ESP_WRITE_CHUNK)));
        if (ESP.port !== port) return;
        if (off + ESP_WRITE_CHUNK < len) await Ticker.sleep(ESP_WRITE_GAP_MS);
      }
    })();
    let cancelWriteTimer = null;
    const writeDeadline = new Promise((resolve) => {
      cancelWriteTimer = Ticker.after(ESP_ACK_TIMEOUT_MS, () => resolve("stall"));
    });
    const wrote = await Promise.race([
      writeTask.then(() => "ok", () => "error"),
      writeDeadline,
    ]);
    if (cancelWriteTimer) cancelWriteTimer();
    if (ESP.port !== port) return;
    if (wrote === "stall") {
      // Stop now, or the port stays stuck open behind the pending write.
      try { await writer.abort(); } catch (e) { /* ignore */ }
      if (ESP.port === port) {
        await espDisconnect(false, true);
        setEspState("error", ESP_NO_REPLY_MSG);
      }
      return;
    }
    if (wrote === "error") throw new Error("write failed");
    const left = Math.max(1, ESP_ACK_TIMEOUT_MS - (performance.now() - started));
    const reply = await espWaitReply(a0, n0, left);
    if (ESP.port !== port || reply === "closed") return;
    if (reply === "ack") {
      ESP.fails = 0; ESP.frames++;
      if (ESP.frames === 1) setEspState("live", "Connected. The real screen mirrors the preview.");
      return;
    }
    if (reply === "nak") await espFail("The ESP32 rejected a frame. Check the cable, then connect again.");
    else await espFail(ESP_NO_REPLY_MSG);
  } catch (e) {
    if (ESP.port === port) {
      await espDisconnect(false, true);
      setEspState("error", "ESP32 disconnected. Plug it in again, then press Connect.");
    }
  }
}

function espPump() {
  if (!ESP.connected || ESP.busy || !ESP.writer || !ESP.port) return;
  const now = performance.now();
  if (now - ESP.lastSent < ESP_FRAME_MS) return;
  ESP.lastSent = now;
  let len;
  try { len = espPackFrame(VIEW.flipH, VIEW.flipV); }
  catch (e) { return; }                     // keep the preview running if the canvas cannot be read
  ESP.busy = true;
  const task = espSend(len);
  ESP.sendTask = task;
  const done = () => { if (ESP.sendTask === task) { ESP.sendTask = null; ESP.busy = false; } };
  task.then(done, done);
}

async function onEspButton() {
  if (ESP.connecting) return;
  if (ESP.connected) { await espDisconnect(true); return; }
  if (!ESP.supported) {
    setEspState("error", "USB connect needs Chrome or Edge on the PC. Open http://127.0.0.1:50731 there.");
    return;
  }
  ESP.connecting = true;
  setEspState("connecting", "Choose the ESP32 USB port in the list.");
  let port;
  try {
    port = await navigator.serial.requestPort();
  } catch (e) {
    ESP.connecting = false;
    if (e && e.name === "NotFoundError") setEspState("off", "Not connected. Plug in the ESP32 by USB, then press Connect.");
    else setEspState("error", "Could not open the USB port list: " + ((e && e.message) ? e.message : String(e)));
    return;
  }
  setEspState("connecting", "Connecting to the ESP32...");
  let reader = null, writer = null;
  try {
    await port.open({ baudRate: 115200 });
    reader = port.readable.getReader();
    writer = port.writable.getWriter();
    ESP.port = port; ESP.reader = reader; ESP.writer = writer;
    ESP.connected = true; ESP.busy = false; ESP.fails = 0; ESP.frames = 0;
    ESP.acks = 0; ESP.naks = 0; ESP.lastSent = 0; ESP.sendTask = null; ESP.reply = null;
    ESP.connecting = false;
    ESP.readLoop = espReadLoop(port, reader);
    setEspState("connecting", "Waiting for the ESP32 to answer...");
  } catch (e) {
    ESP.connecting = false;
    try { if (reader) reader.releaseLock(); } catch (e2) { /* ignore */ }
    try { if (writer) writer.releaseLock(); } catch (e2) { /* ignore */ }
    try { await port.close(); } catch (e2) { /* ignore */ }
    setEspState("error", "Could not connect: " + ((e && e.message) ? e.message : String(e)) + " Close other serial apps and try again.");
  }
}

function initEsp() {
  if (!ESP.supported) {
    setEspState("off", "To use the real TFT, open this page in Chrome or Edge on the PC at http://127.0.0.1:50731.");
    return;
  }
  setEspState("off", "Plug in the ESP32 by USB, then press Connect.");
}

/* ======================================================================
   SPOTIFY — Authorization Code with PKCE, then poll the playback state
   ====================================================================== */
const SP = {
  authorize: "https://accounts.spotify.com/authorize",
  tokenUrl: "https://accounts.spotify.com/api/token",
  api: "https://api.spotify.com/v1",
  scopes: "user-read-playback-state user-read-currently-playing",
  clientId: "",
  auth: null,
  connected: false,
  follow: true,
  offset: 0,
  polling: false,
  refreshing: null,
  backoffUntil: 0,
  key: "",
  now: null,
  screen: "",            // "", "waiting", "loading", "ready", "nolyrics", "trouble", "other", "unavailable"
  detail: "",
  lyricError: "",
  emptySince: 0,
  retryAt: 0,
  cache: new Map(),
  source: "pc",          // "pc" = Spotify app on this PC (no login), "account" = Spotify account (Web API)
};

function redirectUri() { return location.origin + "/"; }
function isSpotifyMode() { return SP.follow && (SP.source === "pc" || SP.connected); }

function b64url(buf) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomStr(n) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const arr = new Uint8Array(n);
  crypto.getRandomValues(arr);
  let out = "";
  for (let i = 0; i < n; i++) out += chars[arr[i] % chars.length];
  return out;
}

function setSpError(msg) {
  const b = $("spError");
  if (!msg) { b.hidden = true; b.textContent = ""; return; }
  b.textContent = msg;
  b.hidden = false;
}

function clearSpError() {
  const b = $("spError");
  b.hidden = true;
  b.textContent = "";
}

async function spotifyAuthUrl(clientId) {
  const verifier = randomStr(64);
  const state_ = randomStr(16);
  sessionStorage.setItem("holo_sp_verifier", verifier);
  sessionStorage.setItem("holo_sp_state", state_);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri(),
    scope: SP.scopes,
    state: state_,
    code_challenge_method: "S256",
    code_challenge: b64url(digest),
  });
  return `${SP.authorize}?${params.toString()}`;
}

async function connectSpotify() {
  clearSpError();
  const id = $("spClient").value.trim();
  if (!id) { setSpError("Paste your Spotify app's Client ID first."); $("spClient").focus(); return; }
  if (!(window.crypto && crypto.subtle && window.TextEncoder)) {
    setSpError("This browser cannot start the Spotify login here. Open the app in Chrome or Edge.");
    return;
  }
  SP.clientId = id;
  try { localStorage.setItem("holo_sp_client", id); } catch (e) { /* storage may be blocked */ }
  try {
    const url = await spotifyAuthUrl(id);
    location.assign(url);
  } catch (e) {
    setSpError("Could not start the Spotify login: " + ((e && e.message) ? e.message : e));
  }
}

function saveAuth(data, clientId) {
  const prev = SP.auth || {};
  const cid = clientId || prev.client_id || SP.clientId || "";
  SP.auth = {
    client_id: cid,
    access_token: data.access_token,
    refresh_token: data.refresh_token || prev.refresh_token || "",
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
  if (cid) SP.clientId = cid;
  try { localStorage.setItem("holo_sp_auth", JSON.stringify(SP.auth)); } catch (e) { /* storage may be blocked */ }
}

async function handleSpotifyCallback() {
  const q = new URLSearchParams(location.search);
  const code = q.get("code");
  const err = q.get("error");
  if (!code && !err) return null;
  const gotState = q.get("state") || "";
  const wantState = sessionStorage.getItem("holo_sp_state") || "";
  history.replaceState({}, "", location.pathname);
  if (err) return err === "access_denied" ? "Spotify login was cancelled." : `Spotify login failed: ${err}`;
  if (!wantState || gotState !== wantState) return "Spotify login could not be verified. Press Connect Spotify and try again.";
  sessionStorage.removeItem("holo_sp_state");
  const verifier = sessionStorage.getItem("holo_sp_verifier") || "";
  sessionStorage.removeItem("holo_sp_verifier");
  const clientId = localStorage.getItem("holo_sp_client") || SP.clientId || "";
  try {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(),
      client_id: clientId,
      code_verifier: verifier,
    });
    const r = await fetch(SP.tokenUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) {
      const raw = String(data.error_description || data.error || `HTTP ${r.status}`);
      if (/redirect/i.test(raw)) return `Spotify rejected the Redirect URI. Add ${redirectUri()} exactly in your Spotify app settings, then press Connect again.`;
      if (/client/i.test(raw)) return "Spotify rejected the Client ID. Check the Client ID in your Spotify app settings.";
      return `Spotify login failed: ${raw}`;
    }
    saveAuth(data, clientId);
    SP.connected = true;
    SP.follow = true;
    return "";
  } catch (e) {
    return `Could not reach Spotify to finish the login: ${(e && e.message) ? e.message : e}`;
  }
}

async function getToken(force) {
  if (!SP.auth) { const e = new Error("Not connected to Spotify."); e.authDead = true; throw e; }
  if (!force && SP.auth.expires_at - Date.now() > 60000) return SP.auth.access_token;
  if (SP.refreshing) return SP.refreshing;
  SP.refreshing = (async () => {
    if (!SP.auth.refresh_token) { const e = new Error("No refresh token."); e.authDead = true; throw e; }
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: SP.auth.refresh_token,
      client_id: SP.auth.client_id || SP.clientId,
    });
    const r = await fetch(SP.tokenUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) {
      const e = new Error(String(data.error_description || data.error || `HTTP ${r.status}`));
      e.authDead = r.status === 400 || r.status === 401;
      throw e;
    }
    saveAuth(data, SP.auth.client_id);
    return SP.auth.access_token;
  })();
  try { return await SP.refreshing; } finally { SP.refreshing = null; }
}

/* Current position of the Spotify song, in seconds, between polls. */
function spotifyPosition() {
  const n = SP.now;
  if (!n) return 0;
  let pos = n.progressMs / 1000;
  if (n.isPlaying) pos += (performance.now() - n.at) / 1000;
  pos += SP.offset;
  const max = n.durationMs > 0 ? n.durationMs / 1000 : Math.max(state.duration || 0, 0);
  return clamp(pos, 0, max);
}

async function pollSpotify() {
  if (SP.source !== "account" || !SP.connected || !SP.follow || SP.polling) return;
  if (Date.now() < SP.backoffUntil) return;
  SP.polling = true;
  try {
    const t0 = performance.now();
    let token = await getToken(false);
    let r = await fetch(`${SP.api}/me/player`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.status === 401) {
      token = await getToken(true);
      r = await fetch(`${SP.api}/me/player`, { headers: { Authorization: `Bearer ${token}` } });
    }
    if (!isSpotifyMode() || SP.source !== "account") return;
    if (r.status === 204) {
      beginSongGap();
      if (inSongGap(2000)) return;                       // brief gap between two songs
      if (SP.screen !== "waiting" || state.lines.length) spotifyNothing();
      return;
    }
    if (r.status === 429) {
      const ra = parseInt(r.headers.get("Retry-After") || "5", 10);
      SP.backoffUntil = Date.now() + (isFinite(ra) ? Math.max(1, ra) : 5) * 1000;
      setSpError("Spotify is asking to slow down. Retrying in a few seconds…");
      return;
    }
    if (!r.ok) {
      let msg = `HTTP ${r.status}`;
      try { const d = await r.json(); if (d && d.error && d.error.message) msg = d.error.message; } catch (e) { /* ignore */ }
      if (r.status === 403) throw new Error(`Spotify refused this request: ${msg}. A personal app in development mode only works for allowlisted users, and the app owner needs Spotify Premium.`);
      throw new Error(`Spotify request failed: ${msg}`);
    }
    const data = await r.json();
    const t1 = performance.now();
    handlePlayer(data, (t0 + t1) / 2);
  } catch (e) {
    if (e && e.authDead) {
      authLost("Spotify session ended. Press Connect Spotify and sign in again.");
    } else {
      setSpError((e && e.message) ? e.message : String(e));
    }
  } finally {
    SP.polling = false;
  }
}

function handlePlayer(data, atPerf) {
  if (!isSpotifyMode()) return;
  if (!data || typeof data !== "object") { spotifyNothing(); return; }
  SP.emptySince = 0;
  clearSpError();
  const type = data.currently_playing_type || (data.item && data.item.type) || "unknown";
  const item = data.item;
  if (type !== "track" || !item || item.type !== "track") {
    SP.now = null;
    SP.key = "";
    SP.detail = type === "ad" ? "An ad is playing. The lyrics come back with the song." : "Spotify is playing a podcast or other audio, not a song.";
    state.lines = []; state.title = ""; state.artist = ""; state.t = 0; state.playing = false;
    SP.screen = "other";
    resetSteps();
    draw(); updateTransport(); renderSpotifyUI();
    return;
  }
  const name = String(item.name || "");
  const artists = Array.isArray(item.artists) ? item.artists : [];
  const artist = artists.map((a) => a && a.name).filter(Boolean).join(", ");
  const key = item.id || `${name}|${artist}`;
  const durationMs = Number(item.duration_ms) || 0;
  let progressMs = Number(data.progress_ms);
  if (!isFinite(progressMs) || progressMs < 0) progressMs = 0;
  SP.now = { key, isPlaying: !!data.is_playing, progressMs, durationMs, at: atPerf, name, artist };
  SP.detail = "";
  if (key !== SP.key) {
    SP.key = key;
    state.title = name;
    state.artist = artist;
    state.songDuration = durationMs / 1000;
    state.duration = Math.max(state.songDuration, 1);
    state.lines = [];
    state.playing = false;
    SP.screen = "loading";
    SP.lyricError = "";
    SP.retryAt = 0;
    state.t = progressMs / 1000;
    const cached = SP.cache.get(key);
    if (cached) applySpotifyLyrics(key, cached);
    else loadSpotifyLyrics(key, name, artist, durationMs);
  } else if (SP.screen === "trouble" && SP.retryAt && Date.now() >= SP.retryAt) {
    SP.screen = "loading";               // the lyric lookup failed before: try again
    SP.lyricError = "";
    SP.retryAt = 0;
    loadSpotifyLyrics(key, name, artist, durationMs);
  }
  draw();
  updateTransport();
  renderSpotifyUI();
}

/* A short gap between two songs keeps the current song on screen. */
function beginSongGap() {
  if (!SP.emptySince) SP.emptySince = performance.now();
}
function inSongGap(ms) {
  return !!SP.key && performance.now() - SP.emptySince < ms;
}

function spotifyNothing() {
  SP.now = null;
  SP.key = "";
  SP.screen = "waiting";
  SP.detail = "";
  SP.emptySince = 0;
  state.lines = []; state.title = ""; state.artist = ""; state.t = 0;
  resetSteps();
  draw(); updateTransport(); renderSpotifyUI();
}

async function loadSpotifyLyrics(key, name, artist, durationMs) {
  resetSteps();
  setStep("lyrics", "active", "searching LRCLIB…");
  const fail = (msg) => {
    SP.screen = "trouble";
    SP.lyricError = msg;
    SP.retryAt = Date.now() + 5000;      // try this track again in a few seconds
    state.lines = [];
    failActiveStep();
    draw(); updateTransport(); renderSpotifyUI(); updateMeta();
  };
  try {
    const lr = await fetch(`/api/lyrics?track=${encodeURIComponent(name)}&artist=${encodeURIComponent(artist)}`);
    let data;
    try { data = await lr.json(); } catch (e) { data = {}; }
    if (SP.key !== key || !isSpotifyMode()) return;
    if (lr.ok && Array.isArray(data.lines) && data.lines.length) {
      const entry = {
        ok: true,
        lines: data.lines,
        title: data.track || name,
        artist: data.artist || artist,
        duration: Number(data.duration) || durationMs / 1000,
      };
      SP.cache.set(key, entry);
      applySpotifyLyrics(key, entry);
      return;
    }
    const msg = data.error || `Lyrics lookup failed (HTTP ${lr.status}).`;
    if (lr.status === 404) {
      const entry = { ok: false, error: msg };
      SP.cache.set(key, entry);
      applySpotifyLyrics(key, entry);
      return;
    }
    fail(msg);                           // temporary failure: LRCLIB or the local server
  } catch (e) {
    if (SP.key !== key || !isSpotifyMode()) return;
    fail("Could not reach the lyrics service. Is the local server running?");
  }
}

function applySpotifyLyrics(key, entry) {
  if (SP.key !== key || !isSpotifyMode()) return;
  SP.retryAt = 0;
  if (entry.ok) {
    state.lines = entry.lines;
    state.title = entry.title || state.title;
    state.artist = entry.artist || state.artist;
    state.songDuration = entry.duration || state.songDuration;
    const last = state.lines[state.lines.length - 1].t;
    state.duration = Math.max(state.songDuration || 0, last + 6, 1);
    SP.screen = "ready";
    SP.lyricError = "";
    setStep("lyrics", "done", `${state.lines.length} lines · ${fmtTime(state.songDuration)}`);
    setStep("render", "done", `${state.lines.length} lines`);
  } else {
    state.lines = [];
    SP.screen = "nolyrics";
    SP.lyricError = entry.error || "";
    setStep("lyrics", "fail", "not found");
    setStep("render", "", "waiting");
  }
  state.t = spotifyPosition();
  draw();
  updateTransport();
  renderSpotifyUI();
  updateMeta();
}

function authLost(message) {
  const pos = SP.now ? spotifyPosition() : state.t;
  SP.connected = false;
  SP.auth = null;
  SP.now = null; SP.key = ""; SP.screen = ""; SP.emptySince = 0;
  try { localStorage.removeItem("holo_sp_auth"); } catch (e) { /* ignore */ }
  state.playing = false;
  if (state.audioReady) { try { audioEl.pause(); } catch (e) { /* ignore */ } }
  state.t = state.lines.length ? pos : 0;
  recomputeDuration();
  applyTransportMode();
  renderSpotifyUI();
  updateTransport();
  draw();
  setSpError(message || "Spotify session ended. Press Connect Spotify and sign in again.");
}

function disconnectSpotify() {
  SP.connected = false;
  SP.auth = null;
  SP.now = null; SP.key = ""; SP.screen = ""; SP.emptySince = 0;
  try { localStorage.removeItem("holo_sp_auth"); } catch (e) { /* ignore */ }
  clearSpError();
  // Keep the lyrics that are on screen so the manual player still works.
  state.playing = false;
  if (state.audioReady) { try { audioEl.pause(); } catch (e) { /* ignore */ } }
  state.t = 0;
  recomputeDuration();
  applyTransportMode();
  renderSpotifyUI();
  updateTransport();
  draw();
}

function enterFollow() {
  // Switch to following: clear what is shown and wait for the active source.
  state.playing = false;
  if (state.audioReady) { try { audioEl.pause(); } catch (e) { /* ignore */ } }
  state.lines = []; state.title = ""; state.artist = ""; state.t = 0;
  SP.key = ""; SP.now = null; SP.screen = "waiting"; SP.emptySince = 0; SP.detail = ""; SP.lyricError = ""; SP.retryAt = 0;
  clearSpError();
  resetSteps();
  applyTransportMode();
  renderSpotifyUI();
  updateTransport();
  draw();
  pollActive();
}

function leaveFollow() {
  // Go manual: hold the current line at the current Spotify position.
  if (SP.now) state.t = spotifyPosition();
  state.playing = false;
  if (state.audioReady) { try { audioEl.pause(); } catch (e) { /* ignore */ } }
  recomputeDuration();
  applyTransportMode();
  renderSpotifyUI();
  updateTransport();
  draw();
}

function setFollow(on) {
  on = !!on;
  if (on && SP.source === "account" && !SP.connected) on = false;
  if (on === SP.follow) { $("followChk").checked = SP.follow; renderSpotifyUI(); return; }
  SP.follow = on;
  try { localStorage.setItem("holo_sp_follow", on ? "1" : "0"); } catch (e) { /* ignore */ }
  if (on) enterFollow(); else leaveFollow();
}

function switchSource(src) {
  src = src === "account" ? "account" : "pc";
  if (src === SP.source) return;
  SP.source = src;
  try { localStorage.setItem("holo_source", src); } catch (e) { /* ignore */ }
  clearSpError();
  state.playing = false;
  if (state.audioReady) { try { audioEl.pause(); } catch (e) { /* ignore */ } }
  if (SP.now) state.t = spotifyPosition();
  SP.key = ""; SP.now = null; SP.screen = ""; SP.emptySince = 0; SP.detail = ""; SP.lyricError = ""; SP.retryAt = 0;
  resetSteps();
  recomputeDuration();
  if (isSpotifyMode()) enterFollow();
  else {
    applyTransportMode();
    renderSpotifyUI();
    updateTransport();
    draw();
  }
}

/* ======================================================================
   THIS PC — read the Spotify desktop app through Windows media sessions
   ====================================================================== */
const PC = { polling: false };

async function pollPC() {
  if (SP.source !== "pc" || !SP.follow || PC.polling) return;
  PC.polling = true;
  try {
    const t0 = performance.now();
    const r = await fetch("/api/nowplaying");
    let data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    const t1 = performance.now();
    if (SP.source !== "pc" || !isSpotifyMode()) return;
    if (!r.ok || !data) throw new Error(`The local player reader failed (HTTP ${r.status}).`);
    handlePcPlayer(data, (t0 + t1) / 2);
  } catch (e) {
    if (SP.source === "pc" && SP.follow) setSpError((e && e.message) ? e.message : String(e));
  } finally {
    PC.polling = false;
  }
}

function handlePcPlayer(data, atPerf) {
  if (!isSpotifyMode() || SP.source !== "pc") return;
  if (data.available === false) {
    clearSpError();
    SP.now = null; SP.key = ""; SP.emptySince = 0; SP.retryAt = 0;
    SP.detail = (data.error || "The winrt package is missing") + ". Use Spotify account instead.";
    state.lines = []; state.title = ""; state.artist = ""; state.t = 0;
    if (SP.screen !== "unavailable") {
      SP.screen = "unavailable";
      resetSteps();
      draw(); updateTransport(); renderSpotifyUI();
    }
    return;
  }
  if (data.error) setSpError("Windows media reader: " + data.error);
  if (!data.found || !data.title) {
    clearSpError();
    beginSongGap();
    if (inSongGap(1500)) return;                      // brief gap between two songs
    if (SP.screen !== "waiting" || state.lines.length) spotifyNothing();
    return;
  }
  const title = String(data.title);
  const artist = String(data.artist || "");
  const durationMs = Math.max(0, Math.round((Number(data.duration) || 0) * 1000));
  const progressMs = Math.max(0, Math.round((Number(data.position) || 0) * 1000));
  handlePlayer({
    is_playing: !!data.playing,
    progress_ms: progressMs,
    currently_playing_type: "track",
    item: {
      id: "pc|" + title.toLowerCase() + "|" + artist.toLowerCase(),
      type: "track",
      name: title,
      duration_ms: durationMs,
      artists: artist ? [{ name: artist }] : [],
    },
  }, atPerf);
}

function pollActive() {
  if (SP.source === "pc") pollPC(); else pollSpotify();
}

/* ======================================================================
   UI STATE
   ====================================================================== */
function updateOffsetLabel() {
  const v = SP.offset;
  setText("offsetVal", (v > 0 ? "+" : "") + v.toFixed(1) + " s");
}

/* One place maps the player state to every text on the page. */
function stateTexts() {
  const spOn = isSpotifyMode();
  const pc = SP.source === "pc";
  const out = { now: "", meta: "", stCls: "dot idle", stTitle: "", stDetail: "" };
  const nm = SP.now ? SP.now.name + (SP.now.artist ? " — " + SP.now.artist : "") : "";

  if (!spOn) {
    out.stTitle = "Follow is off · manual preview";
    out.stDetail = pc
      ? "Tick “Follow playback” to follow the Spotify app on this PC."
      : "Tick “Follow playback” to follow your Spotify account again.";
  } else if (SP.screen === "unavailable") {
    out.stCls = "dot warn";
    out.stTitle = "This PC source is not available";
    out.stDetail = SP.detail || "Use Spotify account instead.";
  } else if (SP.now) {
    out.stCls = "dot " + (SP.now.isPlaying ? "on" : "paused");
    if (pc) out.stTitle = SP.now.isPlaying ? "Following Spotify on this PC" : "Spotify on this PC · paused";
    else out.stTitle = SP.now.isPlaying ? "Following Spotify" : "Spotify · paused";
    out.stDetail = SP.now.isPlaying ? `Playing: ${nm}` : `Paused at ${fmtTime(spotifyPosition())}: ${nm}`;
    if (SP.screen === "loading") out.stDetail += " · finding lyrics…";
    else if (SP.screen === "nolyrics") out.stDetail += " · no synced lyrics";
    else if (SP.screen === "trouble") out.stDetail += " · lyrics lookup failed, retrying";
  } else if (SP.screen === "other") {
    out.stCls = "dot warn";
    out.stTitle = "Following Spotify";
    out.stDetail = SP.detail || "Not a music track.";
  } else {
    out.stTitle = pc ? "Following Spotify on this PC" : "Following Spotify";
    out.stDetail = pc
      ? "Waiting for a song. Start playback in the Spotify app on this PC."
      : "Waiting for a song. Start playback in the Spotify app.";
  }

  if (spOn) {
    if (SP.screen === "ready") {
      const ln = currentLine();
      out.now = ln ? ln.text : (state.title ? `♪ ${state.title}` : "…");
      out.meta = `${pc ? "Following the Spotify app on this PC" : "Following Spotify"}: “${state.title}”${state.artist ? " — " + state.artist : ""}. ${state.lines.length} timed lyric lines.`;
    } else if (SP.screen === "loading") {
      out.now = `Finding lyrics for ${state.title || "this song"}…`;
      out.meta = "Finding timed lyrics for the song that is playing…";
    } else if (SP.screen === "nolyrics" || SP.screen === "trouble") {
      out.now = SP.lyricError || `No synced lyrics found for ${state.title || "this song"}.`;
      out.meta = SP.lyricError || "No timed lyrics found for this song on LRCLIB.";
    } else if (SP.screen === "unavailable") {
      out.now = SP.detail || "This PC source is not available. Switch to Spotify account.";
      out.meta = "The local Spotify reader is not available on this computer. Switch to Spotify account, or install the winrt Python package.";
    } else if (SP.screen === "other") {
      out.now = SP.detail || "Spotify is playing something that is not a song.";
      out.meta = "Spotify is playing something that is not a music track.";
    } else {
      out.now = "Waiting for Spotify playback…";
      out.meta = pc
        ? "Waiting for the Spotify app on this PC. Start a song there and the lyrics will follow."
        : "Connected. Start a song in the Spotify app and the lyrics will follow.";
    }
  } else if (state.lines.length) {
    const ln = currentLine();
    out.now = ln ? ln.text : `♪ ${state.title || "Song"}${state.artist ? " — " + state.artist : ""}`;
    out.meta = `Ready: ${state.lines.length} timed lines for “${state.title}”${state.artist ? " — " + state.artist : ""}. Press Play to preview.`;
  } else {
    out.now = pc
      ? "Nothing yet. Start a song in the Spotify app on this PC, or pick a song in step 2."
      : "Nothing yet. Connect Spotify, or pick a song in step 2.";
    out.meta = "No lyrics yet. Connect Spotify, or pick a song.";
  }
  return out;
}

function renderSpotifyUI() {
  const pc = SP.source === "pc";
  $("srcPc").classList.toggle("active", pc);
  $("srcAcct").classList.toggle("active", !pc);
  $("srcPc").setAttribute("aria-selected", pc ? "true" : "false");
  $("srcAcct").setAttribute("aria-selected", pc ? "false" : "true");
  $("pcNote").hidden = !pc;
  $("spSetup").hidden = pc || SP.connected;
  $("spAccount").hidden = pc || !SP.connected;
  const capable = pc || SP.connected;
  $("followState").hidden = !capable;
  $("followBox").hidden = !capable;
  if (capable) {
    $("followChk").checked = SP.follow;
    const t = stateTexts();
    $("stDot").className = t.stCls;
    setText("stTitle", t.stTitle);
    setText("stDetail", t.stDetail);
  }
  refreshNow();
  updateMeta();
}

function currentLine() {
  if (!state.lines.length) return null;
  const idx = lineIndexAt(state.lines, state.t);
  return idx >= 0 ? state.lines[idx] : null;
}

function refreshNow() {
  const spOn = isSpotifyMode();
  if (spOn) state.t = spotifyPosition();
  const t = stateTexts();
  setText("nowLine", t.now);
  setText("badgeSong", state.title ? state.title + (state.artist ? " — " + state.artist : "") : "no song");
  setText("badgeMode", spOn ? "Spotify sync" : "manual");
}

function updateMeta() {
  setText("planMeta", stateTexts().meta);
}

function applyTransportMode() {
  const on = isSpotifyMode();
  ["btnPlay", "btnRestart", "scrub", "audioFile"].forEach((id) => { $(id).disabled = on; });
  const hint = $("audioHint");
  if (on) {
    state.playing = false;
    if (state.audioReady) { try { audioEl.pause(); } catch (e) { /* ignore */ } }
    hint.textContent = "Spotify follow is on. The lyrics move with your Spotify playback; the local player is off.";
  } else {
    hint.textContent = state.audioReady
      ? `Loaded "${state.audioName}". Press Play — the lyrics follow the audio time.`
      : AUDIO_HINT_DEFAULT;
  }
  updatePlayButton();
}

function recomputeDuration() {
  const last = state.lines.length ? state.lines[state.lines.length - 1].t : 0;
  let audioDur = 0;
  if (state.audioReady && audioEl.duration && isFinite(audioEl.duration)) audioDur = audioEl.duration;
  state.duration = Math.max(audioDur, state.songDuration || 0, last + 6, 1);
  $("scrub").max = String(state.duration);
  if (state.t > state.duration) state.t = state.duration;
}

/* ======================================================================
   MANUAL FLOW — song by hand
   ====================================================================== */
function resetSteps() {
  document.querySelectorAll("#steps li").forEach((li) => {
    li.className = "";
    li.querySelector("em").textContent = "waiting";
  });
}

function setStep(name, status, text) {
  const li = document.querySelector(`#steps li[data-step="${name}"]`);
  if (!li) return;
  li.className = status;
  li.querySelector("em").textContent = text || status;
}

function failActiveStep() {
  const li = document.querySelector("#steps li.active");
  if (li) {
    li.className = "fail";
    li.querySelector("em").textContent = "failed";
  }
}

function setError(msg) {
  const b = $("errorBox");
  b.textContent = msg;
  b.hidden = false;
}

function clearError() {
  const b = $("errorBox");
  b.hidden = true;
  b.textContent = "";
}

async function runShow() {
  if (state.busy) return;
  clearError();
  const track = $("track").value.trim();
  const artist = $("artist").value.trim();
  if (!track) { setError("Enter a song title first."); $("track").focus(); return; }
  saveSettings();
  // A manual lookup switches follow off (the source stays selected).
  if (isSpotifyMode()) {
    SP.follow = false;
    try { localStorage.setItem("holo_sp_follow", "0"); } catch (e) { /* ignore */ }
    $("followChk").checked = false;
  }
  state.busy = true;
  $("btn-show").disabled = true;
  resetSteps();
  state.playing = false;
  if (state.audioReady) { try { audioEl.pause(); } catch (e) { /* ignore */ } }
  applyTransportMode();
  try {
    setStep("lyrics", "active", "searching LRCLIB…");
    const lr = await fetch(`/api/lyrics?track=${encodeURIComponent(track)}&artist=${encodeURIComponent(artist)}`);
    let lyd;
    try { lyd = await lr.json(); } catch (e) { throw new Error("The lyrics service gave an unreadable reply."); }
    if (!lr.ok) throw new Error(lyd.error || "Lyrics lookup failed.");
    setStep("lyrics", "done", `${lyd.lines.length} lines · ${fmtTime(lyd.duration || 0)}`);
    setStep("render", "active", "building lyric display…");
    await sleep(120);
    state.lines = lyd.lines;
    state.title = lyd.track || track;
    state.artist = lyd.artist || artist;
    state.songDuration = Number(lyd.duration) || 0;
    state.t = 0;
    recomputeDuration();
    setStep("render", "done", `${lyd.lines.length} lines`);
    applyTransportMode();
    updateTransport();
    draw();
  } catch (err) {
    failActiveStep();
    setError((err && err.message) ? err.message : String(err));
  } finally {
    state.busy = false;
    $("btn-show").disabled = false;
    renderSpotifyUI();
  }
}

/* ======================================================================
   PLAYBACK + TRANSPORT (manual preview)
   ====================================================================== */
function updatePlayButton() {
  const txt = state.playing ? "Pause" : "Play";
  if ($("btnPlay").textContent !== txt) $("btnPlay").textContent = txt;
}

function updateTransport() {
  const dur = state.duration || 0;
  const t = clamp(state.t, 0, dur);
  setText("timeLabel", `${fmtTime(t)} / ${fmtTime(dur)}`);
  if (!scrubbing) $("scrub").value = String(t);
  refreshNow();
  updatePlayButton();
}

function stopPlayback(pauseAudio) {
  state.playing = false;
  if (pauseAudio && state.audioReady) { try { audioEl.pause(); } catch (e) { /* ignore */ } }
  updatePlayButton();
}

function togglePlay() {
  if (isSpotifyMode()) return;
  if (!state.lines.length) { setError("Load lyrics first: connect Spotify or pick a song."); return; }
  clearError();
  if (state.playing) { stopPlayback(true); return; }
  if (state.t >= state.duration - 0.05) state.t = 0;
  state.playing = true;
  state.lastNow = performance.now();
  if (state.audioReady) {
    try {
      if (Math.abs((audioEl.currentTime || 0) - state.t) > 0.25) audioEl.currentTime = state.t;
      const pr = audioEl.play();
      if (pr && pr.catch) pr.catch(() => {});
    } catch (e) { /* ignore */ }
  }
  updatePlayButton();
}

function restartPlayback() {
  if (isSpotifyMode() || !state.lines.length) return;
  state.t = 0;
  state.lastNow = performance.now();
  if (state.audioReady) { try { audioEl.currentTime = 0; } catch (e) { /* ignore */ } }
  updateTransport();
  draw();
}

/* ======================================================================
   MAIN LOOP
   ====================================================================== */
let lastRafTick = 0;
let lastPollAt = 0;
let lastBgTick = 0;

/* Runs from the worker ticker: keeps the loop and Spotify poll alive in a
   hidden tab, where requestAnimationFrame is paused and page timers slow. */
function backgroundTick() {
  const now = performance.now();
  if (now - lastRafTick > 120 && now - lastBgTick >= 25) {
    lastBgTick = now;
    tick(now);
  }
  // The PC reader is local and fast: check it 4 times a second so a new song
  // is seen quickly. The Spotify Web API keeps a 1 second poll.
  const pollEvery = SP.source === "pc" ? 250 : 1000;
  if (now - lastPollAt >= pollEvery) {
    lastPollAt = now;
    if (isSpotifyMode()) pollActive();
  }
}

function tick(now) {
  const dt = Math.min(1, Math.max(0, (now - state.lastNow) / 1000));
  state.lastNow = now;
  if (isSpotifyMode()) {
    state.t = spotifyPosition();
    draw();
    updateTransport();
    espPump();
    return;
  }
  if (state.lines.length && state.playing) {
    if (state.audioReady) state.t = audioEl.currentTime || 0;
    else state.t += dt;
    if (state.t >= state.duration) { state.t = state.duration; stopPlayback(true); }
  }
  draw();
  updateTransport();
  espPump();
}

function frame(now) {
  lastRafTick = performance.now();
  tick(now);
  requestAnimationFrame(frame);
}

/* ======================================================================
   SONG SEARCH (Deezer catalog via local server, iTunes fallback)
   ====================================================================== */
const searchState = { items: [], active: -1, controller: null, timer: null, open: false, reqId: 0 };

function cancelSearchWork() {
  if (searchState.timer) { clearTimeout(searchState.timer); searchState.timer = null; }
  if (searchState.controller) {
    try { searchState.controller.abort(); } catch (e) { /* ignore */ }
    searchState.controller = null;
  }
  searchState.reqId++;
}

function closeSearch() {
  searchState.open = false;
  searchState.active = -1;
  const box = $("songResults");
  box.hidden = true;
  box.querySelectorAll(".result.active").forEach((r) => r.classList.remove("active"));
  box.querySelectorAll('.result[aria-selected="true"]').forEach((r) => r.setAttribute("aria-selected", "false"));
  const s = $("songSearch");
  s.setAttribute("aria-expanded", "false");
  s.removeAttribute("aria-activedescendant");
}

function resetSearch() {
  cancelSearchWork();
  searchState.items = [];
  $("songResults").innerHTML = "";
  closeSearch();
}

function renderSearchMessage(text, isError) {
  const box = $("songResults");
  box.innerHTML = "";
  searchState.active = -1;
  $("songSearch").removeAttribute("aria-activedescendant");
  const d = document.createElement("div");
  d.className = "results-msg";
  if (isError) d.style.color = "#ffb3c2";
  d.textContent = text;
  box.appendChild(d);
  box.hidden = false;
  searchState.open = true;
  $("songSearch").setAttribute("aria-expanded", "true");
}

function setActiveResult(i) {
  const rows = $("songResults").querySelectorAll(".result");
  if (!rows.length) return;
  searchState.active = Math.max(0, Math.min(rows.length - 1, i));
  rows.forEach((r, k) => {
    const on = k === searchState.active;
    r.classList.toggle("active", on);
    r.setAttribute("aria-selected", on ? "true" : "false");
  });
  const cur = rows[searchState.active];
  if (cur) {
    if (cur.id) $("songSearch").setAttribute("aria-activedescendant", cur.id);
    if (cur.scrollIntoView) cur.scrollIntoView({ block: "nearest" });
  }
}

function renderResults(items) {
  const box = $("songResults");
  box.innerHTML = "";
  searchState.items = Array.isArray(items) ? items : [];
  searchState.active = -1;
  $("songSearch").removeAttribute("aria-activedescendant");
  if (!searchState.items.length) {
    renderSearchMessage("No songs found. Check the spelling or type the title and artist below.");
    return;
  }
  searchState.items.forEach((it, i) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "result";
    row.id = "song-opt-" + i;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", "false");
    row.tabIndex = -1;
    if (it.artwork) {
      const img = document.createElement("img");
      img.src = it.artwork;
      img.alt = "";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      row.appendChild(img);
    } else {
      const ph = document.createElement("span");
      ph.className = "noart";
      ph.textContent = "\u266A";
      row.appendChild(ph);
    }
    const meta = document.createElement("span");
    meta.className = "meta";
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = it.track;
    const s = document.createElement("span");
    s.className = "s";
    s.textContent = [it.artist, it.album, it.year].filter(Boolean).join(" \u00B7 ");
    meta.appendChild(t);
    meta.appendChild(s);
    row.appendChild(meta);
    if (it.duration) {
      const d = document.createElement("span");
      d.className = "d";
      d.textContent = fmtTime(it.duration);
      row.appendChild(d);
    }
    row.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the search box
    row.addEventListener("click", () => chooseSong(i));
    row.addEventListener("mousemove", () => setActiveResult(i));
    box.appendChild(row);
  });
  box.hidden = false;
  searchState.open = true;
  $("songSearch").setAttribute("aria-expanded", "true");
}

function chooseSong(i) {
  const it = searchState.items[i];
  if (!it) return;
  resetSearch();
  $("track").value = it.track;
  $("artist").value = it.artist;
  saveSettings();
  $("songSearch").value = `${it.track} \u2014 ${it.artist}`;
  $("searchClear").hidden = false;
  $("searchStatus").hidden = false;
  $("searchStatus").textContent =
    `Selected: ${it.track} \u2014 ${it.artist}${it.album ? " \u00B7 " + it.album : ""}${it.year ? " (" + it.year + ")" : ""}. Now press Show lyrics.`;
  clearError();
}

async function runSearch(q) {
  const term = String(q || "").trim();
  if (term.length < 2) {
    resetSearch();
    return;
  }
  if (searchState.controller) {
    try { searchState.controller.abort(); } catch (e) { /* ignore */ }
  }
  const ctrl = new AbortController();
  searchState.controller = ctrl;
  const reqId = ++searchState.reqId;
  searchState.items = [];
  searchState.active = -1;
  renderSearchMessage("Searching\u2026");
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(term)}`, { signal: ctrl.signal });
    let data;
    try { data = await res.json(); } catch (e) { data = {}; }
    if (reqId !== searchState.reqId) return;
    if (!res.ok) {
      searchState.items = [];
      renderSearchMessage(data.error || "Song search failed.", true);
      return;
    }
    renderResults(data.results || []);
  } catch (e) {
    if (e && e.name === "AbortError") return;
    if (reqId !== searchState.reqId) return;
    searchState.items = [];
    renderSearchMessage("Could not search right now. Check your internet connection.", true);
  } finally {
    if (searchState.controller === ctrl) searchState.controller = null;
  }
}

function onSearchInput() {
  const q = $("songSearch").value;
  $("searchClear").hidden = !q;
  $("searchStatus").hidden = true;
  cancelSearchWork();
  searchState.items = [];
  searchState.active = -1;
  if (q.trim().length < 2) {
    resetSearch();
    return;
  }
  searchState.timer = setTimeout(() => { searchState.timer = null; runSearch(q); }, 220);
}

function saveSettings() {
  try {
    ["track", "artist"].forEach((k) => localStorage.setItem("holo_" + k, $(k).value));
  } catch (e) { /* storage may be blocked */ }
}

/* ======================================================================
   EVENTS + INIT
   ====================================================================== */

/* ---------- display view: flips + real 1.3 inch size ---------- */
const DISPLAY_MM = 23.4;       // 1.3 inch diagonal (33 mm) = 23.4 mm square active area
const CARD_SHORT_MM = 53.98;   // bank card short edge (ISO ID-1)
const VIEW = { flipH: false, flipV: false, pxPerMm: 0, anim: "" };   // pxPerMm 0 = automatic default; anim = "", "globe", "solar" or "suit"
const ANIM_MODES = ["", "globe", "solar", "suit"];
const ANIM_LABELS = { "": "Lyrics", globe: "Globe", solar: "Solar", suit: "Suit" };

function defaultPxPerMm() {
  // Phones: about 5.5 CSS px per mm (on phones, CSS mm is much smaller than a real mm).
  // Desktop: CSS mm (96 px per inch).
  const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  return coarse ? 5.5 : 96 / 25.4;
}

function pxPerMm() { return VIEW.pxPerMm > 0 ? VIEW.pxPerMm : defaultPxPerMm(); }

/* Mirror the screen on each axis and set the real-size width. */
function applyView() {
  canvas.classList.toggle("flip-h", VIEW.flipH);
  canvas.classList.toggle("flip-v", VIEW.flipV);
  document.documentElement.style.setProperty("--screen-w", (DISPLAY_MM * pxPerMm()).toFixed(2) + "px");
  document.querySelectorAll(".flip-btn").forEach((b) => {
    const on = b.dataset.axis === "v" ? VIEW.flipV : VIEW.flipH;
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  if ($("animSel")) $("animSel").value = VIEW.anim;
  if ($("btnAnim")) {
    const label = ANIM_LABELS[VIEW.anim] || "Lyrics";
    $("btnAnim").textContent = label;
    $("btnAnim").setAttribute("aria-label", "Screen animation: " + label + ". Press to change.");
  }
}

/* Screen animation: "", "globe", "solar" or "suit" (shown over the lyrics). */
function setAnim(mode) {
  VIEW.anim = ANIM_MODES.includes(mode) ? mode : "";
  if (VIEW.anim === "globe") globe.failed = false;   // try the texture again
  if (VIEW.anim === "suit" && suit.failed) { suit.frames = []; suit.failed = false; }
  globe.last = 0;
  solar.last = 0;
  suit.last = 0;
  applyView();
  draw();
  updateTransport();
}

function cycleAnim() {
  const i = ANIM_MODES.indexOf(VIEW.anim);
  setAnim(ANIM_MODES[(i + 1) % ANIM_MODES.length]);
}

function toggleFlip(axis) {
  if (axis === "v") VIEW.flipV = !VIEW.flipV; else VIEW.flipH = !VIEW.flipH;
  try {
    localStorage.setItem("holo_flip_h", VIEW.flipH ? "1" : "0");
    localStorage.setItem("holo_flip_v", VIEW.flipV ? "1" : "0");
  } catch (e) { /* storage may be blocked */ }
  applyView();
}

/* Size calibration: move the bar until it matches a bank card's short edge (54 mm). */
let calSaved = 0;

function updateCal() {
  const p = pxPerMm();
  setText("calRead", `${DISPLAY_MM} mm = ${Math.round(DISPLAY_MM * p)} px`);
  $("calBar").style.width = Math.round(CARD_SHORT_MM * p) + "px";
}

function openSizeCal() {
  if (!$("sizeCal").hidden) return;
  calSaved = VIEW.pxPerMm;
  VIEW.pxPerMm = pxPerMm();
  $("sizeCal").hidden = false;
  document.body.classList.add("cal-open");
  updateCal();
  applyView();
  $("sizeCal").focus();
}

function closeSizeCal(save) {
  if ($("sizeCal").hidden) return;
  $("sizeCal").hidden = true;
  document.body.classList.remove("cal-open");
  if (save) {
    try {
      if (VIEW.pxPerMm > 0) localStorage.setItem("holo_px_per_mm", String(VIEW.pxPerMm));
      else localStorage.removeItem("holo_px_per_mm");
    } catch (e) { /* storage may be blocked */ }
  } else {
    VIEW.pxPerMm = calSaved;
  }
  applyView();
  if (isScreenOnly()) $("btnSize").focus();
}

/* Smallest/largest size that still fits the bar inside the dialog. */
function calRange() {
  const fit = (Math.min(window.innerWidth * 0.92, 420) - 44) / CARD_SHORT_MM;
  return [2.5, Math.max(2.6, Math.min(6.5, fit))];
}

function stepCal(factor) {
  const [lo, hi] = calRange();
  VIEW.pxPerMm = clamp(pxPerMm() * factor, lo, hi);
  updateCal();
  applyView();
}

function resetCal() {
  VIEW.pxPerMm = 0;   // automatic default
  updateCal();
  applyView();
}

/* Screen-only view: hides everything but the simulated screen (cube on a phone). */
let savedScrollY = 0;

function isScreenOnly() { return document.body.classList.contains("screen-only"); }

function setScreenOnly(on, requestFS) {
  on = !!on;
  if (on === isScreenOnly()) return;
  if (on) savedScrollY = window.scrollY || 0;
  document.body.classList.toggle("screen-only", on);
  if (!on) closeSizeCal(false);
  $("screenExit").hidden = !on;
  $("btnFull").textContent = on ? "Exit full screen" : "Full screen";
  try {
    const u = new URL(location.href);
    if (on) u.searchParams.set("screen", "1"); else u.searchParams.delete("screen");
    history.replaceState({}, "", u.pathname + u.search + u.hash);
  } catch (e) { /* keep the URL as it is */ }
  try {
    if (on) {
      if (requestFS && document.documentElement.requestFullscreen && !document.fullscreenElement) {
        const pr = document.documentElement.requestFullscreen();
        if (pr && pr.catch) pr.catch(() => { /* the black CSS view still fills the screen */ });
      }
    } else if (document.fullscreenElement && document.exitFullscreen) {
      const pr = document.exitFullscreen();
      if (pr && pr.catch) pr.catch(() => { /* ignore */ });
    }
  } catch (e) { /* ignore */ }
  if (!on) window.scrollTo(0, savedScrollY);
  draw();
  updateTransport();
}

function bindEvents() {
  $("spConnect").addEventListener("click", connectSpotify);
  $("spClient").addEventListener("keydown", (e) => { if (e.key === "Enter") connectSpotify(); });
  $("spCopy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(redirectUri());
      $("spCopy").textContent = "Copied";
    } catch (e) {
      $("spCopy").textContent = "Copy failed";
    }
    setTimeout(() => { $("spCopy").textContent = "Copy"; }, 1200);
  });
  $("spDisconnect").addEventListener("click", disconnectSpotify);
  $("btnFull").addEventListener("click", () => setScreenOnly(!isScreenOnly(), true));
  $("btnEsp").addEventListener("click", onEspButton);
  $("screenExit").addEventListener("click", () => setScreenOnly(false));
  canvas.addEventListener("click", () => { if (isScreenOnly()) setScreenOnly(false); });
  document.querySelectorAll(".flip-btn").forEach((b) => {
    b.addEventListener("click", () => toggleFlip(b.dataset.axis === "v" ? "v" : "h"));
  });
  $("animSel").addEventListener("change", () => setAnim($("animSel").value));
  $("btnAnim").addEventListener("click", cycleAnim);
  $("btnSize").addEventListener("click", openSizeCal);
  $("calMinus").addEventListener("click", () => stepCal(0.97));
  $("calPlus").addEventListener("click", () => stepCal(1.03));
  $("calReset").addEventListener("click", resetCal);
  $("calDone").addEventListener("click", () => closeSizeCal(true));
  $("calCancel").addEventListener("click", () => closeSizeCal(false));
  window.addEventListener("resize", () => {
    if ($("sizeCal").hidden) return;
    const [lo, hi] = calRange();
    const v = clamp(pxPerMm(), lo, hi);
    if (v !== pxPerMm()) { VIEW.pxPerMm = v; updateCal(); applyView(); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("sizeCal").hidden) { closeSizeCal(false); return; }
    if (isScreenOnly()) setScreenOnly(false);
  });
  // Leaving real full screen with Esc or the back gesture also leaves the screen-only view.
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && isScreenOnly()) setScreenOnly(false); });
  $("srcPc").addEventListener("click", () => switchSource("pc"));
  $("srcAcct").addEventListener("click", () => switchSource("account"));
  $("followChk").addEventListener("change", () => setFollow($("followChk").checked));
  $("offsetRange").addEventListener("input", () => {
    SP.offset = clamp(parseFloat($("offsetRange").value) || 0, -2, 2);
    updateOffsetLabel();
    try { localStorage.setItem("holo_sp_offset", String(SP.offset)); } catch (e) { /* ignore */ }
    updateTransport();
    draw();
  });

  $("btn-show").addEventListener("click", runShow);
  ["track", "artist"].forEach((id) => {
    $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") runShow(); });
    $(id).addEventListener("input", () => { $("searchStatus").hidden = true; });
    $(id).addEventListener("change", saveSettings);
  });

  const songSearch = $("songSearch");
  songSearch.addEventListener("input", onSearchInput);
  songSearch.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!searchState.items.length) return;
      const rows = $("songResults").querySelectorAll(".result");
      if (!rows.length) return;
      e.preventDefault();
      if (!searchState.open) {
        $("songResults").hidden = false;
        searchState.open = true;
        songSearch.setAttribute("aria-expanded", "true");
      }
      const n = rows.length;
      let next;
      if (e.key === "ArrowDown") next = searchState.active < 0 ? 0 : (searchState.active + 1) % n;
      else next = searchState.active <= 0 ? n - 1 : searchState.active - 1;
      setActiveResult(next);
    } else if (e.key === "Enter") {
      if (searchState.open && searchState.items.length) {
        e.preventDefault();
        chooseSong(searchState.active >= 0 ? searchState.active : 0);
      }
    } else if (e.key === "Escape") {
      resetSearch();
    }
  });
  songSearch.addEventListener("focus", () => {
    if (searchState.items.length && songSearch.value.trim().length >= 2 && !searchState.open) {
      $("songResults").hidden = false;
      searchState.open = true;
      songSearch.setAttribute("aria-expanded", "true");
    }
  });
  document.querySelector(".search-wrap").addEventListener("focusout", (e) => {
    const wrap = e.currentTarget;
    if (e.relatedTarget && wrap.contains(e.relatedTarget)) return;
    closeSearch();
  });
  $("searchClear").addEventListener("click", () => {
    resetSearch();
    songSearch.value = "";
    $("searchClear").hidden = true;
    $("searchStatus").hidden = true;
    songSearch.focus();
  });
  document.addEventListener("mousedown", (e) => {
    if (!searchState.open) return;
    if (e.target && e.target.closest && e.target.closest(".search-wrap")) return;
    closeSearch();
  });

  $("btnPlay").addEventListener("click", togglePlay);
  $("btnRestart").addEventListener("click", restartPlayback);

  $("scrub").addEventListener("input", () => {
    if (isSpotifyMode()) return;
    scrubbing = true;
    const v = parseFloat($("scrub").value) || 0;
    state.t = clamp(v, 0, state.duration || 0);
    if (state.audioReady) { try { audioEl.currentTime = state.t; } catch (e) { /* ignore */ } }
    state.lastNow = performance.now();
    updateTransport();
    draw();
  });
  $("scrub").addEventListener("change", () => { scrubbing = false; });
  $("scrub").addEventListener("pointerup", () => { scrubbing = false; });

  $("audioFile").addEventListener("change", () => {
    if (isSpotifyMode()) { $("audioFile").value = ""; return; }
    const f = $("audioFile").files && $("audioFile").files[0];
    stopPlayback(true);
    if (!f) {
      state.audioReady = false;
      state.audioName = "";
      audioEl.removeAttribute("src");
      audioEl.load();
      recomputeDuration();
      applyTransportMode();
      updateTransport();
      return;
    }
    state.audioName = f.name;
    state.audioReady = false;
    audioEl.src = URL.createObjectURL(f);
    audioEl.load();
    $("audioHint").textContent = `Loaded "${f.name}". Press Play — the lyrics follow the audio time.`;
  });

  audioEl.addEventListener("loadedmetadata", () => {
    state.audioReady = true;
    if (!isSpotifyMode()) { recomputeDuration(); updateTransport(); }
    if (state.playing && !isSpotifyMode()) {
      const pr = audioEl.play();
      if (pr && pr.catch) pr.catch(() => {});
    }
  });
  audioEl.addEventListener("ended", () => {
    state.playing = false;
    state.t = state.duration;
    updatePlayButton();
    updateTransport();
  });
  audioEl.addEventListener("error", () => {
    if (!state.audioName) return;
    state.audioReady = false;
    $("audioHint").textContent = "Could not load that audio file. Try an MP3 or WAV file.";
  });
}

async function initSpotify() {
  try {
    SP.clientId = localStorage.getItem("holo_sp_client") || "";
    const a = JSON.parse(localStorage.getItem("holo_sp_auth") || "null");
    if (a && a.access_token) { SP.auth = a; SP.connected = true; if (a.client_id) SP.clientId = a.client_id; }
    const f = localStorage.getItem("holo_sp_follow");
    SP.follow = f === null ? true : f === "1";
    const off = parseFloat(localStorage.getItem("holo_sp_offset") || "0");
    if (isFinite(off)) SP.offset = clamp(off, -2, 2);
    SP.source = localStorage.getItem("holo_source") === "account" ? "account" : "pc";
  } catch (e) { /* ignore bad storage */ }
  $("spClient").value = SP.clientId || "";
  $("followChk").checked = SP.follow;
  $("offsetRange").value = String(SP.offset);
  updateOffsetLabel();

  let cbErr = null;
  try { cbErr = await handleSpotifyCallback(); } catch (e) { cbErr = (e && e.message) ? e.message : String(e); }
  if (cbErr === "") {
    // just connected: follow the account from now on
    SP.source = "account";
    SP.follow = true;
    try {
      localStorage.setItem("holo_source", "account");
      localStorage.setItem("holo_sp_follow", "1");
    } catch (e) { /* ignore */ }
    $("followChk").checked = true;
  }
  if (isSpotifyMode()) {
    enterFollow();
  } else {
    applyTransportMode();
    renderSpotifyUI();
    updateTransport();
    draw();
  }
  if (cbErr) setSpError(cbErr);
}

async function init() {
  bindEvents();
  try {
    ["track", "artist"].forEach((k) => {
      const v = localStorage.getItem("holo_" + k);
      if (v !== null) $(k).value = v;
    });
    // drop keys left by the old AI version of the app
    ["apiKey", "provider", "model", "baseUrl", "style", "rememberKey"].forEach((k) => localStorage.removeItem("holo_" + k));
    VIEW.flipH = localStorage.getItem("holo_flip_h") === "1";
    VIEW.flipV = localStorage.getItem("holo_flip_v") === "1";
    const pm = parseFloat(localStorage.getItem("holo_px_per_mm") || "0");
    if (isFinite(pm) && pm > 0) VIEW.pxPerMm = clamp(pm, 2.5, 6.5);
  } catch (e) { /* storage may be blocked */ }
  applyView();
  initEsp();
  loadSuit();                 // get the suit frames ready before the user picks them
  $("spRedirect").textContent = redirectUri();
  resetSteps();
  state.lastNow = performance.now();
  draw();
  requestAnimationFrame(frame);
  // Canvas text needs the web font: draw again as soon as Indie Flower is ready.
  if (document.fonts && document.fonts.load) {
    document.fonts.load(fontCss(FONT_PX), "Lyrics").then(() => { draw(); updateTransport(); }).catch(() => { /* keep the fallback font */ });
  }
  // Worker ticker: keeps the loop and Spotify poll alive in a hidden tab.
  lastPollAt = performance.now();
  Ticker.init(backgroundTick);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && isSpotifyMode()) pollActive();
  });
  if (new URLSearchParams(location.search).get("screen") === "1") setScreenOnly(true);
  await initSpotify();
}

init();
