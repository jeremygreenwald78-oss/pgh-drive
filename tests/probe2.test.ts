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
const roadList = JSON.parse(readFileSync(dir + 'roads.json', 'utf8'));
const roads = new Roads(roadList);
const m = new THREE.MeshBasicMaterial();
roads.build(R, W, { road: m, mark: m, glow: m, tunnel: m });
W.colliders.forEach((c) => { if (!kinds.has(c.handle)) kinds.set(c.handle, 'roads'); });
buildBuildings(JSON.parse(readFileSync(dir + 'buildings.json', 'utf8')), R, W);
W.colliders.forEach((c) => { if (!kinds.has(c.handle)) kinds.set(c.handle, 'BUILDING'); });
W.step();
// walk the inbound path: tunnel 28411466 then bridge 24957029, lane centre
const path: number[][] = [];
for (const id of [28411466, 24957029]) { const r = roadList.find((r: any) => r.id === id); for (let k = 0; k < r.p.length; k += 3) path.push([r.p[k], r.p[k + 1], r.p[k + 2]]); }
let acc = 0;
for (let i = 1; i < path.length; i++) {
  const [ax, an, ah] = path[i - 1], [bx, bn, bh] = path[i];
  const L = Math.hypot(bx - ax, bn - an);
  for (let s = 0; s < L; s += 5) {
    const t = s / L, x = ax + (bx - ax) * t, n = an + (bn - an) * t, h = ah + (bh - ah) * t;
    const d = acc + s;
    if (d < 500) continue;
    const yaw = Math.atan2(-(bn - an), bx - ax); // three: dir (dx, -dn)
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
    const hits = new Set<string>();
    W.intersectionsWithShape({ x, y: h + 0.9, z: -n }, q, new R.Cuboid(2.0, 0.45, 0.85), (c) => { hits.add(kinds.get(c.handle)!); return true; });
    const down = W.castRay(new R.Ray({ x, y: h + 3, z: -n }, { x: 0, y: -1, z: 0 }), 10, true);
    const top = down ? (h + 3 - down.timeOfImpact) : NaN;
    const flag = hits.size || Math.abs(top - h) > 0.4 ? '  <<<' : '';
    if (Math.round(d) % 10 === 0 || flag) console.log(`d=${d.toFixed(0)} x=${x.toFixed(0)} n=${n.toFixed(0)} centreline=${h.toFixed(2)} surface=${top.toFixed(2)} (${down ? kinds.get(down.collider.handle) : '-'}) terrain=${terrain.heightAt(x, n).toFixed(1)} box_hits=[${[...hits]}]${flag}`);
  }
  acc += L;
}
