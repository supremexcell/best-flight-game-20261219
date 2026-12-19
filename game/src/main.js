// SKYLANE: Ring Runner — input, loop, screens and shot staging.
//
// The flight rules live in flight.js; this file only feeds input
// into them, reacts to their events (sound, particles, screens),
// and stages the deterministic ?shot= scenes the entry
// screenshots are rendered from.

import { COURSES, generateCourse } from './course.js';
import { createFlight, stepFlight, scoreBreakdown, altitudeAgl } from './flight.js';
import { drawScene, drawTitle, drawVictory, drawCrash, LAYOUT, W, H } from './render.js';
import { initAudio, setEngine, sfx, toggleMute } from './audio.js';
import { clamp, mulberry32 } from './random.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const params = new URLSearchParams(location.search);
const seed = Number(params.get('seed') || 20261219) >>> 0;
const shot = params.get('shot');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let view = { scale: 1, ox: 0, oy: 0 };
function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
  view.scale = Math.min(canvas.width / W, canvas.height / H);
  view.ox = (canvas.width - W * view.scale) / 2;
  view.oy = (canvas.height - H * view.scale) / 2;
}
window.addEventListener('resize', resize);
resize();

function toLogical(ev) {
  const rect = canvas.getBoundingClientRect();
  const px = ((ev.clientX - rect.left) / rect.width) * canvas.width;
  const py = ((ev.clientY - rect.top) / rect.height) * canvas.height;
  return { x: (px - view.ox) / view.scale, y: (py - view.oy) / view.scale };
}

function loadBests() {
  try {
    return JSON.parse(localStorage.getItem('skylane-bests') || '[]');
  } catch {
    return [];
  }
}

function saveBest(courseId, total) {
  const bests = loadBests();
  if (!bests[courseId] || total > bests[courseId]) {
    bests[courseId] = total;
    try {
      localStorage.setItem('skylane-bests', JSON.stringify(bests));
    } catch {
      /* storage unavailable: scores simply do not persist */
    }
  }
  return bests;
}

let screen = 'title';
let courseId = 0;
let state = null;
let particles = [];
let shake = 0;
let warnTimer = 0;
let frameTime = 0;
const keys = new Set();
let drag = null;

function startCourse(id) {
  courseId = id;
  const course = generateCourse(id, seed);
  state = createFlight(course);
  particles = [];
  shake = 0;
  screen = 'flying';
  statusEl.textContent = `${course.def.name}: fly through ${course.rings.length} rings, then land on the runway.`;
}

function demoState() {
  const course = generateCourse(0, seed);
  const s = createFlight(course);
  stageCover(s);
  return s;
}

function stageCover(s) {
  const ring = s.course.rings[3];
  s.x = ring.x - ring.nx * 300;
  s.z = ring.z - ring.nz * 300;
  s.y = ring.y + 14;
  s.heading = Math.atan2(ring.nx, ring.nz);
  s.roll = 0.34;
  s.pitch = 0.03;
  s.speed = 124;
  s.throttle = 0.78;
  s.ringIndex = 3;
  s.ringsHit = 3;
  s.score = 3000;
  s.time = 64;
  s.fuel = 76;
  s.vy = 1.8;
}

function stageVictory() {
  const course = generateCourse(0, seed);
  const s = createFlight(course);
  const rw = course.runway;
  s.x = rw.x + rw.dirX * 180;
  s.z = rw.z + rw.dirZ * 180;
  s.y = rw.elev + 1.2;
  s.heading = rw.heading;
  s.speed = 66;
  s.vy = -1.1;
  s.roll = 0.02;
  s.ringIndex = course.rings.length;
  s.ringsHit = course.rings.length;
  s.score = course.rings.length * 1000;
  s.time = 121;
  s.fuel = 34;
  s.status = 'landed';
  s.landingGrade = 'Greased';
  return s;
}

