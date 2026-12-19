// SKYLANE: Ring Runner — flight model, rules and scoring.
//
// DOM-free and deterministic: the browser loop and the headless
// playtest drive the exact same step function. Speeds are knots,
// angles radians, distances metres. Heading 0 points north (+z)
// and grows clockwise, compass-style.

import { clamp } from './random.js';
import { terrainHeight, runwayFrame } from './course.js';

export const STALL_SPEED = 52; // knots
export const MAX_SPEED = 210;
export const MIN_SPEED = 30;
const KT_TO_MS = 0.514444;
const GRAV = 9.81;

export function createFlight(course) {
  const s = course.start;
  return {
    course,
    x: s.x, y: s.y, z: s.z,
    heading: s.heading,
    pitch: 0, // radians, positive = nose up
    roll: 0, // radians, positive = banked right
    speed: s.speed, // knots
    throttle: 0.62, // 0..1
    vy: 0, // vertical speed, m/s
    fuel: course.def.fuel,
    engineOut: false,
    stalled: false,
    time: 0,
    ringIndex: 0,
    ringsHit: 0,
    score: 0,
    status: 'flying', // flying | landed | crashed
    crashCause: '',
    landingGrade: '',
    events: [],
    prevX: s.x, prevY: s.y, prevZ: s.z,
  };
}

export function headingDeg(state) {
  const d = (state.heading * 180) / Math.PI;
  return ((d % 360) + 360) % 360;
}

export function altitudeAgl(state) {
  return state.y - terrainHeight(state.course, state.x, state.z);
}

// One physics step. input: { roll: -1..1, pitch: -1..1,
// throttleDelta: -1..1 } with pitch positive = pull up.
export function stepFlight(state, input, dt) {
  if (state.status !== 'flying') return state;
  state.events = [];
  state.prevX = state.x;
  state.prevY = state.y;
  state.prevZ = state.z;
  state.time += dt;

  // --- Controls -------------------------------------------------
  const rollTarget = clamp(input.roll, -1, 1) * 1.05; // ~60 degrees max bank
  state.roll += (rollTarget - state.roll) * Math.min(1, dt * 4.5);
  const pitchTarget = clamp(input.pitch, -1, 1) * 0.42;
  state.pitch += (pitchTarget - state.pitch) * Math.min(1, dt * 3.2);

  if (!state.engineOut) {
    state.throttle = clamp(state.throttle + clamp(input.throttleDelta, -1, 1) * dt * 0.55, 0, 1);
  } else {
    state.throttle = 0;
  }

  // --- Speed: thrust vs drag vs gravity along the flight path ---
  const thrust = state.engineOut ? 0 : state.throttle * 26; // knots per second at full
  const drag = (state.speed - 88) * 0.16 + Math.abs(state.roll) * 2.2;
  const gravityAlong = -Math.sin(state.pitch) * GRAV * 1.94; // knots/s
  state.speed = clamp(state.speed + (thrust - drag + gravityAlong) * dt, MIN_SPEED, MAX_SPEED);

  // --- Stall: too slow, the nose drops and lift goes away -------
  const wasStalled = state.stalled;
  state.stalled = state.speed < STALL_SPEED;
  if (state.stalled) {
    state.pitch += (-0.38 - state.pitch) * Math.min(1, dt * 2.2);
    if (!wasStalled) state.events.push({ type: 'stall' });
  }

  // --- Turn from bank, climb from pitch -------------------------
  const turnRate = (GRAV * Math.tan(state.roll)) / Math.max(18, state.speed * KT_TO_MS);
  state.heading += turnRate * dt;

  const ms = state.speed * KT_TO_MS;
  const liftFactor = state.stalled ? 0.35 : 1;
  state.vy = Math.sin(state.pitch) * ms * liftFactor - (state.stalled ? 7.5 : 0);
  const groundSpeed = Math.cos(state.pitch) * ms;

  state.x += Math.sin(state.heading) * groundSpeed * dt;
  state.z += Math.cos(state.heading) * groundSpeed * dt;
  state.y += state.vy * dt;
  if (state.y > 1400) state.y = 1400;

  // --- Fuel ------------------------------------------------------
  if (!state.engineOut) {
    state.fuel -= dt * (0.22 + state.throttle * 0.85);
    if (state.fuel <= 0) {
      state.fuel = 0;
      state.engineOut = true;
      state.events.push({ type: 'fuelout' });
    }
  }

  // --- Rings -----------------------------------------------------
  const ring = state.course.rings[state.ringIndex];
  if (ring) {
    const before = (state.prevX - ring.x) * ring.nx + (state.prevZ - ring.z) * ring.nz;
    const after = (state.x - ring.x) * ring.nx + (state.z - ring.z) * ring.nz;
    if (before < 0 && after >= 0) {
      const t = before / (before - after);
      const cx = state.prevX + (state.x - state.prevX) * t;
      const cy = state.prevY + (state.y - state.prevY) * t;
      const cz = state.prevZ + (state.z - state.prevZ) * t;
      const radial = Math.hypot(cx - ring.x, cy - ring.y, cz - ring.z);
      if (radial <= ring.radius) {
        state.ringsHit += 1;
        state.ringIndex += 1;
        state.score += 1000;
        state.events.push({ type: 'ring', index: ring.index, radial });
        if (state.ringIndex >= state.course.rings.length) {
          state.events.push({ type: 'runway' });
        }
      } else {
        state.events.push({ type: 'ringmiss', index: ring.index, radial });
      }
    }
  }

  // --- Ground contact: landing or crash --------------------------
  const ground = terrainHeight(state.course, state.x, state.z);
  if (state.y <= ground + 1.2) {
    state.y = ground + 1.2;
    resolveTouchdown(state);
  }

  return state;
}

