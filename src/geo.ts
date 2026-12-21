// Game coordinates: x = metres east, n = metres north of the Point State Park fountain,
// h = elevation in metres (NAVD88). Three.js world = (x, h, -n).
// Identical formulas to pipeline/geo.py.
const A = 6378137.0;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
export const ORIGIN = { lat: 40.4417, lon: -80.0124 };
const e4 = E2 * E2, e6 = E2 ** 3;
const C0 = 1 - E2 / 4 - (3 * e4) / 64 - (5 * e6) / 256;
const C2 = (3 * E2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024;
const C4 = (15 * e4) / 256 + (45 * e6) / 1024;
const C6 = (35 * e6) / 3072;
const rad = Math.PI / 180;
const merid = (p: number) => A * (C0 * p - C2 * Math.sin(2 * p) + C4 * Math.sin(4 * p) - C6 * Math.sin(6 * p));
const Nrad = (p: number) => A / Math.sqrt(1 - E2 * Math.sin(p) ** 2);
const M0 = merid(ORIGIN.lat * rad);

export function llToLocal(lat: number, lon: number): { x: number; n: number } {
  const p = lat * rad;
  return { x: (lon - ORIGIN.lon) * rad * Nrad(p) * Math.cos(p), n: merid(p) - M0 };
}

export function localToLl(x: number, n: number): { lat: number; lon: number } {
  const target = n + M0;
  let p = ORIGIN.lat * rad;
  for (let i = 0; i < 4; i++) {
    const s = Math.sin(p);
    p -= (merid(p) - target) / ((A * (1 - E2)) / (1 - E2 * s * s) ** 1.5);
  }
  return { lat: p / rad, lon: ORIGIN.lon + x / (Nrad(p) * Math.cos(p)) / rad };
}

/** Compass heading in degrees (0 = north, 90 = east) from a Three.js direction. */
export function headingFromDir(dx: number, dz: number): number {
  return ((Math.atan2(dx, -dz) / rad) % 360 + 360) % 360;
}
