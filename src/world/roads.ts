import * as THREE from 'three';
import type RAPIER_T from '@dimforge/rapier3d-compat';
import { GeoBuilder, chunkKey } from './builder';

export interface Road {
  id: number; n: string; c: string; o: number; l: number; w: number;
  br: number; tu: number; ly: number; bn: string; a: number; b: number; p: number[];
}

const RANK: Record<string, number> = {
  motorway: 9, trunk: 8, primary: 7, motorway_link: 7, secondary: 6, trunk_link: 6, primary_link: 5,
  tertiary: 5, secondary_link: 4, unclassified: 3, residential: 3, tertiary_link: 3, living_street: 2, service: 1,
};
const ASPHALT = new THREE.Color('#3a3b3e'), ASPHALT_OLD = new THREE.Color('#47474a');
const CONCRETE = new THREE.Color('#9a968c'), YELLOW = new THREE.Color('#e0b51c'), WHITE = new THREE.Color('#e8e8e2');
const TUNNEL_WALL = new THREE.Color('#8f887a'), CURB = new THREE.Color('#77746c');
// Bridge paint by name (data-driven list moves to data/overrides in v1). [VERIFY colours against photos]
const BRIDGE_PAINT: [RegExp, string][] = [
  [/clemente|warhol|carson|sixth street|seventh street|ninth street/i, '#d4a017'], // "Aztec Gold" Three Sisters
  [/fort pitt/i, '#c9ccd0'],
  [/smithfield/i, '#5f86a8'],
  [/liberty/i, '#8a8f96'],
  [/west end/i, '#c8a440'],
  [/hot metal/i, '#4a4f55'],
];
const DEFAULT_STEEL = '#8d969e';

/** Polyline in world coords (x, y, z = -n) plus cumulative distance. */
function worldPts(r: Road) {
  const P: THREE.Vector3[] = [];
  for (let k = 0; k < r.p.length; k += 3) P.push(new THREE.Vector3(r.p[k], r.p[k + 2], -r.p[k + 1]));
  return P;
}

/** Unit right-vectors at each vertex (xz-plane), mitred and clamped. */
function rights(P: THREE.Vector3[]): { rx: number; rz: number; s: number }[] {
  const out = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[Math.max(i - 1, 0)], b = P[Math.min(i + 1, P.length - 1)];
    let dx = b.x - a.x, dz = b.z - a.z;
    const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    let s = 1;
    if (i > 0 && i < P.length - 1) {
      const ax = P[i].x - P[i - 1].x, az = P[i].z - P[i - 1].z, la = Math.hypot(ax, az) || 1;
      const cos = (ax / la) * dx + (az / la) * dz;
      s = Math.min(1.8, 1 / Math.max(0.55, cos));
    }
    out.push({ rx: -dz, rz: dx, s });
  }
  return out;
}

interface Bucket { vis: GeoBuilder; mark: GeoBuilder; phys: GeoBuilder; glow: GeoBuilder; tun: GeoBuilder; rail: GeoBuilder; tphys: GeoBuilder }

export class Roads {
  roads: Road[];
  private grid = new Map<string, number[]>(); // 32 m cells -> [roadIdx, segIdx, ...]
  private CELL = 32;