function stageDusk() {
  const course = generateCourse(2, seed);
  const s = createFlight(course);
  const rw = course.runway;
  s.x = rw.x - rw.dirX * 520;
  s.z = rw.z - rw.dirZ * 520;
  s.y = rw.elev + 95;
  s.heading = rw.heading;
  s.pitch = -0.06;
  s.roll = -0.08;
  s.speed = 86;
  s.throttle = 0.34;
  s.ringIndex = course.rings.length;
  s.ringsHit = course.rings.length;
  s.score = course.rings.length * 1000;
  s.time = 168;
  s.fuel = 12;
  s.vy = -2.4;
  return s;
}

// Deterministic screenshot staging: frozen flight states rendered
// by the same code path as live play.
if (shot === 'cover') {
  state = demoState();
  screen = 'shot';
} else if (shot === 'title') {
  state = demoState();
  screen = 'title';
} else if (shot === 'victory') {
  state = stageVictory();
  screen = 'victory';
} else if (shot === 'dusk') {
  state = stageDusk();
  screen = 'shot';
} else {
  state = demoState();
  screen = 'title';
}

function readInput() {
  let roll = 0;
  let pitch = 0;
  let throttleDelta = 0;
  if (keys.has('ArrowLeft') || keys.has('KeyA')) roll -= 1;
  if (keys.has('ArrowRight') || keys.has('KeyD')) roll += 1;
  if (keys.has('ArrowUp')) pitch += 1;
  if (keys.has('ArrowDown')) pitch -= 1;
  if (keys.has('KeyW') || keys.has('ShiftLeft') || keys.has('ShiftRight')) throttleDelta += 1;
  if (keys.has('KeyS') || keys.has('ControlLeft') || keys.has('ControlRight')) throttleDelta -= 1;
  if (drag) {
    roll = clamp(drag.dx / 110, -1, 1);
    pitch = clamp(-drag.dy / 110, -1, 1);
  }
  return { roll, pitch, throttleDelta };
}

function burst(x, y, z, color) {
  const rng = mulberry32((Math.floor(frameTime * 60) + 7) >>> 0);
  for (let i = 0; i < 26; i++) {
    const a = rng() * Math.PI * 2;
    const sp = 6 + rng() * 16;
    particles.push({
      x, y, z,
      vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.7, vz: (rng() - 0.5) * 8,
      life: 1, color,
    });
  }
}

function handleEvents() {
  for (const ev of state.events) {
    if (ev.type === 'ring') {
      const ring = state.course.rings[ev.index];
      burst(ring.x, ring.y, ring.z, '#ffd23f');
      shake = Math.min(1, shake + 0.18);
      sfx.ring();
      statusEl.textContent = `Ring ${ev.index + 1} cleared. ${state.course.rings.length - state.ringsHit} to go.`;
    } else if (ev.type === 'ringmiss') {
      sfx.miss();
      statusEl.textContent = 'Missed the ring — turn back and try again.';
    } else if (ev.type === 'runway') {
      statusEl.textContent = 'All rings cleared. Land on the lit runway.';
    } else if (ev.type === 'fuelout') {
      statusEl.textContent = 'Fuel empty. Glide to the runway.';
    } else if (ev.type === 'landed') {
      const b = scoreBreakdown(state);
      saveBest(courseId, b.total);
      sfx.thud();
      sfx.victory();
      screen = 'victory';
      statusEl.textContent = `Landed. ${state.landingGrade} landing, score ${b.total}, rank ${b.rank}.`;
    } else if (ev.type === 'crash') {
      sfx.crash();
      shake = 1;
      screen = 'crash';
      statusEl.textContent = `Crashed: ${state.crashCause}`;
    }
  }
}

