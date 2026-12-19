// SKYLANE: Ring Runner — headless playtest.
//
// Drives the exact DOM-free engine the browser uses: course
// generation, terrain, physics, stall, fuel, ring crossings,
// landings, crashes and scoring. Run: node playtest.mjs

import { COURSES, generateCourse, terrainHeight, runwayFrame, valleyX } from './game/src/course.js';
import {
  createFlight, stepFlight, scoreBreakdown, gradeLanding,
  headingDeg, guidance, STALL_SPEED,
} from './game/src/flight.js';
import { clamp } from './game/src/random.js';

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) {
    pass += 1;
  } else {
    fail += 1;
    console.log(`FAIL: ${name}`);
  }
}

const DT = 1 / 30;
function run(state, input, seconds) {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) stepFlight(state, input, DT);
  return state;
}

// Autopilot: proportional steering toward the active target, with
// a two-phase runway approach. Used to prove courses are flyable.
function autopilot(state, maxSeconds) {
  const rw = state.course.runway;
  let phase = 'gate';
  for (let t = 0; t < maxSeconds && state.status === 'flying'; t += DT) {
    const g = guidance(state);
    let targetSpeed = 112;
    let altErr = g.altErr;
    if (state.ringIndex >= state.course.rings.length) {
      // Two-phase approach: descend to a gate 800 m before the
      // threshold (low, near the centreline), then fly a glide
      // slope to touchdown. Overshooting sends it around again.
      // Pitch uses feedforward (the pitch that yields the wanted
      // vertical speed) plus a correction, so sink rate tracks.
      const frame = runwayFrame(rw, state.x, state.z);
      const agl = state.y - rw.elev;
      const pitchFor = (wantVy) => {
        const ms = Math.max(15, state.speed * 0.514444);
        const ff = Math.asin(clamp(wantVy / ms, -0.9, 0.9)) / 0.42;
        return clamp(ff + (wantVy - state.vy) * 0.12, -1, 1);
      };
      if (phase === 'final' && frame.along > 360 && agl > 10) phase = 'gate';
      if (phase === 'gate') {
        const gx = rw.x - rw.dirX * 800;
        const gz = rw.z - rw.dirZ * 800;
        const distGate = Math.hypot(gx - state.x, gz - state.z);
        if (distGate < 220 && agl < 135 && Math.abs(frame.across) < 130) {
          phase = 'final';
        } else {
          let err = Math.atan2(gx - state.x, gz - state.z) - state.heading;
          while (err > Math.PI) err -= Math.PI * 2;
          while (err < -Math.PI) err += Math.PI * 2;
          targetSpeed = 92;
          const wantVy = clamp((rw.elev + 120 - state.y) * 0.3, -12, 3);
          stepFlight(state, {
            roll: clamp(err * 1.7, -1, 1),
            pitch: pitchFor(wantVy),
            throttleDelta: state.speed < targetSpeed ? 1 : -1,
          }, DT);
          continue;
        }
      }
      // Final: centreline heading with strong cross-track
      // correction, altitude on a 0.13 glide slope.
      targetSpeed = 76;
      const wantHeading = rw.heading - clamp(frame.across / 90, -0.7, 0.7);
      let err = wantHeading - state.heading;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;
      const remaining = Math.max(0, 60 - frame.along);
      const desiredAlt = rw.elev + clamp(remaining * 0.12, 0, 110);
      const wantVy = agl < 5 ? -1.4 : clamp((desiredAlt - state.y) * 0.45, -8, 1.5);
      stepFlight(state, {
        roll: clamp(err * 2.4, -0.85, 0.85),
        pitch: pitchFor(wantVy),
        throttleDelta: state.speed < targetSpeed ? 1 : -1,
      }, DT);
      continue;
    }
    stepFlight(state, {
      roll: clamp(g.bearingErr * 1.7, -1, 1),
      pitch: clamp(altErr / 130 + (state.speed - targetSpeed) / 150, -1, 1),
      throttleDelta: state.speed < targetSpeed ? 1 : -1,
    }, DT);
  }
  return state;
}