// Decide what a ground contact means: a graded landing on the
// strip after every ring, or a crash with a named cause.
export function resolveTouchdown(state) {
  const course = state.course;
  const allRings = state.ringIndex >= course.rings.length;
  const frame = runwayFrame(course.runway, state.x, state.z);
  const onStrip =
    frame.along >= -10 && frame.along <= course.runway.length && Math.abs(frame.across) <= course.runway.width / 2;
  const headingErr = Math.abs(angleDiff(state.heading, course.runway.heading));

  if (allRings && onStrip) {
    if (headingErr > 0.35) return crash(state, 'Landed across the runway');
    if (state.speed > 105) return crash(state, 'Touched down too fast');
    if (state.vy < -6.5) return crash(state, 'Hard landing — gear collapsed');
    if (Math.abs(state.roll) > 0.45) return crash(state, 'Wingtip strike on touchdown');
    state.status = 'landed';
    state.landingGrade = gradeLanding(state);
    state.events.push({ type: 'landed', grade: state.landingGrade });
    return state;
  }
  if (state.engineOut) return crash(state, 'Fuel empty — forced landing off the strip');
  if (state.stalled) return crash(state, 'Stalled into the ground');
  if (allRings) return crash(state, 'Touched down off the runway');
  return crash(state, 'Flew into the terrain');
}

function crash(state, cause) {
  state.status = 'crashed';
  state.crashCause = cause;
  state.events.push({ type: 'crash', cause });
  return state;
}

export function gradeLanding(state) {
  if (state.vy >= -1.6 && state.speed <= 72 && Math.abs(state.roll) < 0.12) return 'Greased';
  if (state.vy >= -3.2 && state.speed <= 88) return 'Smooth';
  return 'Firm';
}

export function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// Guidance toward the active target: bearing error and distance.
export function guidance(state) {
  const course = state.course;
  const target =
    state.ringIndex < course.rings.length
      ? course.rings[state.ringIndex]
      : { x: course.runway.x + course.runway.dirX * 120, y: course.runway.elev + 40, z: course.runway.z + course.runway.dirZ * 120 };
  const dx = target.x - state.x;
  const dz = target.z - state.z;
  const dist = Math.hypot(dx, dz, target.y - state.y);
  const bearing = Math.atan2(dx, dz);
  return { target, dist, bearingErr: angleDiff(bearing, state.heading), altErr: target.y - state.y };
}

// Final score breakdown for the debrief screen.
export function scoreBreakdown(state) {
  const par = state.course.def.par;
  const ringPoints = state.ringsHit * 1000;
  const timeBonus = state.status === 'landed' ? Math.max(0, Math.round((par - state.time) * 12)) : 0;
  const landingPoints =
    state.status === 'landed' ? (state.landingGrade === 'Greased' ? 1500 : state.landingGrade === 'Smooth' ? 900 : 400) : 0;
  const fuelBonus = state.status === 'landed' ? Math.round(state.fuel * 8) : 0;
  const total = ringPoints + timeBonus + landingPoints + fuelBonus;
  const maxPossible = state.course.rings.length * 1000 + 1500 + 800;
  const ratio = total / maxPossible;
  const rank = state.status !== 'landed' ? '—' : ratio >= 0.82 ? 'S' : ratio >= 0.66 ? 'A' : ratio >= 0.48 ? 'B' : 'C';
  return { ringPoints, timeBonus, landingPoints, fuelBonus, total, rank };
}

export function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
