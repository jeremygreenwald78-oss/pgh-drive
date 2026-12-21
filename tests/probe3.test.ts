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
const terrain = new Terrain(meta.grid, buf('terrain.bin'), buf('terrain_flags.bin'), meta.water_level, buf('terrain_tunnels.bin'));
kinds.set(terrain.buildCollider(R, W).handle, 'TERRAIN');
const reg = new Map<number, string>();
const roads = new Roads(JSON.parse(readFileSync(dir + 'roads.json', 'utf8')));
const m = new THREE.MeshBasicMaterial();
roads.build(R, W, { road: m, mark: m, glow: m, tunnel: m }, reg, terrain);
reg.forEach((v, k) => kinds.set(k, v));
W.colliders.forEach((c) => { if (!kinds.has(c.handle)) kinds.set(c.handle, 'roads'); });
buildBuildings(JSON.parse(readFileSync(dir + 'buildings.json', 'utf8')), R, W);
W.colliders.forEach((c) => { if (!kinds.has(c.handle)) kinds.set(c.handle, 'BUILDING'); });
W.step();
const [x, n] = process.argv.slice(2, 4).map(Number);
const near = roads.nearest(x, n, 10, +(process.argv[4] || 243))!;
for (let a = -2; a <= 8; a += 2) {
  const px = near.x + near.dirX * a, pn = near.n + near.dirN * a, h = near.h;
  const hits: string[] = [];
  W.intersectionsWithShape({ x: px, y: h + 1.0, z: -pn }, new THREE.Quaternion(), new R.Ball(0.9), (c) => {
    const tr = c.translation(); hits.push(`${kinds.get(c.handle)}#${c.handle}(shape ${c.shapeType()})`); return true; });
  console.log(`ahead ${a} m at (${px.toFixed(1)},${pn.toFixed(1)}) road h=${h.toFixed(2)} hits: ${hits.join(' ')}`);
}