  constructor(roads: Road[]) {
    this.roads = roads;
    roads.forEach((r, ri) => {
      for (let k = 0; k + 5 < r.p.length; k += 3) {
        const x0 = r.p[k], n0 = r.p[k + 1], x1 = r.p[k + 3], n1 = r.p[k + 4];
        const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, n1 - n0) / (this.CELL / 2)));
        const seen = new Set<string>();
        for (let s = 0; s <= steps; s++) {
          const x = x0 + ((x1 - x0) * s) / steps, n = n0 + ((n1 - n0) * s) / steps;
          const key = `${Math.floor(x / this.CELL)},${Math.floor(n / this.CELL)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          let arr = this.grid.get(key);
          if (!arr) this.grid.set(key, (arr = []));
          arr.push(ri, k / 3);
        }
      }
    });
  }

  /** Nearest road segment to game (x, n) within maxD metres. preferH chooses the deck nearest that height. */
  nearest(x: number, n: number, maxD = 30, preferH?: number) {
    let best: { road: Road; seg: number; t: number; d: number; x: number; n: number; h: number; dirX: number; dirN: number } | null = null;
    let bestScore = Infinity;
    const r = Math.ceil(maxD / this.CELL), ci = Math.floor(x / this.CELL), cj = Math.floor(n / this.CELL);
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      const arr = this.grid.get(`${ci + di},${cj + dj}`);
      if (!arr) continue;
      for (let q = 0; q < arr.length; q += 2) {
        const road = this.roads[arr[q]], k = arr[q + 1] * 3, p = road.p;
        const ax = p[k], an = p[k + 1], bx = p[k + 3], bn = p[k + 4];
        const vx = bx - ax, vn = bn - an, L2 = vx * vx + vn * vn || 1;
        const t = Math.min(1, Math.max(0, ((x - ax) * vx + (n - an) * vn) / L2));
        const px = ax + vx * t, pn = an + vn * t, d = Math.hypot(x - px, n - pn);
        if (d > maxD) continue;
        const h = p[k + 2] + (p[k + 5] - p[k + 2]) * t;
        const score = d + (preferH !== undefined ? Math.abs(h - preferH) * 3 : 0);
        if (score < bestScore) {
          bestScore = score;
          const L = Math.sqrt(L2);
          best = { road, seg: k / 3, t, d, x: px, n: pn, h, dirX: vx / L, dirN: vn / L };
        }
      }
    }
    return best;
  }

  /** Builds merged meshes per 512 m chunk and fixed trimesh colliders. */
  build(R: typeof RAPIER_T, world: RAPIER_T.World, mats: { road: THREE.Material; mark: THREE.Material; glow: THREE.Material; tunnel: THREE.Material }, registry?: Map<number, string>,
    ground?: { heightAt(x: number, n: number): number; isWater(x: number, n: number): boolean }) {
    const group = new THREE.Group();
    group.name = 'roads';
    const buckets = new Map<string, Bucket>();
    const bucket = (p: THREE.Vector3) => {
      const key = chunkKey(p.x, p.z);
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = { vis: new GeoBuilder(), mark: new GeoBuilder(), phys: new GeoBuilder(), glow: new GeoBuilder(), tun: new GeoBuilder(), rail: new GeoBuilder(), tphys: new GeoBuilder() }));
      return b;
    };
    // tunnel portals = tunnel way endpoints not shared with another tunnel way
    const tEnds = new Map<number, number>();
    for (const r of this.roads) if (r.tu) { tEnds.set(r.a, (tEnds.get(r.a) || 0) + 1); tEnds.set(r.b, (tEnds.get(r.b) || 0) + 1); }

    for (const r of this.roads) {
      const P = worldPts(r);
      if (P.length < 2) continue;
      const mid = P[Math.floor(P.length / 2)];
      const b = bucket(mid);
      const half = r.w / 2;
      const rank = RANK[r.c] ?? 1;
      const taper = this.branchTaper(r, P);
      const lift = r.br || r.tu ? 0.02 : 0.05 + rank * 0.015;
      const Rv = rights(P);
      const L = P.map((p, i) => new THREE.Vector3(p.x - Rv[i].rx * half * taper[i] * Rv[i].s, p.y + lift, p.z - Rv[i].rz * half * taper[i] * Rv[i].s));
      const Rr = P.map((p, i) => new THREE.Vector3(p.x + Rv[i].rx * half * taper[i] * Rv[i].s, p.y + lift, p.z + Rv[i].rz * half * taper[i] * Rv[i].s));
      const surf = r.c === 'service' || r.c === 'living_street' ? ASPHALT_OLD : ASPHALT;
      // deck / road surface (shared verts along the ribbon)
      ribbon(b.vis, L, Rr, surf);
      if (r.br || r.tu) ribbon(b.phys, L, Rr, surf); // ground roads drive on the carved terrain (no ledges between overlapping ribbons)
      if (!r.br && !r.tu) {
        // curbs/skirts hide gaps where the 4 m terrain grid differs from the road
        const dropL = L.map((p) => new THREE.Vector3(p.x, p.y - 1.6, p.z));
        const dropR = Rr.map((p) => new THREE.Vector3(p.x, p.y - 1.6, p.z));
        ribbon(b.vis, dropL, L, CURB);
        ribbon(b.vis, Rr, dropR, CURB);
      }
      if (r.br) this.bridge(r, P, L, Rr, b, ground, taper);
      if (r.tu) this.tunnel(r, P, L, Rr, b, tEnds, ground);
      this.markings(r, P, Rv, lift, b.mark);
    }
    for (const [, b] of buckets) {
      if (b.vis.vertexCount) group.add(fixedMesh(b.vis.geometry(), mats.road));
      if (b.mark.vertexCount) group.add(fixedMesh(b.mark.geometry(), mats.mark));
      if (b.glow.vertexCount) group.add(fixedMesh(b.glow.geometry(), mats.glow));
      if (b.tun.vertexCount) group.add(fixedMesh(b.tun.geometry(), mats.tunnel));
      for (const [g, kind] of [[b.phys, 'deck'], [b.rail, 'railing'], [b.tphys, 'tunnel']] as [GeoBuilder, string][]) {
        if (!g.vertexCount) continue;
        const t = g.trimesh();
        const c = world.createCollider(R.ColliderDesc.trimesh(t.vertices, t.indices).setFriction(kind === 'deck' ? 1.0 : 0.3));
        registry?.set(c.handle, kind);
      }
    }
    return group;
  }

  /** Width factor per vertex: a branch (ramp) narrows toward the point where it splits from / merges into a
   *  wider or higher-class road, like a real gore, so the two surfaces don't overlap at different heights. */
  private branchTaper(r: Road, P: THREE.Vector3[]): number[] {
    const f = P.map(() => 1);
    const ends: [number, number][] = [[0, 1], [P.length - 1, -1]];
    for (const [i0, dir] of ends) {
      const e = P[i0];
      let branch = false;
      const ci = Math.floor(e.x / this.CELL), cj = Math.floor(-e.z / this.CELL);
      for (let dj = -1; dj <= 1 && !branch; dj++) for (let di = -1; di <= 1 && !branch; di++) {
        const arr = this.grid.get(`${ci + di},${cj + dj}`);
        if (!arr) continue;
        for (let q = 0; q < arr.length; q += 2) {
          const o = this.roads[arr[q]];
          if (o === r || o.tu) continue;
          // the other road passes THROUGH this end (not just starting/ending here as a continuation)
          const k = arr[q + 1] * 3, p = o.p;
          if (k === 0 || k + 6 > p.length) continue; // first/last segment of the other road: treat as continuation
          const ax = p[k], an = p[k + 1], vx = p[k + 3] - ax, vn = p[k + 4] - an, L2 = vx * vx + vn * vn || 1;
          const t = Math.min(1, Math.max(0, ((e.x - ax) * vx + (-e.z - an) * vn) / L2));
          const d = Math.hypot(e.x - ax - vx * t, -e.z - an - vn * t);
          const oh = p[k + 2] + (p[k + 5] - p[k + 2]) * t;
          if (d < o.w / 2 + 0.5 && Math.abs(oh - e.y) < 1.5 && (o.w >= r.w * 0.9 || (RANK[o.c] ?? 1) > (RANK[r.c] ?? 1))) branch = true;
        }
      }
      if (!branch) continue;
      let s = 0;
      for (let i = i0; i >= 0 && i < P.length; i += dir) {
        if (i !== i0) s += P[i].distanceTo(P[i - dir]);
        if (s > 40) break;
        f[i] = Math.min(f[i], 0.3 + 0.7 * (s / 40));
      }
    }
    return f;
  }

  /** True if another road's surface lies just outside this edge point at a similar height. */
  private coveredByOther(r: Road, x: number, n: number, h: number, _side: number, _P: THREE.Vector3[]): boolean {
    const ci = Math.floor(x / this.CELL), cj = Math.floor(n / this.CELL);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const arr = this.grid.get(`${ci + di},${cj + dj}`);
      if (!arr) continue;
      for (let q = 0; q < arr.length; q += 2) {
        const o = this.roads[arr[q]];
        if (o === r || o.tu) continue;
        const k = arr[q + 1] * 3, p = o.p;
        const ax = p[k], an = p[k + 1], vx = p[k + 3] - ax, vn = p[k + 4] - an, L2 = vx * vx + vn * vn || 1;
        const t = Math.min(1, Math.max(0, ((x - ax) * vx + (n - an) * vn) / L2));
        const d = Math.hypot(x - ax - vx * t, n - an - vn * t);
        const oh = p[k + 2] + (p[k + 5] - p[k + 2]) * t;
        if (d < o.w / 2 + 1.0 && Math.abs(oh - h) < 2.0) return true;
      }
    }
    return false;
  }

  private paint(r: Road) {
    const label = `${r.bn} ${r.n}`;
    for (const [re, c] of BRIDGE_PAINT) if (re.test(label)) return new THREE.Color(c);
    return new THREE.Color(DEFAULT_STEEL);
  }

  private bridge(r: Road, P: THREE.Vector3[], L: THREE.Vector3[], Rr: THREE.Vector3[], b: Bucket,
    ground?: { heightAt(x: number, n: number): number; isWater(x: number, n: number): boolean }, taper?: number[]) {
    const paint = this.paint(r);
    const up = (arr: THREE.Vector3[], dy: number) => arr.map((p) => new THREE.Vector3(p.x, p.y + dy, p.z));
    // barriers (1.1 m) on both edges, solid in physics, except where another road surface continues
    // beside the edge at a similar height (ramp splits/merges, side-by-side carriageways).
    for (const [edge, sign] of [[L, -1], [Rr, 1]] as [THREE.Vector3[], number][]) {
      const open = edge.map((p) => this.coveredByOther(r, p.x, -p.z, p.y, sign, P));
      for (let i = 0; i < edge.length - 1; i++) {
        if (open[i] || open[i + 1]) continue;
        if (taper && (taper[i] < 0.999 || taper[i + 1] < 0.999)) continue; // gore: no railing across the split
        const a = edge[i], c = edge[i + 1];
        const at: [number, number, number] = [a.x, a.y + 1.1, a.z], ct: [number, number, number] = [c.x, c.y + 1.1, c.z];
        for (const g of [b.vis, b.rail]) {
          g.quad([a.x, a.y, a.z], [c.x, c.y, c.z], ct, at, paint);
          g.quad([a.x, a.y, a.z], at, ct, [c.x, c.y, c.z], paint);
        }
      }
    }
    // deck underside + fascia (1.6 m deep)
    const dl = up(L, -1.6), dr = up(Rr, -1.6);
    ribbon(b.vis, dr, dl, CONCRETE);
    ribbon(b.vis, dl, L, CONCRETE);
    ribbon(b.vis, Rr, dr, CONCRETE);
    // generic arch superstructure for long spans [Tier 3 template; landmark bridges replaced later]
    const len = P.reduce((s, p, i) => (i ? s + p.distanceTo(P[i - 1]) : 0), 0);
    if (len < 150 || len > 700) return;
    // only long, mostly-over-water spans get the arch (never over streets)
    const wet = ground ? P.filter((p) => ground.isWater(p.x, -p.z)).length / P.length : 0;
    if (wet < 0.5) return;
    const rise = Math.min(45, len * 0.14);
    const n = Math.max(12, Math.round(len / 8));
    const at = (arr: THREE.Vector3[], f: number) => {
      const t = f * (arr.length - 1), i = Math.min(Math.floor(t), arr.length - 2);
      return arr[i].clone().lerp(arr[i + 1], t - i);
    };
    for (const edge of [L, Rr]) {
      let prev: THREE.Vector3 | null = null;
      for (let s = 0; s <= n; s++) {
        const f = s / n, base = at(edge, f);
        const top = base.clone(); top.y += 1.1 + rise * 4 * f * (1 - f);
        if (prev) {
          const d = new THREE.Vector3().subVectors(top, prev), c = prev.clone().add(top).multiplyScalar(0.5);
          const hl = Math.hypot(d.x, d.z) / 2;
          const fl = Math.hypot(d.x, d.z) || 1;
          b.vis.box([c.x, c.y, c.z], [d.x / fl, d.z / fl], hl + 0.3, 0.7 + Math.abs(d.y) / 2, 0.45, paint);
        }
        if (s > 0 && s < n && s % 2 === 0 && top.y - base.y > 2.5) {
          const fwd = at(edge, Math.min(1, f + 0.01)).sub(base);
          const fl = Math.hypot(fwd.x, fwd.z) || 1;
          b.vis.box([base.x, (base.y + top.y) / 2 + 0.5, base.z], [fwd.x / fl, fwd.z / fl], 0.12, (top.y - base.y) / 2, 0.12, paint);
        }
        prev = top;
      }
    }
  }

  private tunnel(r: Road, P: THREE.Vector3[], L: THREE.Vector3[], Rr: THREE.Vector3[], b: Bucket, ends: Map<number, number>,
    ground?: { heightAt(x: number, n: number): number; isWater(x: number, n: number): boolean }) {
    const H = 6.2;
    // walls and ceiling only where the tunnel is really underground (not underpasses beneath decks or plazas)
    const under = P.map((p) => !ground || ground.heightAt(p.x, -p.z) > p.y + H + 1.5);
    if (!under.some(Boolean)) return;
    const runs: [number, number][] = [];
    for (let i = 0; i < P.length; i++) {
      if (!under[i]) continue;
      let j = i; while (j + 1 < P.length && under[j + 1]) j++;
      runs.push([Math.max(0, i - 1), Math.min(P.length - 1, j + 1)]); i = j;
    }
    const up = (arr: THREE.Vector3[], dy: number) => arr.map((p) => new THREE.Vector3(p.x, p.y + dy, p.z));
    for (const [i0, i1] of runs) {
      if (i1 <= i0) continue;
      const Ls = L.slice(i0, i1 + 1), Rs = Rr.slice(i0, i1 + 1), lt = up(Ls, H), rt = up(Rs, H);
      for (const g of [b.tun, b.tphys]) {
        ribbon(g, lt, Ls, TUNNEL_WALL); // left wall, facing inward
        ribbon(g, Rs, rt, TUNNEL_WALL); // right wall
        ribbon(g, rt, lt, CONCRETE); // ceiling, facing down
      }
    }
    // light strip along the ceiling
    const cl = P.map((p) => new THREE.Vector3(p.x, p.y + H - 0.05, p.z));
    const Rv = rights(P);
    const sl = cl.map((p, i) => new THREE.Vector3(p.x - Rv[i].rx * 0.25, p.y, p.z - Rv[i].rz * 0.25));
    const sr = cl.map((p, i) => new THREE.Vector3(p.x + Rv[i].rx * 0.25, p.y, p.z + Rv[i].rz * 0.25));
    for (const [i0, i1] of runs) if (i1 > i0) ribbon(b.glow, sr.slice(i0, i1 + 1), sl.slice(i0, i1 + 1), WHITE);
    // portal headwalls at open ends
    for (const [nid, i, sign] of [[r.a, 0, -1], [r.b, P.length - 1, 1]] as [number, number, number][]) {
      if ((ends.get(nid) || 0) !== 1) continue;
      const inner = sign < 0 ? Math.min(3, P.length - 1) : Math.max(0, P.length - 4);
      if (!under[inner]) continue; // no headwall where the 'tunnel' is open to the sky
      const j = sign < 0 ? 1 : P.length - 2;
      const fx = (P[i].x - P[j].x), fz = (P[i].z - P[j].z), fl = Math.hypot(fx, fz) || 1;
      const f: [number, number] = [fx / fl, fz / fl];
      const c = P[i], half = r.w / 2, wing = 9, wallH = 16;
      const side = (s: number): [number, number, number] => [c.x - f[1] * s, c.y, c.z + f[0] * s];
      for (const g of [b.vis, b.tphys]) {
        const pl = side(-(half + wing / 2)), pr = side(half + wing / 2);
        g.box([pl[0], c.y + wallH / 2 - 2, pl[2]], f, 1.2, wallH / 2, wing / 2, CONCRETE);
        g.box([pr[0], c.y + wallH / 2 - 2, pr[2]], f, 1.2, wallH / 2, wing / 2, CONCRETE);
        g.box([c.x, c.y + H + (wallH - H) / 2 - 1, c.z], f, 1.2, (wallH - H) / 2 + 1, half + 0.2, CONCRETE);
      }
    }
  }

  private markings(r: Road, P: THREE.Vector3[], Rv: { rx: number; rz: number; s: number }[], lift: number, g: GeoBuilder) {
    if (r.w < 5.5 || r.c === 'service') return;
    const y = lift + 0.025;
    const line = (offset: number, w: number, color: THREE.Color, dash: number, gap: number) => {
      // walk along the polyline emitting dashes of length `dash` every dash+gap metres (gap 0 = solid)
      let acc = 0;
      for (let i = 0; i < P.length - 1; i++) {
        const a = P[i], bb = P[i + 1], seg = a.distanceTo(bb);
        if (seg < 0.01) continue;
        let s = 0;
        while (s < seg) {
          const period = dash + gap, phase = (acc + s) % period;
          const on = gap === 0 || phase < dash;
          const step = gap === 0 ? seg - s : on ? Math.min(dash - phase, seg - s) : Math.min(period - phase, seg - s);
          if (on && step > 0.05) {
            const t0 = s / seg, t1 = (s + step) / seg;
            const p0 = a.clone().lerp(bb, t0), p1 = a.clone().lerp(bb, t1);
            const ra = Rv[i], rb = Rv[i + 1];
            const o0 = offset, hw = w / 2;
            const q = (p: THREE.Vector3, rv: { rx: number; rz: number }, o: number): [number, number, number] => [p.x + rv.rx * o, p.y + y, p.z + rv.rz * o];
            g.quad(q(p0, ra, o0 - hw), q(p0, ra, o0 + hw), q(p1, rb, o0 + hw), q(p1, rb, o0 - hw), color);
          }
          s += Math.max(step, 0.05);
        }
        acc += seg;
      }
    };
    const half = r.w / 2;
    if (!r.o) {
      line(-0.12, 0.12, YELLOW, 1, 0); line(0.12, 0.12, YELLOW, 1, 0); // double yellow centre line
      const perDir = Math.max(1, Math.floor(r.l / 2));
      for (let k = 1; k < perDir; k++) { const off = (half / perDir) * k; line(off, 0.12, WHITE, 3, 9); line(-off, 0.12, WHITE, 3, 9); }
    } else {
      const lw = r.w / Math.max(1, r.l);
      for (let k = 1; k < r.l; k++) line(-half + lw * k, 0.12, WHITE, 3, 9); // US 10 ft dash / 30 ft gap
      if (RANK[r.c] >= 7) { line(-half + 0.4, 0.15, YELLOW, 1, 0); line(half - 0.4, 0.15, WHITE, 1, 0); }
    }
  }
}

/** Ribbon between two polylines; triangles face up when `a` is the left edge (seen along travel). */
function ribbon(g: GeoBuilder, a: THREE.Vector3[], b: THREE.Vector3[], color: THREE.Color) {
  const base = g.vertexCount;
  for (let i = 0; i < a.length; i++) { g.vert([a[i].x, a[i].y, a[i].z], color); g.vert([b[i].x, b[i].y, b[i].z], color); }
  for (let i = 0; i < a.length - 1; i++) {
    const a0 = base + i * 2, b0 = a0 + 1, a1 = a0 + 2, b1 = a0 + 3;
    g.tri(a0, b0, a1); g.tri(b0, b1, a1);
  }
}

function fixedMesh(g: THREE.BufferGeometry, m: THREE.Material) {
  const mesh = new THREE.Mesh(g, m);
  mesh.matrixAutoUpdate = false;
  return mesh;
}
