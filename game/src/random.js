// SKYLANE: Ring Runner — seeded random helpers.
//
// Every random choice in the game flows through mulberry32 so a
// ?seed=N URL replays the exact same course, terrain and flight.
// No Math.random anywhere in the engine paths.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Deterministic 2D cell hash in [0,1): stable for a given seed and
// integer cell, used for field colours and scatter placement.
export function cellHash(seed, ix, iz) {
  let h = (seed >>> 0) ^ Math.imul(ix | 0, 0x9e3779b1) ^ Math.imul(iz | 0, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(t) {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

// Smooth value noise over the plane, seeded: bilinear blend of cell
// hashes with smoothstep weights. Deterministic for every input.
export function valueNoise(seed, x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = smoothstep(x - ix);
  const fz = smoothstep(z - iz);
  const a = cellHash(seed, ix, iz);
  const b = cellHash(seed, ix + 1, iz);
  const c = cellHash(seed, ix, iz + 1);
  const d = cellHash(seed, ix + 1, iz + 1);
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fz);
}

// Fractal sum of value-noise octaves, still fully seeded.
export function fbm(seed, x, z, octaves) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise(seed + i * 101, x * freq, z * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2.13;
  }
  return sum / norm;
}
