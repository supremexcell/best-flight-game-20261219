// SKYLANE: Ring Runner — canvas renderer.
//
// Pseudo-3D projection over a seeded heightfield: terrain quads,
// river, fields, roads, trees, houses, rings and the runway are
// projected from camera-relative coordinates and painted far to
// near. The aircraft is a vector shape banking with roll, and the
// instrument panel is drawn with big lit numerals so the HUD reads
// at thumbnail size. Logical space is 768x480.

import { clamp, lerp, cellHash } from './random.js';
import { terrainHeight, fieldKind, isRiver, isRoad, scatterNear, valleyX } from './course.js';
import { headingDeg, altitudeAgl, guidance, formatTime } from './flight.js';

export const W = 768;
export const H = 480;
const FOCAL = 540;

export const LAYOUT = {
  cards: [
    { x: 36, y: 150, w: 220, h: 128 },
    { x: 274, y: 150, w: 220, h: 128 },
    { x: 512, y: 150, w: 220, h: 128 },
  ],
  victoryButtons: [
    { x: 190, y: 386, w: 120, h: 34, label: 'Next Course' },
    { x: 324, y: 386, w: 120, h: 34, label: 'Retry' },
    { x: 458, y: 386, w: 120, h: 34, label: 'Title' },
  ],
  crashButtons: [
    { x: 264, y: 386, w: 120, h: 34, label: 'Retry' },
    { x: 398, y: 386, w: 120, h: 34, label: 'Title' },
  ],
};

const PALETTES = {
  day: {
    skyTop: '#2e6fd8', skyMid: '#7db4ea', skyLow: '#cfe8f7', fog: '#cfe8f7',
    sun: '#fff3b0', fields: ['#d9b95c', '#6fae4e', '#8a6b46', '#9ccb6b'],
    river: '#3f8fd2', road: '#5b5b60', rock: '#8d8578', snow: '#f4f7fa',
    tree: '#2f6b33', house: '#e8dcc4', roof: '#a44a3a',
  },
  dusk: {
    skyTop: '#2b2a55', skyMid: '#7a4a7e', skyLow: '#f2a65a', fog: '#d98a63',
    sun: '#ffd9a0', fields: ['#a9823f', '#4c7a3d', '#6b4f33', '#6f9a52'],
    river: '#4a6fa5', road: '#4a4a52', rock: '#6e6258', snow: '#e8d9d2',
    tree: '#234d28', house: '#d8c8a8', roof: '#7e3a30',
  },
};

