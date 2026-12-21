import * as THREE from 'three';
import type RAPIER_T from '@dimforge/rapier3d-compat';
import { hash01 } from './builder';

export interface GridMeta { x0: number; n0: number; nx: number; ny: number; cell: number; hmin: number; q: number }

/** Terrain heightmap. Grid index = j * nx + i, i east, j north. World = (x, h, -n). */
export class Terrain {
  g: GridMeta;
  h: Float32Array;
  flags: Uint8Array;
  waterLevel: number;
  readonly xMax: number;
  readonly nMax: number;

  /** Physics-only overrides: tunnel trenches under hillsides (index -> height). */
  private physOverride = new Map<number, number>();

  constructor(g: GridMeta, raw: ArrayBuffer, flags: ArrayBuffer, waterLevel: number, tunnels?: ArrayBuffer) {
    this.g = g;
    const q = new Uint16Array(raw);
    this.h = new Float32Array(q.length);
    for (let k = 0; k < q.length; k++) this.h[k] = g.hmin + q[k] * g.q;
    this.flags = new Uint8Array(flags);
    this.waterLevel = waterLevel;
    this.xMax = g.x0 + (g.nx - 1) * g.cell;
    this.nMax = g.n0 + (g.ny - 1) * g.cell;
    if (tunnels && tunnels.byteLength >= 4) {
      const n = new Uint32Array(tunnels, 0, 1)[0];
      const idx = new Uint32Array(tunnels.slice(4, 4 + n * 4));
      const qq = new Uint16Array(tunnels.slice(4 + n * 4, 4 + n * 6));
      for (let k = 0; k < n; k++) this.physOverride.set(idx[k], g.hmin + qq[k] * g.q);
    }
  }

  /** Bilinear height at game (x, n). */
  heightAt(x: number, n: number): number {
    const { x0, n0, cell, nx, ny } = this.g;
    const fi = Math.min(Math.max((x - x0) / cell, 0), nx - 1.001);
    const fj = Math.min(Math.max((n - n0) / cell, 0), ny - 1.001);
    const i = Math.floor(fi), j = Math.floor(fj), u = fi - i, v = fj - j;
    const k = j * nx + i, h = this.h;
    return (h[k] * (1 - u) + h[k + 1] * u) * (1 - v) + (h[k + nx] * (1 - u) + h[k + nx + 1] * u) * v;
  }

  isWater(x: number, n: number): boolean {
    const { x0, n0, cell, nx, ny } = this.g;
    const i = Math.round((x - x0) / cell), j = Math.round((n - n0) / cell);
    if (i < 0 || j < 0 || i >= nx || j >= ny) return false;
    return (this.flags[j * nx + i] & 1) === 1;
  }

  inside(x: number, n: number, inset = 0): boolean {
    return x > this.g.x0 + inset && x < this.xMax - inset && n > this.g.n0 + inset && n < this.nMax - inset;
  }