function step(dt) {
  frameTime += dt;
  if (screen === 'flying' && state) {
    stepFlight(state, readInput(), dt);
    handleEvents();
    // Warning beeps, throttled.
    warnTimer -= dt;
    if ((state.stalled || state.fuel < 18) && warnTimer <= 0) {
      sfx.warn();
      warnTimer = 0.7;
    }
    if (altitudeAgl(state) < 45 && state.status === 'flying') {
      shake = Math.min(1, shake + dt * 1.4);
    }
    setEngine(state.throttle, state.speed, state.status === 'flying');
  }
  // Particles and shake always decay.
  for (const p of particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
    p.vy -= 4 * dt;
    p.life -= dt * 1.1;
  }
  particles = particles.filter((p) => p.life > 0);
  shake = Math.max(0, shake - dt * 1.8);
}

function draw() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#0b0f16';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(view.scale, 0, 0, view.scale, view.ox, view.oy);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.clip();
  if (screen === 'title') {
    drawTitle(ctx, state, COURSES, loadBests(), frameTime);
  } else if (screen === 'victory') {
    drawVictory(ctx, state, scoreBreakdown(state), frameTime);
  } else if (screen === 'crash') {
    drawCrash(ctx, state, scoreBreakdown(state), frameTime);
  } else {
    drawScene(ctx, state, { time: frameTime, particles, shake, reducedMotion });
  }
  ctx.restore();
}

let last = performance.now();
function loop(now) {
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  step(dt);
  draw();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// --- Input wiring -------------------------------------------------
window.addEventListener('keydown', (ev) => {
  initAudio();
  keys.add(ev.code);
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(ev.code)) ev.preventDefault();
  if (ev.code === 'KeyM') {
    statusEl.textContent = toggleMute() ? 'Sound off.' : 'Sound on.';
  }
  if (screen === 'title') {
    if (ev.code === 'Digit1') startCourse(0);
    if (ev.code === 'Digit2') startCourse(1);
    if (ev.code === 'Digit3') startCourse(2);
  } else if (screen === 'victory' || screen === 'crash') {
    if (ev.code === 'KeyR') startCourse(courseId);
    if (ev.code === 'Escape' || ev.code === 'KeyT') {
      screen = 'title';
      state = demoState();
    }
    if (ev.code === 'KeyN' && screen === 'victory') startCourse(Math.min(2, courseId + 1));
  } else if (screen === 'flying' && ev.code === 'Escape') {
    screen = 'title';
    state = demoState();
    setEngine(0, 0, false);
  }
});
window.addEventListener('keyup', (ev) => keys.delete(ev.code));

function inRect(p, r) {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

canvas.addEventListener('pointerdown', (ev) => {
  initAudio();
  const p = toLogical(ev);
  if (screen === 'title') {
    LAYOUT.cards.forEach((r, i) => {
      if (inRect(p, r)) {
        sfx.click();
        startCourse(i);
      }
    });
    return;
  }
  if (screen === 'victory') {
    LAYOUT.victoryButtons.forEach((r) => {
      if (!inRect(p, r)) return;
      sfx.click();
      if (r.label === 'Next Course') startCourse(Math.min(2, courseId + 1));
      if (r.label === 'Retry') startCourse(courseId);
      if (r.label === 'Title') {
        screen = 'title';
        state = demoState();
      }
    });
    return;
  }
  if (screen === 'crash') {
    LAYOUT.crashButtons.forEach((r) => {
      if (!inRect(p, r)) return;
      sfx.click();
      if (r.label === 'Retry') startCourse(courseId);
      if (r.label === 'Title') {
        screen = 'title';
        state = demoState();
      }
    });
    return;
  }
  drag = { x0: p.x, y0: p.y, dx: 0, dy: 0 };
  canvas.setPointerCapture(ev.pointerId);
});
canvas.addEventListener('pointermove', (ev) => {
  if (!drag) return;
  const p = toLogical(ev);
  drag.dx = p.x - drag.x0;
  drag.dy = p.y - drag.y0;
});
canvas.addEventListener('pointerup', () => {
  drag = null;
});
canvas.addEventListener('pointercancel', () => {
  drag = null;
});