function hexRgb(hex) {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function mix(a, b, t) {
  const ca = hexRgb(a);
  const cb = hexRgb(b);
  return `rgb(${Math.round(lerp(ca[0], cb[0], t))},${Math.round(lerp(ca[1], cb[1], t))},${Math.round(lerp(ca[2], cb[2], t))})`;
}

// Camera basis from heading and pitch; roll applied at projection.
function cameraBasis(state) {
  const h = state.heading;
  const p = state.pitch;
  const f = { x: Math.sin(h) * Math.cos(p), y: Math.sin(p), z: Math.cos(h) * Math.cos(p) };
  const r = { x: Math.cos(h), y: 0, z: -Math.sin(h) };
  const u = {
    x: f.y * r.z - f.z * r.y,
    y: f.z * r.x - f.x * r.z,
    z: f.x * r.y - f.y * r.x,
  };
  return { f, r, u };
}

function projector(state) {
  const { f, r, u } = cameraBasis(state);
  const cosR = Math.cos(state.roll);
  const sinR = Math.sin(state.roll);
  const cam = { x: state.x, y: state.y + 2.2, z: state.z };
  return function project(x, y, z) {
    const dx = x - cam.x;
    const dy = y - cam.y;
    const dz = z - cam.z;
    const cz = dx * f.x + dy * f.y + dz * f.z;
    if (cz < 4) return null;
    const cx0 = dx * r.x + dy * r.y + dz * r.z;
    const cy0 = dx * u.x + dy * u.y + dz * u.z;
    const cx = cx0 * cosR - cy0 * sinR;
    const cy = cx0 * sinR + cy0 * cosR;
    return {
      x: W / 2 + (cx * FOCAL) / cz,
      y: H * 0.46 - (cy * FOCAL) / cz,
      d: cz,
      scale: FOCAL / cz,
    };
  };
}

function drawSky(ctx, state, pal) {
  const g = ctx.createLinearGradient(0, 0, 0, H * 0.62);
  g.addColorStop(0, pal.skyTop);
  g.addColorStop(0.55, pal.skyMid);
  g.addColorStop(1, pal.skyLow);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // Sun: fixed azimuth, slides across the sky as you turn. The
  // dusk sun sits low ahead of the final approach.
  const sunAz = state.course.def.palette === 'dusk' ? 0.35 : 0.9;
  let rel = sunAz - state.heading;
  while (rel > Math.PI) rel -= Math.PI * 2;
  while (rel < -Math.PI) rel += Math.PI * 2;
  if (Math.abs(rel) < 1.4) {
    const sx = W / 2 + Math.tan(rel) * FOCAL;
    const sy = H * 0.46 - Math.tan(state.pitch) * FOCAL - (state.course.def.palette === 'dusk' ? 26 : 120);
    const glow = ctx.createRadialGradient(sx, sy, 4, sx, sy, 90);
    glow.addColorStop(0, pal.sun);
    glow.addColorStop(0.25, pal.sun + '88');
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(sx - 95, sy - 95, 190, 190);
    ctx.fillStyle = pal.sun;
    ctx.beginPath();
    ctx.arc(sx, sy, 17, 0, Math.PI * 2);
    ctx.fill();
  }
  // Distant ridge silhouette behind the projected terrain.
  ctx.fillStyle = mix(pal.rock, pal.fog, 0.7);
  ctx.beginPath();
  const baseY = H * 0.46 - Math.tan(state.pitch) * FOCAL;
  ctx.moveTo(0, H);
  for (let sx = 0; sx <= W; sx += 16) {
    const az = state.heading + (sx - W / 2) / FOCAL;
    const n = Math.sin(az * 7.3) * 0.5 + Math.sin(az * 17.1 + 2) * 0.3 + Math.sin(az * 3.1) * 0.6;
    ctx.lineTo(sx, baseY - 18 - Math.abs(n) * 30 + Math.tan(state.roll) * (sx - W / 2) * 0.4);
  }
  ctx.lineTo(W, H);
  ctx.closePath();
  ctx.fill();
}

function groundColor(course, pal, x, z, h) {
  if (h > 470) return pal.snow;
  if (h > 330) return pal.rock;
  if (isRiver(course.seed, x, z)) return pal.river;
  if (isRoad(course.seed, x, z)) return pal.road;
  return pal.fields[fieldKind(course.seed, x, z)];
}

function drawTerrain(ctx, state, pal, project) {
  const course = state.course;
  const { f, r } = cameraBasis(state);
  const rows = [];
  let d = 26;
  while (d < 4200) {
    rows.push(d);
    d *= 1.22;
  }
  const lats = [];
  for (let lat = -1500; lat <= 1500; lat += 125) lats.push(lat);
  const grid = rows.map((dist) =>
    lats.map((lat) => {
      const x = state.x + f.x * dist + r.x * lat;
      const z = state.z + f.z * dist + r.z * lat;
      const y = terrainHeight(course, x, z);
      return { x, y, z, p: project(x, y, z) };
    }),
  );
  for (let i = rows.length - 2; i >= 0; i--) {
    for (let j = 0; j < lats.length - 1; j++) {
      const a = grid[i][j];
      const b = grid[i][j + 1];
      const c = grid[i + 1][j + 1];
      const e = grid[i + 1][j];
      if (!a.p || !b.p || !c.p || !e.p) continue;
      const cx = (a.x + c.x) / 2;
      const cz = (a.z + c.z) / 2;
      const ch = (a.y + c.y) / 2;
      const fogT = clamp(rows[i] / 3400, 0, 0.82);
      ctx.fillStyle = mix(groundColor(course, pal, cx, cz, ch), pal.fog, fogT);
      ctx.beginPath();
      ctx.moveTo(a.p.x, a.p.y);
      ctx.lineTo(b.p.x, b.p.y);
      ctx.lineTo(c.p.x, c.p.y);
      ctx.lineTo(e.p.x, e.p.y);
      ctx.closePath();
      ctx.fill();
    }
  }
}

function drawRunway(ctx, state, project, time) {
  const rw = state.course.runway;
  const active = state.ringIndex >= state.course.rings.length;
  const px = -rw.dirZ;
  const pz = rw.dirX;
  const hw = rw.width / 2;
  const corners = [
    [rw.x - px * hw, rw.z - pz * hw],
    [rw.x + px * hw, rw.z + pz * hw],
    [rw.x + rw.dirX * rw.length + px * hw, rw.z + rw.dirZ * rw.length + pz * hw],
    [rw.x + rw.dirX * rw.length - px * hw, rw.z + rw.dirZ * rw.length - pz * hw],
  ].map(([x, z]) => project(x, rw.elev + 0.4, z));
  if (corners.some((c) => !c)) return;
  ctx.fillStyle = '#3c3f45';
  ctx.beginPath();
  corners.forEach((c, i) => (i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y)));
  ctx.closePath();
  ctx.fill();
  // Threshold bars and centreline dashes.
  ctx.fillStyle = '#f2f2f2';
  for (let k = -2; k <= 2; k++) {
    const off = k * 6;
    const a = project(rw.x + px * off - px * 1.6 + rw.dirX * 6, rw.elev + 0.6, rw.z + pz * off - pz * 1.6 + rw.dirZ * 6);
    const b = project(rw.x + px * off + px * 1.6 + rw.dirX * 6, rw.elev + 0.6, rw.z + pz * off + pz * 1.6 + rw.dirZ * 6);
    const c = project(rw.x + px * off + px * 1.6 + rw.dirX * 26, rw.elev + 0.6, rw.z + pz * off + pz * 1.6 + rw.dirZ * 26);
    const e = project(rw.x + px * off - px * 1.6 + rw.dirX * 26, rw.elev + 0.6, rw.z + pz * off - pz * 1.6 + rw.dirZ * 26);
    if (a && b && c && e) {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(e.x, e.y);
      ctx.closePath(); ctx.fill();
    }
  }
  for (let s = 60; s < rw.length - 30; s += 55) {
    const a = project(rw.x + rw.dirX * s - px * 0.9, rw.elev + 0.6, rw.z + rw.dirZ * s - pz * 0.9);
    const b = project(rw.x + rw.dirX * s + px * 0.9, rw.elev + 0.6, rw.z + rw.dirZ * s + pz * 0.9);
    const c = project(rw.x + rw.dirX * (s + 22) + px * 0.9, rw.elev + 0.6, rw.z + rw.dirZ * (s + 22) + pz * 0.9);
    const e = project(rw.x + rw.dirX * (s + 22) - px * 0.9, rw.elev + 0.6, rw.z + rw.dirZ * (s + 22) - pz * 0.9);
    if (a && b && c && e) {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(e.x, e.y);
      ctx.closePath(); ctx.fill();
    }
  }
  // Edge lights, lit and twinkling once the runway is the target.
  for (let s = 0; s <= rw.length; s += 42) {
    for (const side of [-1, 1]) {
      const p = project(rw.x + rw.dirX * s + px * hw * side, rw.elev + 1.2, rw.z + rw.dirZ * s + pz * hw * side);
      if (!p) continue;
      const lit = active || state.course.def.palette === 'dusk';
      ctx.fillStyle = lit ? (Math.sin(time * 3 + s) > 0 ? '#ffe27a' : '#ffb84d') : '#9aa0a8';
      ctx.beginPath();
      ctx.arc(p.x, p.y, clamp(2.2 * p.scale, 1, 5), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawObjects(ctx, state, pal, project) {
  const items = scatterNear(state.course, state.x, state.z, 950)
    .map((o) => ({ ...o, p: project(o.x, o.y, o.z) }))
    .filter((o) => o.p)
    .sort((a, b) => b.p.d - a.p.d);
  for (const o of items) {
    const s = o.p.scale * o.s;
    if (o.kind === 'tree') {
      ctx.fillStyle = pal.tree;
      ctx.beginPath();
      ctx.moveTo(o.p.x, o.p.y - 13 * s);
      ctx.lineTo(o.p.x - 5.5 * s, o.p.y);
      ctx.lineTo(o.p.x + 5.5 * s, o.p.y);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillStyle = pal.house;
      ctx.fillRect(o.p.x - 6 * s, o.p.y - 5 * s, 12 * s, 5 * s);
      ctx.fillStyle = pal.roof;
      ctx.beginPath();
      ctx.moveTo(o.p.x - 7.5 * s, o.p.y - 5 * s);
      ctx.lineTo(o.p.x, o.p.y - 9 * s);
      ctx.lineTo(o.p.x + 7.5 * s, o.p.y - 5 * s);
      ctx.closePath();
      ctx.fill();
    }
  }
  // Clouds: world-anchored puffs drifting past with parallax.
  const course = state.course;
  for (let i = 0; i < 26; i++) {
    const cell = 700;
    const ix = Math.floor(state.x / cell) + (i % 5) - 2;
    const iz = Math.floor(state.z / cell) + Math.floor(i / 5) - 1;
    const cx = ix * cell + cellHash(course.seed + 4242, ix, iz) * cell;
    const cz = iz * cell + cellHash(course.seed + 4243, ix, iz) * cell;
    const cy = 520 + cellHash(course.seed + 4244, ix, iz) * 260;
    const p = project(cx, cy, cz);
    if (!p || p.d > 3200) continue;
    ctx.fillStyle = state.course.def.palette === 'dusk' ? 'rgba(255,190,150,0.55)' : 'rgba(255,255,255,0.75)';
    const w = 60 * p.scale;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, w, w * 0.24, 0, 0, Math.PI * 2);
    ctx.ellipse(p.x - w * 0.4, p.y + w * 0.05, w * 0.6, w * 0.18, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawRings(ctx, state, project, time) {
  const rings = state.course.rings;
  const order = rings.map((r, i) => ({ r, i, p: project(r.x, r.y, r.z) })).filter((o) => o.p);
  order.sort((a, b) => b.p.d - a.p.d);
  for (const { r, i, p } of order) {
    const active = i === state.ringIndex;
    const done = i < state.ringIndex;
    const rp = r.radius * p.scale;
    if (rp < 2) continue;
    const pulse = active ? 1 + Math.sin(time * 4) * 0.06 : 1;
    ctx.save();
    if (active) {
      ctx.shadowColor = '#ffd23f';
      ctx.shadowBlur = 18;
      ctx.strokeStyle = '#ffd23f';
      ctx.lineWidth = clamp(rp * 0.14, 2.5, 10);
    } else if (done) {
      ctx.strokeStyle = 'rgba(110,230,140,0.4)';
      ctx.lineWidth = clamp(rp * 0.1, 1.5, 6);
    } else {
      ctx.strokeStyle = 'rgba(140,220,255,0.55)';
      ctx.lineWidth = clamp(rp * 0.1, 1.5, 6);
    }
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, rp * pulse, rp * pulse * 0.94, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    if (active) {
      ctx.fillStyle = '#fff3b0';
      ctx.font = 'bold 15px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`RING ${i + 1}`, p.x, p.y - rp * pulse - 8);
    }
  }
}

function drawPlane(ctx, state, time, cyOverride, scale) {
  const cx = W / 2;
  const cy = (cyOverride ?? 322) + Math.sin(time * 2.1) * 2.2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale ?? 1, scale ?? 1);
  ctx.rotate(state.roll * 0.82);
  // Wings with red tips.
  ctx.fillStyle = '#f4ead2';
  ctx.beginPath();
  ctx.moveTo(-96, 10); ctx.lineTo(-30, -2); ctx.lineTo(30, -2); ctx.lineTo(96, 10);
  ctx.lineTo(90, 20); ctx.lineTo(-90, 20); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#c73e2e';
  ctx.fillRect(-96, 8, 16, 12);
  ctx.fillRect(80, 8, 16, 12);
  // Tailplane.
  ctx.fillStyle = '#f4ead2';
  ctx.beginPath();
  ctx.moveTo(-30, 44); ctx.lineTo(30, 44); ctx.lineTo(24, 52); ctx.lineTo(-24, 52);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#c73e2e';
  ctx.beginPath();
  ctx.moveTo(-4, 30); ctx.lineTo(4, 30); ctx.lineTo(3, 48); ctx.lineTo(-3, 48);
  ctx.closePath(); ctx.fill();
  // Fuselage.
  const body = ctx.createLinearGradient(0, -34, 0, 52);
  body.addColorStop(0, '#fff7e0');
  body.addColorStop(0.55, '#f0d9a8');
  body.addColorStop(1, '#c8a15e');
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.ellipse(0, 10, 17, 44, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#c73e2e';
  ctx.fillRect(-17, 16, 34, 7);
  // Canopy with a glint.
  ctx.fillStyle = '#274b6d';
  ctx.beginPath();
  ctx.ellipse(0, -4, 10.5, 19, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(190,230,255,0.85)';
  ctx.beginPath();
  ctx.ellipse(-3.5, -11, 3.4, 7, -0.3, 0, Math.PI * 2);
  ctx.fill();
  // Propeller blur disc at the nose.
  ctx.fillStyle = 'rgba(40,40,48,0.28)';
  ctx.beginPath();
  ctx.ellipse(0, -36, 34, 6.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#2c2c33';
  ctx.beginPath();
  ctx.ellipse(0, -36, 5, 4, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  // Ground shadow when low (flight view only, not the showcase).
  const agl = altitudeAgl(state);
  if (!cyOverride && agl < 220) {
    ctx.fillStyle = `rgba(20,30,20,${clamp(0.32 - agl / 900, 0.05, 0.3)})`;
    ctx.beginPath();
    ctx.ellipse(cx + state.roll * 30, 392, 46, 8, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

function gauge(ctx, x, y, r, frac, label, value, color, ticks) {
  ctx.fillStyle = '#141a24';
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#5a6b80';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = '#8fa5bd';
  ctx.lineWidth = 1.5;
  for (let i = 0; i <= ticks; i++) {
    const a = Math.PI * 0.75 + (i / ticks) * Math.PI * 1.5;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * (r - 6), y + Math.sin(a) * (r - 6));
    ctx.lineTo(x + Math.cos(a) * (r - 2), y + Math.sin(a) * (r - 2));
    ctx.stroke();
  }
  const a = Math.PI * 0.75 + clamp(frac, 0, 1) * Math.PI * 1.5;
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + Math.cos(a) * (r - 8), y + Math.sin(a) * (r - 8));
  ctx.stroke();
  ctx.fillStyle = '#eaf2fb';
  ctx.font = 'bold 17px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(value, x, y + r * 0.52);
  ctx.fillStyle = '#9db4cc';
  ctx.font = 'bold 9px system-ui, sans-serif';
  ctx.fillText(label, x, y + r + 12);
}

function horizonBall(ctx, state, x, y, r) {
  ctx.save();
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.clip();
  ctx.translate(x, y);
  ctx.rotate(-state.roll);
  const pitchPx = clamp(state.pitch * 60, -r, r);
  ctx.fillStyle = '#3f8fd2';
  ctx.fillRect(-r * 1.6, -r * 1.6, r * 3.2, r * 1.6 + pitchPx);
  ctx.fillStyle = '#7a5a36';
  ctx.fillRect(-r * 1.6, pitchPx, r * 3.2, r * 1.6);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-r * 1.6, pitchPx); ctx.lineTo(r * 1.6, pitchPx); ctx.stroke();
  ctx.restore();
  ctx.strokeStyle = '#5a6b80';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x - 16, y); ctx.lineTo(x - 5, y); ctx.lineTo(x, y + 5); ctx.lineTo(x + 5, y); ctx.lineTo(x + 16, y);
  ctx.stroke();
  ctx.fillStyle = '#9db4cc';
  ctx.font = 'bold 9px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('HORIZON', x, y + r + 12);
}

function drawMinimap(ctx, state) {
  const x = W - 146;
  const y = 46;
  const w = 132;
  const h = 104;
  ctx.fillStyle = 'rgba(12,18,28,0.78)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#5a6b80';
  ctx.strokeRect(x, y, w, h);
  const course = state.course;
  const pts = [...course.rings.map((r) => ({ x: r.x, z: r.z })), { x: course.runway.x, z: course.runway.z }];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of [...pts, { x: state.x, z: state.z }, course.start]) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  }
  const mx = (px) => x + 8 + ((px - minX) / Math.max(1, maxX - minX)) * (w - 16);
  const mz = (pz) => y + h - 8 - ((pz - minZ) / Math.max(1, maxZ - minZ)) * (h - 16);
  // Valley river line.
  ctx.strokeStyle = '#3f8fd2';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let z = minZ; z <= maxZ; z += (maxZ - minZ) / 24) {
    const px = mx(valleyX(course.seed, z));
    const pz = mz(z);
    if (z === minZ) ctx.moveTo(px, pz); else ctx.lineTo(px, pz);
  }
  ctx.stroke();
  // Course line + rings.
  ctx.strokeStyle = 'rgba(255,210,63,0.65)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  course.rings.forEach((r, i) => (i === 0 ? ctx.moveTo(mx(r.x), mz(r.z)) : ctx.lineTo(mx(r.x), mz(r.z))));
  ctx.stroke();
  course.rings.forEach((r, i) => {
    ctx.fillStyle = i < state.ringIndex ? '#6ee68c' : i === state.ringIndex ? '#ffd23f' : '#8cdcff';
    ctx.beginPath(); ctx.arc(mx(r.x), mz(r.z), i === state.ringIndex ? 4 : 2.6, 0, Math.PI * 2); ctx.fill();
  });
  // Runway tick.
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(mx(course.runway.x), mz(course.runway.z));
  ctx.lineTo(mx(course.runway.x + course.runway.dirX * course.runway.length), mz(course.runway.z + course.runway.dirZ * course.runway.length));
  ctx.stroke();
  // Plane marker.
  const px = mx(state.x);
  const pz = mz(state.z);
  ctx.save();
  ctx.translate(px, pz);
  ctx.rotate(state.heading);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(0, -6); ctx.lineTo(4, 5); ctx.lineTo(-4, 5); ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#9db4cc';
  ctx.font = 'bold 9px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('MAP', x + 5, y + 12);
}

function drawHUD(ctx, state, time) {
  const course = state.course;
  // Top-left flight data.
  ctx.fillStyle = 'rgba(12,18,28,0.72)';
  ctx.fillRect(10, 10, 234, 66);
  ctx.strokeStyle = '#5a6b80';
  ctx.strokeRect(10, 10, 234, 66);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffd23f';
  ctx.font = 'bold 21px system-ui, sans-serif';
  const ringLabel = state.ringIndex < course.rings.length ? `RING ${state.ringIndex + 1}/${course.rings.length}` : 'LAND IT';
  ctx.fillText(ringLabel, 20, 36);
  ctx.fillStyle = '#eaf2fb';
  ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.fillText(`SCORE ${state.score}`, 20, 58);
  ctx.fillText(`TIME ${formatTime(state.time)} / ${formatTime(course.def.par)}`, 136, 58);

  // Compass strip, top centre.
  const cx = W / 2;
  ctx.fillStyle = 'rgba(12,18,28,0.78)';
  ctx.fillRect(cx - 130, 10, 260, 40);
  ctx.strokeStyle = '#5a6b80';
  ctx.strokeRect(cx - 130, 10, 260, 40);
  const hdg = headingDeg(state);
  ctx.textAlign = 'center';
  for (let off = -60; off <= 60; off += 10) {
    const deg = ((Math.round(hdg / 10) * 10 + off) % 360 + 360) % 360;
    const x = cx + (deg - hdg > 180 ? deg - hdg - 360 : deg - hdg < -180 ? deg - hdg + 360 : deg - hdg) * 2;
    if (x < cx - 126 || x > cx + 126) continue;
    ctx.strokeStyle = '#8fa5bd';
    ctx.beginPath(); ctx.moveTo(x, 38); ctx.lineTo(x, 46); ctx.stroke();
    if (deg % 30 === 0) {
      ctx.fillStyle = '#eaf2fb';
      ctx.font = 'bold 12px system-ui, sans-serif';
      const label = deg === 0 ? 'N' : deg === 90 ? 'E' : deg === 180 ? 'S' : deg === 270 ? 'W' : String(deg / 10);
      ctx.fillText(label, x, 32);
    }
  }
  ctx.fillStyle = '#ffd23f';
  ctx.beginPath();
  ctx.moveTo(cx - 6, 12); ctx.lineTo(cx + 6, 12); ctx.lineTo(cx, 20); ctx.closePath(); ctx.fill();
  ctx.font = 'bold 17px system-ui, sans-serif';
  ctx.fillText(`HDG ${String(Math.round(hdg)).padStart(3, '0')}°`, cx, 66);

  drawMinimap(ctx, state);

  // Guidance arrow + distance.
  const g = guidance(state);
  const arrowX = cx + clamp(Math.sin(g.bearingErr) * 220, -240, 240);
  ctx.save();
  ctx.translate(arrowX, 96);
  ctx.rotate(clamp(g.bearingErr, -1.4, 1.4));
  ctx.fillStyle = '#ffd23f';
  ctx.beginPath();
  ctx.moveTo(0, -13); ctx.lineTo(9, 8); ctx.lineTo(0, 3); ctx.lineTo(-9, 8); ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#fff3b0';
  ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`${Math.round(g.dist)} m`, arrowX, 122);

  // Warnings.
  const warnings = [];
  if (state.stalled) warnings.push(['STALL', '#ff5252']);
  if (altitudeAgl(state) < 70 && state.status === 'flying') warnings.push(['TERRAIN', '#ff5252']);
  if (state.fuel < 18 && !state.engineOut) warnings.push(['LOW FUEL', '#ffb84d']);
  if (state.engineOut) warnings.push(['ENGINE OUT', '#ff5252']);
  warnings.forEach(([label, color], i) => {
    if (Math.sin(time * 6) > -0.4) {
      ctx.fillStyle = color;
      ctx.font = 'bold 19px system-ui, sans-serif';
      ctx.fillText(`⚠ ${label}`, cx, 148 + i * 24);
    }
  });

  // Instrument panel.
  ctx.fillStyle = 'rgba(10,14,22,0.88)';
  ctx.fillRect(0, 398, W, 82);
  ctx.strokeStyle = '#5a6b80';
  ctx.beginPath(); ctx.moveTo(0, 398); ctx.lineTo(W, 398); ctx.stroke();
  const altFt = Math.round(state.y * 3.281);
  gauge(ctx, 62, 438, 30, state.speed / 210, 'SPEED KT', String(Math.round(state.speed)), state.stalled ? '#ff5252' : '#ffd23f', 7);
  gauge(ctx, 148, 438, 30, clamp(altFt / 5000, 0, 1), 'ALT FT', String(altFt), '#8cdcff', 5);
  horizonBall(ctx, state, 238, 438, 30);
  gauge(ctx, 330, 438, 30, clamp(state.fuel / 100, 0, 1), 'FUEL', `${Math.round(state.fuel)}%`, state.fuel < 18 ? '#ff5252' : '#6ee68c', 4);
  // Vertical speed bar.
  const vsx = 404;
  ctx.fillStyle = '#141a24';
  ctx.fillRect(vsx, 410, 22, 56);
  ctx.strokeStyle = '#5a6b80';
  ctx.strokeRect(vsx, 410, 22, 56);
  const vsFrac = clamp(state.vy / 18, -1, 1);
  ctx.fillStyle = state.vy >= 0 ? '#6ee68c' : '#ffb84d';
  ctx.fillRect(vsx + 3, 438 - Math.max(0, vsFrac * 25), 16, Math.abs(vsFrac * 25));
  ctx.fillStyle = '#eaf2fb';
  ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`${state.vy >= 0 ? '+' : ''}${state.vy.toFixed(1)}`, vsx + 11, 480 - 4);
  ctx.fillStyle = '#9db4cc';
  ctx.font = 'bold 9px system-ui, sans-serif';
  ctx.fillText('V/S', vsx + 11, 480 - 16);
  // Throttle bar + readouts on the right of the panel.
  ctx.textAlign = 'left';
  ctx.fillStyle = '#9db4cc';
  ctx.font = 'bold 10px system-ui, sans-serif';
  ctx.fillText('THROTTLE', 446, 416);
  ctx.fillStyle = '#141a24';
  ctx.fillRect(446, 420, 130, 14);
  ctx.strokeStyle = '#5a6b80';
  ctx.strokeRect(446, 420, 130, 14);
  ctx.fillStyle = state.engineOut ? '#ff5252' : '#ffd23f';
  ctx.fillRect(448, 422, 126 * state.throttle, 10);
  ctx.fillStyle = '#eaf2fb';
  ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.fillText(`AGL ${Math.round(altitudeAgl(state) * 3.281)} ft`, 446, 456);
  ctx.fillText(`RINGS ${state.ringsHit}/${course.rings.length}`, 446, 474);
  ctx.fillStyle = '#9db4cc';
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillText('W/S throttle · ←→ roll · ↑↓ pitch · drag steers · M mute', 592, 456);
  ctx.fillText(course.def.name, 592, 474);
}

function drawParticles(ctx, particles, project) {
  for (const p of particles) {
    const pr = project(p.x, p.y, p.z);
    if (!pr) continue;
    ctx.fillStyle = p.color;
    ctx.globalAlpha = clamp(p.life, 0, 1);
    ctx.beginPath();
    ctx.arc(pr.x, pr.y, clamp(3 * pr.scale, 1.5, 6), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

export function drawScene(ctx, state, opts) {
  const time = opts.time || 0;
  const pal = PALETTES[state.course.def.palette] || PALETTES.day;
  const project = projector(state);
  ctx.save();
  if (opts.shake > 0 && !opts.reducedMotion) {
    const s = opts.shake * opts.shake * 7;
    ctx.translate(Math.sin(time * 47) * s, Math.cos(time * 53) * s);
  }
  drawSky(ctx, state, pal);
  drawTerrain(ctx, state, pal, project);
  drawRunway(ctx, state, project, time);
  drawObjects(ctx, state, pal, project);
  drawRings(ctx, state, project, time);
  if (opts.particles) drawParticles(ctx, opts.particles, project);
  if (!opts.noPlane) drawPlane(ctx, state, time, opts.planeCy, opts.planeScale);
  ctx.restore();
  // Speed lines at high throttle.
  if (state.throttle > 0.8 && state.status === 'flying' && !opts.reducedMotion) {
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + time * 0.7;
      const r0 = 210 + Math.sin(time * 9 + i) * 24;
      ctx.beginPath();
      ctx.moveTo(W / 2 + Math.cos(a) * r0, 240 + Math.sin(a) * r0 * 0.6);
      ctx.lineTo(W / 2 + Math.cos(a) * (r0 + 46), 240 + Math.sin(a) * (r0 + 46) * 0.6);
      ctx.stroke();
    }
  }
  if (opts.hud !== false) drawHUD(ctx, state, time);
}

function panel(ctx, x, y, w, h) {
  ctx.fillStyle = 'rgba(10,16,26,0.9)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, w, h);
}

function button(ctx, r, label) {
  ctx.fillStyle = '#1d2c42';
  ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.strokeStyle = '#ffd23f';
  ctx.lineWidth = 2;
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.fillStyle = '#fff3b0';
  ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, r.x + r.w / 2, r.y + 22);
}

export function drawTitle(ctx, demoState, courses, bests, time) {
  drawScene(ctx, demoState, { time, hud: false, particles: [], noPlane: true });
  ctx.fillStyle = 'rgba(8,12,20,0.45)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd23f';
  ctx.font = 'bold 52px system-ui, sans-serif';
  ctx.fillText('SKYLANE', W / 2, 66);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 21px system-ui, sans-serif';
  ctx.fillText('R I N G   R U N N E R', W / 2, 94);
  ctx.font = '14px system-ui, sans-serif';
  ctx.fillStyle = '#cfe3f7';
  ctx.fillText('Thread every ring, then grease the landing. Three courses, full instruments.', W / 2, 118);

  courses.forEach((c, i) => {
    const r = LAYOUT.cards[i];
    panel(ctx, r.x, r.y, r.w, r.h);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffd23f';
    ctx.font = 'bold 19px system-ui, sans-serif';
    ctx.fillText(`${i + 1}. ${c.name}`, r.x + 14, r.y + 28);
    ctx.fillStyle = '#eaf2fb';
    ctx.font = '13px system-ui, sans-serif';
    wrapText(ctx, c.blurb, r.x + 14, r.y + 50, r.w - 28, 16);
    ctx.font = 'bold 14px system-ui, sans-serif';
    ctx.fillText(`${c.rings} rings · par ${formatTime(c.par)}`, r.x + 14, r.y + 96);
    ctx.fillStyle = '#9db4cc';
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillText(bests[i] ? `Best ${bests[i]}` : 'No score yet', r.x + 14, r.y + 114);
  });

  // Showcase aircraft banking across the card tops.
  drawPlane(ctx, demoState, time, 140, 0.46);

  panel(ctx, 36, 292, 696, 128);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffd23f';
  ctx.font = 'bold 16px system-ui, sans-serif';
  ctx.fillText('HOW TO FLY', 54, 318);
  ctx.fillStyle = '#eaf2fb';
  ctx.font = '13.5px system-ui, sans-serif';
  const lines = [
    'W / S — throttle up / down        ← → or A / D — roll & turn        ↑ ↓ — climb / dive        Mouse drag also steers',
    'Fly through the gold ring, follow the arrow, then land on the lit runway: aligned, slow, gentle.',
    'Instruments: SPEED (kt) · ALT (ft) · HORIZON ball · FUEL · V/S vertical speed · HDG compass · MAP top-right',
    'Watch for STALL below 52 kt, TERRAIN warnings near the ground, and LOW FUEL — empty tanks mean a glide.',
  ];
  lines.forEach((line, i) => ctx.fillText(line, 54, 342 + i * 20));
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff3b0';
  ctx.font = 'bold 16px system-ui, sans-serif';
  ctx.fillText('Press 1, 2 or 3 — or click a course — to take off', W / 2, 446);
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const words = text.split(' ');
  let line = '';
  let yy = y;
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, yy);
      line = word;
      yy += lineHeight;
    } else {
      line = test;
    }
  }
  if (line) ctx.fillText(line, x, yy);
}

export function drawVictory(ctx, state, breakdown, time) {
  drawScene(ctx, state, { time, hud: true, particles: [] });
  ctx.fillStyle = 'rgba(8,12,20,0.55)';
  ctx.fillRect(0, 0, W, H);
  panel(ctx, 164, 54, 440, 316);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#6ee68c';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.fillText('✈ LANDED', W / 2, 100);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 17px system-ui, sans-serif';
  ctx.fillText(`${state.course.def.name} — ${state.landingGrade} landing`, W / 2, 126);
  const rows = [
    [`Rings ${state.ringsHit}/${state.course.rings.length}`, breakdown.ringPoints],
    [`Time ${formatTime(state.time)} (par ${formatTime(state.course.def.par)})`, breakdown.timeBonus],
    [`Landing: ${state.landingGrade}`, breakdown.landingPoints],
    [`Fuel left ${Math.round(state.fuel)}%`, breakdown.fuelBonus],
  ];
  ctx.font = '16px system-ui, sans-serif';
  rows.forEach(([label, pts], i) => {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#cfe3f7';
    ctx.fillText(label, 206, 164 + i * 30);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(pts), 562, 164 + i * 30);
  });
  ctx.strokeStyle = '#5a6b80';
  ctx.beginPath(); ctx.moveTo(206, 282); ctx.lineTo(562, 282); ctx.stroke();
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffd23f';
  ctx.font = 'bold 21px system-ui, sans-serif';
  ctx.fillText('TOTAL', 206, 312);
  ctx.textAlign = 'right';
  ctx.fillText(String(breakdown.total), 562, 312);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd23f';
  ctx.font = 'bold 44px system-ui, sans-serif';
  ctx.fillText(`RANK ${breakdown.rank}`, W / 2, 358);
  LAYOUT.victoryButtons.forEach((r) => button(ctx, r, r.label));
}

