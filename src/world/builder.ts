import * as THREE from 'three';

type V3 = [number, number, number];

/** Accumulates triangles into flat arrays, then emits a BufferGeometry and/or physics trimesh. */
export class GeoBuilder {
  pos: number[] = [];
  col: number[] = [];
  uv: number[] = [];
  idx: number[] = [];

  get vertexCount() { return this.pos.length / 3; }

  vert(p: V3, c: THREE.Color, u = 0.02, v = 0.02): number {
    this.pos.push(p[0], p[1], p[2]);
    this.col.push(c.r, c.g, c.b);
    this.uv.push(u, v);
    return this.vertexCount - 1;
  }

  tri(a: number, b: number, c: number) { this.idx.push(a, b, c); }

  /** Quad a-b-c-d (counter-clockwise seen from the front side), flat-shaded (own vertices). */
  quad(a: V3, b: V3, c: V3, d: V3, color: THREE.Color, uvs?: [number, number][]) {
    const i0 = this.vert(a, color, ...(uvs ? uvs[0] : [0.02, 0.02]) as [number, number]);
    const i1 = this.vert(b, color, ...(uvs ? uvs[1] : [0.02, 0.02]) as [number, number]);
    const i2 = this.vert(c, color, ...(uvs ? uvs[2] : [0.02, 0.02]) as [number, number]);
    const i3 = this.vert(d, color, ...(uvs ? uvs[3] : [0.02, 0.02]) as [number, number]);
    this.tri(i0, i1, i2);
    this.tri(i0, i2, i3);
  }

  /** Oriented box from a centre, forward dir (xz), half sizes along (forward, up, side). */
  box(c: V3, fwd: [number, number], hf: number, hu: number, hs: number, color: THREE.Color) {
    const [fx, fz] = fwd;
    const sx = -fz, sz = fx; // side (right)
    const P = (a: number, b: number, s: number): V3 => [c[0] + fx * a + sx * s, c[1] + b, c[2] + fz * a + sz * s];
    const p = [P(-hf, -hu, -hs), P(hf, -hu, -hs), P(hf, -hu, hs), P(-hf, -hu, hs),
      P(-hf, hu, -hs), P(hf, hu, -hs), P(hf, hu, hs), P(-hf, hu, hs)];
    const faces: [number, number, number, number][] = [
      [4, 7, 6, 5], [0, 1, 2, 3], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
    for (const f of faces) this.quadAuto(p[f[0]], p[f[1]], p[f[2]], p[f[3]], color, c);
  }

  /** Quad whose winding is chosen so it faces away from `inside`. */
  quadAuto(a: V3, b: V3, c: V3, d: V3, color: THREE.Color, inside: V3, uvs?: [number, number][]) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const mx = (a[0] + c[0]) / 2 - inside[0], my = (a[1] + c[1]) / 2 - inside[1], mz = (a[2] + c[2]) / 2 - inside[2];
    if (nx * mx + ny * my + nz * mz >= 0) this.quad(a, b, c, d, color, uvs);
    else this.quad(a, d, c, b, color, uvs ? [uvs[0], uvs[3], uvs[2], uvs[1]] : undefined);
  }

  append(o: GeoBuilder) {
    const off = this.vertexCount;
    this.pos.push(...o.pos); this.col.push(...o.col); this.uv.push(...o.uv);
    for (const i of o.idx) this.idx.push(i + off);
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }

  trimesh(): { vertices: Float32Array; indices: Uint32Array } {
    return { vertices: new Float32Array(this.pos), indices: new Uint32Array(this.idx) };
  }
}

/** Deterministic 0..1 hash for per-object colour variation. */
export function hash01(s: string | number): number {
  let h = 2166136261;
  const str = String(s);
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}

/** Spatial bucket key for 512 m chunks. */
export const CHUNK = 512;
export const chunkKey = (x: number, z: number) => `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;