// --- Courses & determinism ---------------------------------------
check('three courses defined', COURSES.length === 3);
check('Valley Run has 8 rings', COURSES[0].rings === 8);
check('Ridge Runner has 12 rings', COURSES[1].rings === 12);
check('Dusk Delivery has 10 rings', COURSES[2].rings === 10);
check('total rings = 30', COURSES.reduce((a, c) => a + c.rings, 0) === 30);
check('Dusk Delivery starts with less fuel', COURSES[2].fuel < COURSES[0].fuel);
check('Dusk Delivery uses dusk palette', COURSES[2].palette === 'dusk');

const c1 = generateCourse(0, 42);
const c2 = generateCourse(0, 42);
check('same seed = same ring count', c1.rings.length === c2.rings.length);
check('same seed = same ring positions', c1.rings.every((r, i) => r.x === c2.rings[i].x && r.y === c2.rings[i].y && r.z === c2.rings[i].z));
check('same seed = same runway', c1.runway.x === c2.runway.x && c1.runway.z === c2.runway.z);
const c3 = generateCourse(0, 43);
check('different seed = different course', c3.rings.some((r, i) => r.x !== c1.rings[i].x));
check('terrain is deterministic', terrainHeight(c1, 100, 2000) === terrainHeight(c2, 100, 2000));
check('ridges rise above the valley floor', terrainHeight(c1, valleyX(c1.seed, 3000) + 1400, 3000) > terrainHeight(c1, valleyX(c1.seed, 3000), 3000) + 150);
check('runway pad is flat at strip elevation', Math.abs(terrainHeight(c1, c1.runway.x, c1.runway.z) - c1.runway.elev) < 6);
check('rings sit above terrain', c1.rings.every((r) => r.y > terrainHeight(c1, r.x, r.z) + 60));
check('runway sits past the last ring', c1.runway.z > c1.rings[c1.rings.length - 1].z);
check('start faces the first ring', Math.abs(guidance(createFlight(c1)).bearingErr) < 0.6);

// --- Flight model --------------------------------------------------
const s1 = createFlight(c1);
run(s1, { roll: 0, pitch: 0, throttleDelta: 0 }, 3);
check('plane moves forward', s1.z > c1.start.z + 100);
check('level flight holds altitude roughly', Math.abs(s1.y - c1.start.y) < 25);
check('speed stays in range', s1.speed >= 30 && s1.speed <= 210);

const sTurn = createFlight(c1);
const h0 = sTurn.heading;
run(sTurn, { roll: 1, pitch: 0, throttleDelta: 0 }, 4);
check('right bank turns right', sTurn.heading > h0 + 0.3);
check('bank angle builds up', sTurn.roll > 0.6);
const sTurnL = createFlight(c1);
run(sTurnL, { roll: -1, pitch: 0, throttleDelta: 0 }, 4);
check('left bank turns left', sTurnL.heading < h0 - 0.3);

const sClimb = createFlight(c1);
run(sClimb, { roll: 0, pitch: 1, throttleDelta: 1 }, 4);
check('pitch up climbs', sClimb.y > c1.start.y + 15);
const sDive = createFlight(c1);
run(sDive, { roll: 0, pitch: -1, throttleDelta: 0 }, 4);
check('pitch down descends', sDive.y < c1.start.y - 15);
check('diving gains speed', sDive.speed > 105);

const sThr = createFlight(c1);
run(sThr, { roll: 0, pitch: 0, throttleDelta: 1 }, 3);
check('full throttle raises speed', sThr.speed > 120);
check('throttle clamps at 1', sThr.throttle === 1);
const sIdle = createFlight(c1);
run(sIdle, { roll: 0, pitch: 0, throttleDelta: -1 }, 6);
check('idle throttle bleeds speed', sIdle.speed < 100);
check('throttle clamps at 0', sIdle.throttle === 0);

// --- Stall ---------------------------------------------------------
const sStall = createFlight(c1);
sStall.speed = 34;
sStall.throttle = 0;
sStall.y = 600;
stepFlight(sStall, { roll: 0, pitch: 0, throttleDelta: 0 }, DT);
check('below stall speed = stalled', sStall.stalled === true);
check('stall event fires', sStall.events.some((e) => e.type === 'stall'));
const yBefore = sStall.y;
run(sStall, { roll: 0, pitch: 0, throttleDelta: -1 }, 1.5);
check('stall sinks the plane', sStall.y < yBefore - 4);
run(sStall, { roll: 0, pitch: -0.6, throttleDelta: 1 }, 5);
check('dive + power recovers from stall', sStall.stalled === false && sStall.speed > STALL_SPEED);

