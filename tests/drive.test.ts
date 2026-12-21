// Autopilot drive through the REAL world's physics (no rendering). Fails if the car gets stuck.
// Run: npx tsx tests/drive.test.ts [world] [seconds] [#@lat,lon,heading]
import R from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { Terrain } from '../src/world/terrain';
import { Roads } from '../src/world/roads';
import { buildBuildings } from '../src/world/buildings';
import { Car, HATCHBACK } from '../src/vehicle/car';
import { llToLocal } from '../src/geo';
await R.init();
const world = process.argv[2] || 'demo', secs = +(process.argv[3] || 60), hash = process.argv[4];
const dir = `public/world/${world}/`;
const meta = JSON.parse(readFileSync(dir + 'meta.json', 'utf8'));
const buf = (f: string) => { const b = readFileSync(dir + f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const W = new R.World({ x: 0, y: -9.81, z: 0 });
const terrain = new Terrain(meta.grid, buf('terrain.bin'), buf('terrain_flags.bin'), meta.water_level, buf('terrain_tunnels.bin'));
terrain.buildCollider(R, W);
const roads = new Roads(JSON.parse(readFileSync(dir + 'roads.json', 'utf8')));
const m = new THREE.MeshBasicMaterial();
roads.build(R, W, { road: m, mark: m, glow: m, tunnel: m }, undefined, terrain);
buildBuildings(JSON.parse(readFileSync(dir + 'buildings.json', 'utf8')), R, W);
const car = new Car(R, W, HATCHBACK);
let sx = meta.spawn.x, sn = meta.spawn.n, sh = meta.spawn.heading;
if (hash) { const p = hash.replace('#@', '').split(',').map(Number); const l = llToLocal(p[0], p[1]); sx = l.x; sn = l.n; sh = p[2] ?? 0; }
const start = roads.nearest(sx, sn, 60, sh === meta.spawn.heading ? undefined : undefined)!;
car.place(start.x, start.h + 1, -start.n, sh);
let dist = 0, stuck = 0, worst = 0, last = { x: start.x, n: start.n };
let airFrames = 0, airRun = 0, longestAir = 0; const airSpots: string[] = [];
const names: string[] = [];
for (let i = 0; i < secs * 60; i++) {
  const t = car.body.translation(), n = -t.z;
  const f = new THREE.Vector3(1, 0, 0).applyQuaternion(car.rot());
  const near = roads.nearest(t.x, n, 25, t.y - 0.5);
  let steer = 0;
  if (near) {
    let dx = near.dirX, dn = near.dirN;
    if (dx * f.x + dn * -f.z < 0) { dx = -dx; dn = -dn; }        // follow the road in our direction of travel
    const lat = (t.x - near.x) * dn - (n - near.n) * dx;           // + = right of centreline
    const want = Math.atan2(dx, dn) - THREE.MathUtils.clamp(lat * 0.08, -0.4, 0.4);
    const have = Math.atan2(f.x, -f.z);
    let err = want - have; while (err > Math.PI) err -= 2 * Math.PI; while (err < -Math.PI) err += 2 * Math.PI;
    steer = THREE.MathUtils.clamp(-err * 2.5, -1, 1);
    const nm = near.road.n || near.road.c; if (names[names.length - 1] !== nm) names.push(nm);
  }
  const target = +(process.env.SPEED || 17); // m/s (17 = 38 mph)
  car.update({ throttle: car.speed < target ? 1 : 0, brake: car.speed > target + 3 ? 0.5 : 0, steer, handbrake: false });
  W.step();
  if (car.wheelsOnGround() === 0 && Math.abs(car.speed) > 5) { airFrames++; airRun++; if (airRun === 6) { const q = car.body.translation(); airSpots.push(`x=${q.x.toFixed(0)} n=${(-q.z).toFixed(0)}`); } longestAir = Math.max(longestAir, airRun); } else airRun = 0;
  if (process.env.TRACE && i % 60 === 59) { const q = car.body.translation(); const nn = roads.nearest(q.x, -q.z, 25, q.y - 0.5); console.log(`t=${(i/60).toFixed(0)} x=${q.x.toFixed(1)} n=${(-q.z).toFixed(1)} y=${q.y.toFixed(1)} v=${car.speed.toFixed(1)} road=${nn?.road.id} tu=${nn?.road.tu} roadH=${nn?.h.toFixed(1)} d=${nn?.d.toFixed(1)} steer=${steer.toFixed(2)} wheels=${car.wheelsOnGround()}`); }
  if (i % 60 === 59) {
    const p = car.body.translation(); const d = Math.hypot(p.x - last.x, -p.z - last.n); dist += d; last = { x: p.x, n: -p.z };
    if (i > 600 && d < 2) stuck++; else stuck = 0;
    worst = Math.max(worst, stuck);
    if (stuck >= 5) break;
  }
}
const p = car.body.translation();
console.log(`drove ${dist.toFixed(0)} m in ${secs} s, final speed ${(car.speed * 2.237).toFixed(0)} mph, at x=${p.x.toFixed(0)} n=${(-p.z).toFixed(0)} y=${p.y.toFixed(1)}`);
console.log('route:', names.slice(0, 14).join(' → '));
console.log(`airborne: ${(airFrames / 60).toFixed(2)} s total, longest ${(longestAir / 60).toFixed(2)} s, jumps>0.1s at: ${airSpots.slice(0, 8).join('; ') || 'none'}`);
const ok = worst < 5 && dist > secs * 8 && longestAir < 12;
console.log(ok ? 'PASS drive test' : 'FAIL drive test (stuck or too slow)');
process.exitCode = ok ? 0 : 1;
