import type { Road } from '../world/roads';
import type { Terrain } from '../world/terrain';
import type { Building } from '../world/buildings';

const PX_PER_M = 0.5; // base map resolution

/** Heading-up circular minimap drawn from a pre-rendered road/water/building canvas. */
export class Minimap {
  private base: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private canvas: HTMLCanvasElement;
  private x0: number; private n1: number;
  zoom = 1;

  constructor(canvas: HTMLCanvasElement, roads: Road[], terrain: Terrain, buildings: Building[]) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    const g = terrain.g;
    this.x0 = g.x0; this.n1 = terrain.nMax;
    const W = Math.ceil((terrain.xMax - g.x0) * PX_PER_M), H = Math.ceil((terrain.nMax - g.n0) * PX_PER_M);
    this.base = document.createElement('canvas');
    this.base.width = W; this.base.height = H;
    const c = this.base.getContext('2d')!;
    c.fillStyle = '#2c3a2a'; c.fillRect(0, 0, W, H);
    // water from terrain flags
    const img = c.getImageData(0, 0, W, H);
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
      const x = g.x0 + px / PX_PER_M, n = terrain.nMax - py / PX_PER_M;
      if (terrain.isWater(x, n)) { const o = (py * W + px) * 4; img.data[o] = 40; img.data[o + 1] = 82; img.data[o + 2] = 112; }
    }
    c.putImageData(img, 0, 0);
    c.fillStyle = '#4a4a48';
    for (const b of buildings) {
      c.beginPath();
      for (let k = 0; k < b.p.length; k += 2) { const [px, py] = this.toPx(b.p[k], b.p[k + 1]); k ? c.lineTo(px, py) : c.moveTo(px, py); }
      c.fill();
    }
    c.lineCap = 'round'; c.lineJoin = 'round';
    const draw = (filter: (r: Road) => boolean, color: string, extra: number) => {
      c.strokeStyle = color;
      for (const r of roads) {
        if (!filter(r)) continue;
        c.lineWidth = Math.max(1.4, r.w * PX_PER_M + extra);
        c.beginPath();
        for (let k = 0; k < r.p.length; k += 3) { const [px, py] = this.toPx(r.p[k], r.p[k + 1]); k ? c.lineTo(px, py) : c.moveTo(px, py); }
        c.stroke();
      }
    };
    draw((r) => !r.tu, '#1b1b1b', 2);
    draw((r) => !r.tu && !r.br && !['motorway', 'trunk', 'motorway_link'].includes(r.c), '#d9d6cc', 0);
    draw((r) => r.br === 1, '#f0c040', 0);
    draw((r) => ['motorway', 'trunk', 'motorway_link'].includes(r.c) && !r.br && !r.tu, '#f29a3a', 0);
    c.setLineDash([3, 3]);
    draw((r) => r.tu === 1, '#9a9a9a', -1);
    c.setLineDash([]);
  }

  private toPx(x: number, n: number): [number, number] { return [(x - this.x0) * PX_PER_M, (this.n1 - n) * PX_PER_M]; }

  draw(x: number, n: number, headingDeg: number) {
    const { ctx, canvas } = this;
    const W = canvas.width, H = canvas.height, s = this.zoom * (W / 220);
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    ctx.beginPath(); ctx.arc(W / 2, H / 2, W / 2 - 2, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = '#1e2a1e'; ctx.fillRect(0, 0, W, H);
    ctx.translate(W / 2, H * 0.62);
    ctx.rotate((-headingDeg * Math.PI) / 180);
    ctx.scale(s, s);
    const [px, py] = this.toPx(x, n);
    ctx.drawImage(this.base, -px, -py);
    ctx.restore();
    ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(W / 2, H * 0.62 - 9); ctx.lineTo(W / 2 + 6, H * 0.62 + 6); ctx.lineTo(W / 2, H * 0.62 + 2); ctx.lineTo(W / 2 - 6, H * 0.62 + 6); ctx.closePath();
    ctx.stroke(); ctx.fill();
    // north marker on the rim
    const a = (-headingDeg * Math.PI) / 180 - Math.PI / 2, r = W / 2 - 12;
    ctx.fillStyle = '#ffcc33'; ctx.font = 'bold 13px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('N', W / 2 + Math.cos(a) * r, H / 2 + Math.sin(a) * r);
  }
}