  /** Chunked render meshes (128 x 128 cells = 512 m at 4 m), vertex-coloured, with tunnel holes and edge skirts. */
  buildMeshes(material: THREE.Material, chunkCells = 128): THREE.Group {
    const group = new THREE.Group();
    group.name = 'terrain';
    const { nx, ny, cell, x0, n0 } = this.g;
    const wl = this.waterLevel;
    const grass = new THREE.Color('#5f7d3e'), grass2 = new THREE.Color('#6f8a45'), rock = new THREE.Color('#7a6a58');
    const mud = new THREE.Color('#6b6552'), tmp = new THREE.Color();
    const paved = new THREE.Color('#77746e'), paved2 = new THREE.Color('#86827a'), park = new THREE.Color('#4f7a34'), scrub = new THREE.Color('#6d7444');
    for (let cj = 0; cj < ny - 1; cj += chunkCells) {
      for (let ci = 0; ci < nx - 1; ci += chunkCells) {
        const i1 = Math.min(ci + chunkCells, nx - 1), j1 = Math.min(cj + chunkCells, ny - 1);
        const w = i1 - ci + 1, hgt = j1 - cj + 1;
        const pos = new Float32Array(w * hgt * 3), nor = new Float32Array(w * hgt * 3), col = new Float32Array(w * hgt * 3);
        for (let j = cj; j <= j1; j++) {
          for (let i = ci; i <= i1; i++) {
            const k = j * nx + i, o = ((j - cj) * w + (i - ci)) * 3;
            const hh = this.h[k];
            pos[o] = x0 + i * cell; pos[o + 1] = hh; pos[o + 2] = -(n0 + j * cell);
            const hl = this.h[j * nx + Math.max(i - 1, 0)], hr = this.h[j * nx + Math.min(i + 1, nx - 1)];
            const hd = this.h[Math.max(j - 1, 0) * nx + i], hu = this.h[Math.min(j + 1, ny - 1) * nx + i];
            const dx = (hr - hl) / (2 * cell), dn = (hu - hd) / (2 * cell);
            // normal of h(x, n) in world (x, y, z=-n): (-dx, 1, dn)
            const len = Math.hypot(dx, 1, dn);
            nor[o] = -dx / len; nor[o + 1] = 1 / len; nor[o + 2] = dn / len;
            const slope = Math.hypot(dx, dn);
            const f = this.flags[k];
            if (f & 8) tmp.copy(park).lerp(grass2, hash01(k) * 0.6);
            else if (f & 4) tmp.copy(paved).lerp(paved2, hash01(k));
            else tmp.copy(scrub).lerp(grass, hash01(k));
            if (slope > 0.6) tmp.lerp(rock, Math.min(1, (slope - 0.6) * 1.5));
            if (hh < wl + 2.5) tmp.lerp(mud, 0.7);
            col[o] = tmp.r; col[o + 1] = tmp.g; col[o + 2] = tmp.b;
          }
        }
        const idx: number[] = [];
        for (let j = cj; j < j1; j++) {
          for (let i = ci; i < i1; i++) {
            const k = j * nx + i;
            if ((this.flags[k] | this.flags[k + 1] | this.flags[k + nx] | this.flags[k + nx + 1]) & 2) continue; // tunnel hole
            const a = (j - cj) * w + (i - ci), b = a + 1, c = a + w, d = c + 1;
            // (x east, z = -north): counter-clockwise from above
            idx.push(a, b, c, b, d, c);
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        g.setIndex(idx);
        g.computeBoundingSphere();
        const m = new THREE.Mesh(g, material);
        m.matrixAutoUpdate = false;
        group.add(m);
      }
    }
    group.add(this.buildSkirt(material));
    return group;
  }

  /** Vertical walls around the map edge down below the river so the world does not float. */
  private buildSkirt(material: THREE.Material): THREE.Mesh {
    const { nx, ny, cell, x0, n0 } = this.g;
    const bottom = this.waterLevel - 8;
    const pos: number[] = [], col: number[] = [], nor: number[] = [];
    const c = new THREE.Color('#4d5a3a');
    const edge = (pts: [number, number][], outward: [number, number]) => {
      for (let k = 0; k < pts.length - 1; k++) {
        const [i0, j0] = pts[k], [i1, j1] = pts[k + 1];
        const ax = x0 + i0 * cell, az = -(n0 + j0 * cell), bx = x0 + i1 * cell, bz = -(n0 + j1 * cell);
        const ha = this.h[j0 * nx + i0], hb = this.h[j1 * nx + i1];
        const quad = [ax, ha, az, bx, hb, bz, bx, bottom, bz, ax, ha, az, bx, bottom, bz, ax, bottom, az];
        pos.push(...quad);
        for (let v = 0; v < 6; v++) { col.push(c.r, c.g, c.b); nor.push(outward[0], 0, outward[1]); }
      }
    };
    const south: [number, number][] = [], north: [number, number][] = [], west: [number, number][] = [], east: [number, number][] = [];
    for (let i = 0; i < nx; i += 2) { south.push([i, 0]); north.push([i, ny - 1]); }
    for (let j = 0; j < ny; j += 2) { west.push([0, j]); east.push([nx - 1, j]); }
    edge(south, [0, 1]); edge(north, [0, -1]); edge(west, [-1, 0]); edge(east, [1, 0]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const mat = (material as THREE.MeshLambertMaterial).clone();
    mat.side = THREE.DoubleSide;
    return new THREE.Mesh(g, mat);
  }

  /** One Rapier heightfield over the whole grid (column-major, rows along +z = south). */
  buildCollider(R: typeof RAPIER_T, world: RAPIER_T.World) {
    const { nx, ny, cell, x0, n0 } = this.g;
    const nrows = ny - 1, ncols = nx - 1;
    const heights = new Float32Array((nrows + 1) * (ncols + 1));
    for (let c = 0; c <= ncols; c++) {
      for (let r = 0; r <= nrows; r++) {
        const j = ny - 1 - r; // row 0 = most negative z = northern edge
        const k = j * nx + c;
        // inside ground roads the physics surface sits at the road surface (render terrain is 0.25 m below it)
        heights[r + c * (nrows + 1)] = this.physOverride.get(k) ?? (this.flags[k] & 16 ? this.h[k] + 0.33 : this.h[k]);
      }
    }
    const sx = ncols * cell, sz = nrows * cell;
    const desc = R.ColliderDesc.heightfield(nrows, ncols, heights, { x: sx, y: 1, z: sz })
      .setTranslation(x0 + sx / 2, 0, -(n0 + sz / 2))
      .setFriction(0.9);
    return world.createCollider(desc);
  }
}