// --- Fuel ----------------------------------------------------------
const sFuel = createFlight(c1);
const fuel0 = sFuel.fuel;
run(sFuel, { roll: 0, pitch: 0, throttleDelta: 1 }, 5);
check('fuel drains with throttle', sFuel.fuel < fuel0 - 2);
const sDry = createFlight(c1);
sDry.fuel = 0.05;
sDry.y = 500;
let sawFuelOut = false;
for (let i = 0; i < 60; i++) {
  stepFlight(sDry, { roll: 0, pitch: 0, throttleDelta: 1 }, DT);
  if (sDry.events.some((e) => e.type === 'fuelout')) sawFuelOut = true;
}
check('empty tank cuts the engine', sDry.engineOut === true && sDry.fuel === 0);
check('fuel-out event fires', sawFuelOut);
const drySpeed = sDry.speed;
run(sDry, { roll: 0, pitch: -0.3, throttleDelta: 1 }, 3);
check('engine-out plane glides (no thrust)', sDry.throttle === 0 && sDry.speed < drySpeed + 25);

// --- Rings ---------------------------------------------------------
const sRing = createFlight(c1);
const ring0 = c1.rings[0];
sRing.x = ring0.x - ring0.nx * 30;
sRing.z = ring0.z - ring0.nz * 30;
sRing.y = ring0.y;
sRing.heading = Math.atan2(ring0.nx, ring0.nz);
sRing.speed = 110;
let sawRing = false;
for (let i = 0; i < 36; i++) {
  stepFlight(sRing, { roll: 0, pitch: 0, throttleDelta: 0 }, DT);
  if (sRing.events.some((e) => e.type === 'ring')) sawRing = true;
}
check('flying through ring centre scores', sRing.ringsHit === 1 && sRing.ringIndex === 1);
check('ring awards 1000 points', sRing.score === 1000);
check('ring event fires', sawRing);

const sMiss = createFlight(c1);
sMiss.x = ring0.x - ring0.nx * 30 + ring0.nz * (ring0.radius + 25);
sMiss.z = ring0.z - ring0.nz * 30 - ring0.nx * (ring0.radius + 25);
sMiss.y = ring0.y;
sMiss.heading = Math.atan2(ring0.nx, ring0.nz);
sMiss.speed = 110;
run(sMiss, { roll: 0, pitch: 0, throttleDelta: 0 }, 1.2);
check('missing the ring does not score', sMiss.ringsHit === 0 && sMiss.ringIndex === 0);

const sHigh = createFlight(c1);
sHigh.x = ring0.x - ring0.nx * 30;
sHigh.z = ring0.z - ring0.nz * 30;
sHigh.y = ring0.y + ring0.radius + 30;
sHigh.heading = Math.atan2(ring0.nx, ring0.nz);
sHigh.speed = 110;
run(sHigh, { roll: 0, pitch: 0, throttleDelta: 0 }, 1.2);
check('flying over the ring does not score', sHigh.ringsHit === 0);

// --- Crashes & landings ---------------------------------------------
// Place the plane a metre over the ground with the pitch that
// produces the wanted vertical speed, then step once into contact.
function touchdownSetup(speed, vy) {
  const s = createFlight(c1);
  const rw = c1.runway;
  s.ringIndex = c1.rings.length;
  s.ringsHit = c1.rings.length;
  s.x = rw.x + rw.dirX * 100;
  s.z = rw.z + rw.dirZ * 100;
  s.y = rw.elev + 1.0;
  s.heading = rw.heading;
  s.roll = 0;
  s.speed = speed;
  s.pitch = Math.asin(clamp(vy / (speed * 0.514444), -1, 1));
  return { s, input: { roll: 0, pitch: clamp(s.pitch / 0.42, -1, 1), throttleDelta: 0 } };
}

const land = touchdownSetup(68, -1.2);
stepFlight(land.s, land.input, DT);
check('gentle aligned touchdown lands', land.s.status === 'landed');
check('gentle touchdown grades Greased', land.s.landingGrade === 'Greased');

const hard = touchdownSetup(80, -9);
stepFlight(hard.s, hard.input, DT);
check('hard touchdown crashes', hard.s.status === 'crashed' && /Hard landing/.test(hard.s.crashCause));