export function drawCrash(ctx, state, breakdown, time) {
  drawScene(ctx, state, { time, hud: true, particles: [] });
  ctx.fillStyle = 'rgba(20,8,8,0.55)';
  ctx.fillRect(0, 0, W, H);
  panel(ctx, 164, 54, 440, 316);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ff6b5e';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.fillText('CRASHED', W / 2, 100);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 16px system-ui, sans-serif';
  wrapText(ctx, state.crashCause, W / 2 - 190, 132, 380, 20);
  const rows = [
    [`Rings cleared`, `${state.ringsHit}/${state.course.rings.length}`],
    [`Time aloft`, formatTime(state.time)],
    [`Score`, String(breakdown.total)],
    [`Course`, state.course.def.name],
  ];
  ctx.font = '16px system-ui, sans-serif';
  rows.forEach(([label, val], i) => {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#cfe3f7';
    ctx.fillText(label, 206, 190 + i * 32);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(val, 562, 190 + i * 32);
  });
  ctx.textAlign = 'center';
  ctx.fillStyle = '#9db4cc';
  ctx.font = '14px system-ui, sans-serif';
  ctx.fillText('The valley forgives. Fly it again.', W / 2, 340);
  LAYOUT.crashButtons.forEach((r) => button(ctx, r, r.label));
}
