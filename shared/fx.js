// Little bits of fun shared by every game: confetti, toasts, sounds, buzz.

const MUTE_KEY = "sgr:mute";
export const isMuted = () => localStorage.getItem(MUTE_KEY) === "1";
export const setMuted = (m) => localStorage.setItem(MUTE_KEY, m ? "1" : "0");

// ---------- sound (tiny WebAudio synth, no files) ----------
let ac = null;
function ctx() {
  if (isMuted()) return null;
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === "suspended") ac.resume();
    return ac;
  } catch { return null; }
}
// iOS/Chrome only allow audio after a tap: unlock on first touch.
addEventListener("pointerdown", () => { if (!isMuted()) ctx(); }, { once: true, capture: true });

function tone(freq, dur = 0.12, type = "sine", vol = 0.15, delay = 0) {
  const a = ctx(); if (!a) return;
  const t = a.currentTime + delay;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(a.destination); o.start(t); o.stop(t + dur);
}
function noise(dur = 0.05, vol = 0.25, delay = 0, freq = 2000) {
  const a = ctx(); if (!a) return;
  const t = a.currentTime + delay;
  const buf = a.createBuffer(1, Math.max(1, a.sampleRate * dur), a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  const src = a.createBufferSource(); src.buffer = buf;
  const f = a.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = freq;
  const g = a.createGain(); g.gain.value = vol;
  src.connect(f).connect(g).connect(a.destination); src.start(t);
}
export const sfx = {
  tap: () => tone(660, 0.05, "triangle", 0.08),
  roll: () => { for (let i = 0; i < 6; i++) noise(0.04, 0.35, i * 0.055, 1500 + Math.random() * 1500); },
  card: () => noise(0.06, 0.3, 0, 3500),
  score: () => { tone(523, 0.1, "triangle"); tone(784, 0.15, "triangle", 0.15, 0.08); },
  zero: () => tone(196, 0.2, "sawtooth", 0.06),
  win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.25, "triangle", 0.15, i * 0.11)),
  lose: () => [392, 330, 262, 196].forEach((f, i) => tone(f, 0.3, "sawtooth", 0.06, i * 0.16)),
  big: () => [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.18, "square", 0.07, i * 0.07)),
  turn: () => { tone(880, 0.08, "sine", 0.1); tone(1175, 0.12, "sine", 0.1, 0.09); },
  // Storm Neighbors: a rolling thunderclap, and a splash when water reaches a house
  thunder: (k = 1) => { noise(0.9, 0.5 * k, 0, 120); noise(0.6, 0.35 * k, 0.15, 80); noise(1.2, 0.25 * k, 0.35, 60); },
  splash: () => { noise(0.25, 0.3, 0, 900); tone(330, 0.15, "sine", 0.06, 0.02); },
};

export const buzz = (ms = 15) => { try { navigator.vibrate && navigator.vibrate(ms); } catch {} };

// ---------- toast ----------
export function toast(html, cls = "") {
  const t = document.createElement("div");
  t.className = `toast ${cls}`;
  t.innerHTML = html;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 1700);
}

// ---------- confetti ----------
export function confetti(count = 140) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const c = document.createElement("canvas");
  c.className = "confetti";
  const dpr = devicePixelRatio || 1;
  c.width = innerWidth * dpr; c.height = innerHeight * dpr;
  document.body.appendChild(c);
  const g = c.getContext("2d"); g.scale(dpr, dpr);
  const colors = ["#f5b83d", "#ff6b6b", "#4fd18b", "#3d8bfd", "#c77dff", "#ffffff"];
  const ps = Array.from({ length: count }, () => ({
    x: innerWidth / 2 + (Math.random() - .5) * 80, y: innerHeight * .35,
    vx: (Math.random() - .5) * 12, vy: -Math.random() * 13 - 4,
    r: Math.random() * Math.PI, vr: (Math.random() - .5) * .4,
    w: 6 + Math.random() * 6, h: 4 + Math.random() * 4, col: colors[(Math.random() * colors.length) | 0],
  }));
  const start = performance.now();
  (function frame(now) {
    const t = now - start;
    g.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of ps) {
      p.vy += 0.35; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.col;
      g.globalAlpha = Math.max(0, 1 - t / 2800); g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); g.restore();
    }
    if (t < 2800) requestAnimationFrame(frame); else c.remove();
  })(start);
}

// ---------- modal ----------
export function modal(html, closeLabel = "Got it") {
  const m = document.createElement("div");
  m.className = "modal";
  m.innerHTML = `<div class="sheet">${html}<button class="primary big close">${closeLabel}</button></div>`;
  m.addEventListener("click", (e) => { if (e.target === m || e.target.classList.contains("close")) m.remove(); });
  document.body.appendChild(m);
}
