// SKYLANE: Ring Runner — courses, terrain and runway generation.
//
// World units are metres. x runs east, z runs north, y is altitude
// above sea level. A course is a winding valley: the river and the
// ring line follow the same meander, mountain ridges rise on both
// sides, and a runway waits past the last ring. Everything derives
// from the course seed, so the same seed always builds the same
// course and the same ground to crash into.

import { mulberry32, cellHash, fbm, clamp } from './random.js';

export const COURSES = [
  {
    id: 0,
    name: 'Valley Run',
    blurb: 'Gentle valley, wide rings. Learn the ropes.',
    rings: 8,
    par: 150,
    fuel: 100,
    ringRadius: 38,
    ridge: 0.75,
    palette: 'day',
    seedSalt: 1103,
  },
  {
    id: 1,
    name: 'Ridge Runner',
    blurb: 'Twelve rings threaded between high ridges.',
    rings: 12,
    par: 210,
    fuel: 100,
    ringRadius: 30,
    ridge: 1.25,
    palette: 'day',
    seedSalt: 2711,
  },
  {
    id: 2,
    name: 'Dusk Delivery',
    blurb: 'Ten rings at dusk on a short tank. Land it.',
    rings: 10,
    par: 185,
    fuel: 62,
    ringRadius: 33,
    ridge: 1.0,
    palette: 'dusk',
    seedSalt: 4093,
  },
];

// The valley centreline meanders east-west as you fly north.
export function valleyX(seed, z) {
  return (
    Math.sin(z * 0.00042 + seed * 0.001) * 420 +
    Math.sin(z * 0.00113 + seed * 0.0007) * 180
  );
}

// The river hugs the valley floor with its own tighter wiggle.
export function riverX(seed, z) {
  return valleyX(seed, z) + Math.sin(z * 0.0021 + seed * 0.002) * 55;
}

// Terrain height in metres. Valley floor near 60 m, ridges climb
// with distance from the centreline, fractal noise breaks up the
// slopes. The runway pad is flattened so a landing is possible.
export function terrainHeight(course, x, z) {
  const seed = course.seed;
  const dx = Math.abs(x - valleyX(seed, z));
  const ridgeLift = Math.pow(clamp((dx - 260) / 900, 0, 1), 1.6) * 620 * course.def.ridge;
  const hills = fbm(seed, x * 0.0016, z * 0.0016, 3) * 90;
  const detail = fbm(seed + 77, x * 0.008, z * 0.008, 2) * 14;
  let h = 55 + hills * clamp(dx / 500, 0.25, 1) + ridgeLift + detail;
  // Flatten the runway pad and a short approach shelf.
  const rw = course.runway;
  const along = (z - rw.z) * rw.dirZ + (x - rw.x) * rw.dirX;
  const across = Math.abs((z - rw.z) * rw.dirX - (x - rw.x) * rw.dirZ);
  if (along > -260 && along < rw.length + 120 && across < 130) {
    const t = clamp(1 - across / 130, 0, 1);
    h = h * (1 - t) + rw.elev * t;
  }
  return h;
}

// Patchwork field tint for a ground cell: wheat, pasture, plough,
// meadow. Returns an index the renderer maps to palette colours.
export function fieldKind(seed, x, z) {
  const ix = Math.floor(x / 150);
  const iz = Math.floor(z / 150);
  const r = cellHash(seed + 501, ix, iz);
  if (r < 0.3) return 0;
  if (r < 0.55) return 1;
  if (r < 0.78) return 2;
  return 3;
}

export function isRiver(seed, x, z) {
  return Math.abs(x - riverX(seed, z)) < 26;
}

export function isRoad(seed, x, z) {
  const roadX = valleyX(seed, z) + 150 + Math.sin(z * 0.0009) * 40;
  return Math.abs(x - roadX) < 7;
}

// Build one course: ring line down the valley, then the runway.
export function generateCourse(courseId, seed) {
  const def = COURSES[courseId];
  const rng = mulberry32((seed ^ def.seedSalt) >>> 0);
  const course = { def, seed: (seed ^ def.seedSalt) >>> 0, rings: [], runway: null, start: null };

  const spacing = 620;
  let prev = { x: valleyX(course.seed, 0), y: 320, z: -420 };
  for (let i = 0; i < def.rings; i++) {
    const z = 300 + i * spacing + (rng() - 0.5) * 120;
    const x = valleyX(course.seed, z) + (rng() - 0.5) * 360;
    const ground = 55 + fbm(course.seed, x * 0.0016, z * 0.0016, 3) * 90;
    const y = ground + 150 + rng() * 170;
    const dx = x - prev.x;
    const dz = z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    course.rings.push({
      x, y, z,
      nx: dx / len, nz: dz / len, // ring plane normal (direction of travel)
      radius: def.ringRadius,
      index: i,
    });
    prev = { x, y, z };
  }

  // Runway past the last ring, aligned with the final leg.
  const last = course.rings[course.rings.length - 1];
  const rwZ = last.z + 950;
  const rwX = valleyX(course.seed, rwZ);
  const dirX = rwX - last.x;
  const dirZ = rwZ - last.z;
  const dLen = Math.hypot(dirX, dirZ) || 1;
  course.runway = {
    x: rwX, z: rwZ,
    dirX: dirX / dLen, dirZ: dirZ / dLen,
    length: 420, width: 34,
    elev: 58,
    heading: Math.atan2(dirX / dLen, dirZ / dLen),
  };

  course.start = {
    x: valleyX(course.seed, -420),
    y: 320,
    z: -420,
    heading: Math.atan2(course.rings[0].x - valleyX(course.seed, -420), course.rings[0].z + 420),
    speed: 105,
  };
  return course;
}

// Signed distance of a point from the runway centreline, and how
// far along the strip it sits (0 = threshold, length = far end).
export function runwayFrame(runway, x, z) {
  const dx = x - runway.x;
  const dz = z - runway.z;
  const along = dx * runway.dirX + dz * runway.dirZ;
  const across = dx * runway.dirZ - dz * runway.dirX;
  return { along, across };
}

// Scattered trees and houses near a point, seeded per cell so the
// world looks the same on every visit.
export function scatterNear(course, cx, cz, radius) {
  const out = [];
  const cell = 90;
  const i0 = Math.floor((cx - radius) / cell);
  const i1 = Math.floor((cx + radius) / cell);
  const j0 = Math.floor((cz - radius) / cell);
  const j1 = Math.floor((cz + radius) / cell);
  for (let iz = j0; iz <= j1; iz++) {
    for (let ix = i0; ix <= i1; ix++) {
      const r = cellHash(course.seed + 9001, ix, iz);
      if (r > 0.42) continue;
      const x = ix * cell + cellHash(course.seed + 9002, ix, iz) * cell;
      const z = iz * cell + cellHash(course.seed + 9003, ix, iz) * cell;
      const dx = Math.abs(x - valleyX(course.seed, z));
      if (dx > 700) continue;
      if (isRiver(course.seed, x, z)) continue;
      out.push({
        x, z,
        y: terrainHeight(course, x, z),
        kind: r < 0.34 ? 'tree' : 'house',
        s: 0.8 + cellHash(course.seed + 9004, ix, iz) * 0.7,
      });
    }
  }
  return out;
}
