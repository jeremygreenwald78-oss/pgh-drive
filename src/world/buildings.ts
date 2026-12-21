import * as THREE from 'three';
import type RAPIER_T from '@dimforge/rapier3d-compat';
import { GeoBuilder, chunkKey, hash01 } from './builder';

export interface Building { id: string; h: number; b: number; mh?: number; k?: string; nm?: string; p: number[] }

// Tier 2 landmarks by name: colour only for the demo. [VERIFY colours against reference photos]
const LANDMARKS: [RegExp, string][] = [
  [/ppg place|one ppg/i, '#3b4b5c'],
  [/u\.?s\.? steel tower|steel tower/i, '#6b4a36'],
  [/gulf tower/i, '#cdbf9e'],
  [/courthouse/i, '#a39276'],
  [/cathedral of learning/i, '#b8ab90'],
  [/blockhouse/i, '#9a5a3c'],
];
const KIT = {
  house: ['#9b4a3a', '#b5654a', '#d8d2c2', '#a8b2b8', '#c9b48e', '#7d8a6a', '#e3dccb'],
  midrise: ['#8c4636', '#a8644a', '#b8a58a', '#9a8f80', '#c7bba3', '#7f7a72'],
  tower: ['#8a929a', '#a09a8c', '#5d6a75', '#b9b2a2', '#6f7c86', '#c2c6c8'],
};

function windowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#5b6670';
  for (const [x, y] of [[8, 10], [40, 10], [8, 42], [40, 42]]) g.fillRect(x, y, 16, 14);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function buildBuildings(list: Building[], R: typeof RAPIER_T, world: RAPIER_T.World, registry?: Map<number, string>) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, map: typeof document !== 'undefined' ? windowTexture() : null });
  const buckets = new Map<string, GeoBuilder>();
  const col = new THREE.Color(), roof = new THREE.Color();
  for (const b of list) {
    const ring: THREE.Vector2[] = [];
    for (let k = 0; k < b.p.length; k += 2) ring.push(new THREE.Vector2(b.p[k], b.p[k + 1]));
    if (ring.length < 3) continue;
    const top = b.b + 0.5 + b.h, bot = b.mh ? b.b + 0.5 + b.mh : b.b;
    const landmark = b.nm ? LANDMARKS.find(([re]) => re.test(b.nm!)) : undefined;
    const kit = b.h > 45 ? KIT.tower : b.h > 13 ? KIT.midrise : KIT.house;
    col.set(landmark ? landmark[1] : kit[Math.floor(hash01(b.id) * kit.length)]);
    roof.copy(col).multiplyScalar(0.62);
    let cx = 0, cz = 0;
    for (const v of ring) { cx += v.x; cz -= v.y; }
    cx /= ring.length; cz /= ring.length;
    const key = chunkKey(cx, cz);
    let g = buckets.get(key);
    if (!g) buckets.set(key, (g = new GeoBuilder()));
    const inside: [number, number, number] = [cx, (top + bot) / 2, cz];
    // walls with window UVs: u = metres along perimeter / 4, v = metres up / 3.6
    const floorH = b.h > 13 ? 3.6 : 3.0;
    let perim = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], c = ring[(i + 1) % ring.length];
      const len = a.distanceTo(c);
      const u0 = perim / 4, u1 = (perim + len) / 4;
      perim += len;
      g.quadAuto([a.x, bot, -a.y], [c.x, bot, -c.y], [c.x, top, -c.y], [a.x, top, -a.y], col, inside,
        [[u0, 0], [u1, 0], [u1, (top - bot) / floorH], [u0, (top - bot) / floorH]]);
    }
    // flat roof
    const tris = THREE.ShapeUtils.triangulateShape(ring, []);
    const base = g.vertexCount;
    for (const v of ring) g.vert([v.x, top, -v.y], roof);
    for (const [i, j, k] of tris) {
      const A = ring[i], B = ring[j], C = ring[k];
      // in (x, z=-n) space the triangle faces up if cross_y > 0
      const crossY = (-(B.y - A.y)) * (C.x - A.x) - (B.x - A.x) * (-(C.y - A.y));
      if (crossY > 0) g.tri(base + i, base + j, base + k); else g.tri(base + i, base + k, base + j);
    }
  }
  const group = new THREE.Group();
  group.name = 'buildings';
  for (const [, g] of buckets) {
    const mesh = new THREE.Mesh(g.geometry(), mat);
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    const t = g.trimesh();
    const c = world.createCollider(R.ColliderDesc.trimesh(t.vertices, t.indices).setFriction(0.4));
    registry?.set(c.handle, 'building');
  }
  return group;
}
