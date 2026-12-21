// Lane clearance audit: sweeps a car-sized box (0.5-2.9 m above the surface) along every lane of every road.
// Anything it touches is an obstruction. Run: npx tsx tests/audit.test.ts [world] [maxListed]
import R from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { readFileSync, writeFileSync } from 'node:fs';
import { Terrain } from '../src/world/terrain';
import { Roads, type Road } from '../src/world/roads';
import { buildBuildings } from '../src/world/buildings';
import { localToLl } from '../src/geo';
await R.init();
const world = process.argv[2] || 'demo', maxListed = +(process.argv[3] || 25);
const dir = `public/world/${world}/`;
const meta = JSON.parse(readFileSync(dir + 'meta.json', 'utf8'));
const buf = (f: string) => { const b = readFileSync(dir + f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const W = new R.World({ x: 0, y: -9.81, z: 0 });
const reg = new Map<number, string>();
const terrain = new Terrain(meta.grid, buf('terrain.bin'), buf('terrain_flags.bin'), meta.water_level, buf('terrain_tunnels.bin'));
reg.set(terrain.buildCollider(R, W).handle, 'terrain');
const roadList: Road[] = JSON.parse(readFileSync(dir + 'roads.json', 'utf8'));
const roads = new Roads(roadList);
const m = new THREE.MeshBasicMaterial();
roads.build(R, W, { road: m, mark: m, glow: m, tunnel: m }, reg, terrain);
const blds = JSON.parse(readFileSync(dir + 'buildings.json', 'utf8'));
buildBuildings(blds, R, W, reg);
W.step();
const counts: Record<string, number> = {};
const clusters = new Map<string, { kind: string; road: string; n: number; x: number; n_: number; h: number; heading: number }>();
let samples = 0, blocked = 0;
const box = new R.Cuboid(1.0, 1.2, 0.8);
for (const r of roadList) {
  if (r.tu) continue;
  const P = r.p, lanes = Math.max(1, r.l), lw = r.w / lanes;
  for (let k = 0; k + 5 < P.length; k += 3) {
    const ax = P[k], an = P[k + 1], ah = P[k + 2], bx = P[k + 3], bn = P[k + 4], bh = P[k + 5];
    const L = Math.hypot(bx - ax, bn - an); if (L < 0.5) continue;
    const dx = (bx - ax) / L, dn = (bn - an) / L;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(dn, dx));
    for (let s = 1; s < L; s += 8) {
      const t = s / L;
      for (let li = 0; li < lanes; li++) {
        const off = -r.w / 2 + lw * (li + 0.5);
        const x = ax + dx * s + dn * off, n = an + dn * s - dx * off, h = ah + (bh - ah) * t;
        samples++;
        const kinds = new Set<string>();
        W.intersectionsWithShape({ x, y: h + 1.7, z: -n }, q, box, (c) => { kinds.add(reg.get(c.handle) ?? '?'); return true; });
        if (!kinds.size) continue;
        blocked++;
        for (const kd of kinds) {
          counts[kd] = (counts[kd] || 0) + 1;
          const key = `${kd}|${r.id}`;
          const cl = clusters.get(key);
          if (cl) cl.n++; else clusters.set(key, { kind: kd, road: `${r.n || r.c} (way ${r.id}${r.br ? ', bridge' : ''})`, n: 1, x, n_: n, h, heading: (Math.atan2(dx, dn) * 180 / Math.PI + 360) % 360 });
        }
      }
    }
  }
}
const list = [...clusters.values()].sort((a, b) => b.n - a.n);
console.log(`lane samples ${samples}, obstructed ${blocked} (${(100 * blocked / samples).toFixed(2)}%)`);
console.log('by kind:', JSON.stringify(counts));
for (const c of list.slice(0, maxListed)) {
  const { lat, lon } = localToLl(c.x, c.n_);
  console.log(`${String(c.n).padStart(4)} × ${c.kind.padEnd(8)} on ${c.road}  #@${lat.toFixed(6)},${lon.toFixed(6)},${Math.round(c.heading)}`);
}
writeFileSync(`tests/audit_${world}.json`, JSON.stringify({ samples, blocked, counts, clusters: list }, null, 1));
