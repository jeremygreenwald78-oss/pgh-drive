import R from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { Terrain } from '../src/world/terrain';
import { Roads } from '../src/world/roads';
import { buildBuildings } from '../src/world/buildings';
await R.init();
const dir = 'public/world/demo/';
const meta = JSON.parse(readFileSync(dir + 'meta.json', 'utf8'));
const buf = (f: string) => { const b = readFileSync(dir + f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const W = new R.World({ x: 0, y: -9.81, z: 0 });
const kinds = new Map<number, string>();
const terrain = new Terrain(meta.grid, buf('terrain.bin'), buf('terrain_flags.bin'), meta.water_level);
kinds.set(terrain.buildCollider(R, W).handle, 'terrain');
const before = W.colliders.len();
const roads = new Roads(JSON.parse(readFileSync(dir + 'roads.json', 'utf8')));
const m = new THREE.MeshBasicMaterial();
roads.build(R, W, { road: m, mark: m, glow: m, tunnel: m });
W.colliders.forEach((c) => { if (!kinds.has(c.handle)) kinds.set(c.handle, 'roads/bridges/tunnels'); });
buildBuildings(JSON.parse(readFileSync(dir + 'buildings.json', 'utf8')), R, W);
W.colliders.forEach((c) => { if (!kinds.has(c.handle)) kinds.set(c.handle, 'buildings'); });
W.step();
// sweep a car-sized box along the path from inside the tunnel to beyond the stop point
const [x0, n0, x1, n1] = [-200, -540, -100, -440];
for (let s = 0; s <= 20; s++) {
  const x = x0 + (x1 - x0) * s / 20, n = n0 + (n1 - n0) * s / 20;
  const near = roads.nearest(x, n, 15, 234)!;
  const y = near.h + 0.75;
  const hits: string[] = [];
  const yaw = Math.atan2(near.dirN, near.dirX);
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  W.intersectionsWithShape({ x: near.x, y, z: -near.n }, q, new R.Cuboid(2.0, 0.45, 0.85), (c) => { hits.push(kinds.get(c.handle)!); return true; });
  const down = W.castRay(new R.Ray({ x: near.x, y: y + 20, z: -near.n }, { x: 0, y: -1, z: 0 }), 40, true);
  console.log(`d=${(s * Math.hypot(x1 - x0, n1 - n0) / 20).toFixed(0).padStart(3)}m road '${near.road.n}' br=${near.road.br} tu=${near.road.tu} deck=${near.h.toFixed(2)} terrain=${terrain.heightAt(near.x, near.n).toFixed(2)} topHit=${down ? (y + 20 - down.timeOfImpact).toFixed(2) + ' ' + kinds.get(down.collider.handle) : '-'} blocked_by=[${[...new Set(hits)].join(',')}]`);
}