const fast = touchdownSetup(140, -1);
stepFlight(fast.s, fast.input, DT);
check('fast touchdown crashes', fast.s.status === 'crashed' && /too fast/.test(fast.s.crashCause));

const side = touchdownSetup(70, -1);
side.s.heading = c1.runway.heading + 1.2;
stepFlight(side.s, side.input, DT);
check('crosswise touchdown crashes', side.s.status === 'crashed' && /across/.test(side.s.crashCause));

const off = touchdownSetup(70, -1);
off.s.x += 300;
off.s.y = terrainHeight(c1, off.s.x, off.s.z) + 1.0;
stepFlight(off.s, off.input, DT);
check('off-runway touchdown crashes', off.s.status === 'crashed');

const early = touchdownSetup(70, -1);
early.s.ringIndex = 2;
early.s.ringsHit = 2;
stepFlight(early.s, early.input, DT);
check('landing before all rings is a crash', early.s.status === 'crashed' && /terrain/.test(early.s.crashCause));

const sRidge = createFlight(c1);
const ridgeX = valleyX(c1.seed, 3000) + 1300;
sRidge.x = ridgeX;
sRidge.z = 3000;
sRidge.y = terrainHeight(c1, ridgeX, 3000) + 1.0;
sRidge.speed = 120;
sRidge.pitch = 0;
stepFlight(sRidge, { roll: 0, pitch: 0, throttleDelta: 0 }, DT);
check('flying into a ridge crashes', sRidge.status === 'crashed' && /terrain/.test(sRidge.crashCause));

check('gradeLanding: soft = Greased', gradeLanding({ vy: -1, speed: 65, roll: 0.02 }) === 'Greased');
check('gradeLanding: medium = Smooth', gradeLanding({ vy: -2.8, speed: 85, roll: 0.2 }) === 'Smooth');
check('gradeLanding: rough = Firm', gradeLanding({ vy: -5, speed: 100, roll: 0.3 }) === 'Firm');

// --- Scoring ---------------------------------------------------------
const scored = touchdownSetup(66, -1.1);
const sScore = scored.s;
sScore.time = 100;
sScore.fuel = 40;
sScore.score = c1.rings.length * 1000;
stepFlight(sScore, scored.input, DT);
const bd = scoreBreakdown(sScore);
check('ring points = rings x 1000', bd.ringPoints === c1.rings.length * 1000);
check('time bonus rewards beating par', bd.timeBonus === Math.round((c1.def.par - sScore.time) * 12));
check('greased landing pays 1500', bd.landingPoints === 1500);
check('fuel bonus = fuel x 8', bd.fuelBonus === 320);
check('total is the sum', bd.total === bd.ringPoints + bd.timeBonus + bd.landingPoints + bd.fuelBonus);
check('strong run earns S or A rank', bd.rank === 'S' || bd.rank === 'A');
const bdCrash = scoreBreakdown(sRidge);
check('crashed run gets no landing points', bdCrash.landingPoints === 0 && bdCrash.rank === '—');
check('headingDeg wraps into 0..360', headingDeg({ heading: -0.5 }) > 330 && headingDeg({ heading: Math.PI * 2 + 0.5 }) < 30);

// --- Full-course autopilot -------------------------------------------
const sFull = createFlight(generateCourse(0, 20261219));
autopilot(sFull, 320);
check('autopilot clears every Valley Run ring', sFull.ringsHit === 8);
check('autopilot lands Valley Run', sFull.status === 'landed');

const sFull2 = createFlight(generateCourse(0, 20261219));
autopilot(sFull2, 320);
check('autopilot flight is deterministic', sFull2.status === sFull.status && Math.abs(sFull2.time - sFull.time) < 0.001 && Math.abs(sFull2.x - sFull.x) < 0.001);

const sRidgeRun = createFlight(generateCourse(1, 20261219));
autopilot(sRidgeRun, 420);
check('autopilot clears every Ridge Runner ring', sRidgeRun.ringsHit === 12);
check('autopilot lands Ridge Runner', sRidgeRun.status === 'landed');

const sDuskRun = createFlight(generateCourse(2, 20261219));
autopilot(sDuskRun, 420);
check('autopilot clears every Dusk Delivery ring', sDuskRun.ringsHit === 10);
check('autopilot lands Dusk Delivery', sDuskRun.status === 'landed');

console.log(`playtest: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
