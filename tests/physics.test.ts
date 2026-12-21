// Headless vehicle + heightfield checks. Run: npx tsx tests/physics.test.ts
import R from '@dimforge/rapier3d-compat';
import { Car, HATCHBACK } from '../src/vehicle/car';
await R.init();
const ok = (c: boolean, m: string) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

// 1. heightfield orientation: north-east corner high
{
  const world = new R.World({ x: 0, y: -9.81, z: 0 });
  const nx = 3, ny = 3, h = new Float32Array(9); h[2 * nx + 2] = 10; // j=2 (north), i=2 (east)
  const nrows = ny - 1, ncols = nx - 1, H = new Float32Array(9);
  for (let c = 0; c <= ncols; c++) for (let r = 0; r <= nrows; r++) H[r + c * (nrows + 1)] = h[(ny - 1 - r) * nx + c];
  world.createCollider(R.ColliderDesc.heightfield(nrows, ncols, H, { x: 20, y: 1, z: 20 }).setTranslation(10, 0, -10));
  world.step();
  const hit = (x: number, z: number) => { const r = world.castRay(new R.Ray({ x, y: 50, z }, { x: 0, y: -1, z: 0 }), 100, true); return r ? 50 - r.timeOfImpact : NaN; };
  ok(Math.abs(hit(20, -20) - 10) < 0.01 && Math.abs(hit(0, 0)) < 0.01, `heightfield NE corner high: NE=${hit(20, -20).toFixed(2)} SW=${hit(0, 0).toFixed(2)}`);
}

function sim(slope: number, ctrlFn: (t: number, car: Car) => any, seconds: number) {
  const world = new R.World({ x: 0, y: -9.81, z: 0 });
  // long ramp rising toward +X (east) with given grade
  const ang = Math.atan(slope);
  const g = R.ColliderDesc.cuboid(2000, 1, 50).setTranslation(0, -1, 0).setFriction(1);
  const q = { x: 0, y: 0, z: Math.sin(ang / 2), w: Math.cos(ang / 2) };
  world.createCollider(g.setRotation(q));
  const car = new Car(R, world, HATCHBACK);
  car.place(0, 1.2, 0, 90); // facing east (+X), uphill
  for (let i = 0; i < 60; i++) { car.update({ throttle: 0, brake: 0, steer: 0, handbrake: false }); world.step(); }
  const t0 = car.body.translation();
  const log: any = { x0: t0.x, z0: t0.z };
  for (let i = 0; i < seconds * 60; i++) {
    car.update(ctrlFn(i / 60, car)); world.step();
    log.trace = log.trace || []; if (i % 60 === 59) log.trace.push(+car.speed.toFixed(1));
  }
  const t = car.body.translation();
  return { car, dx: t.x - t0.x, dz: t.z - t0.z, speed: car.speed, log };
}

// 2. 0-60 mph on flat
{
  let t60 = -1;
  sim(0, (t, car) => { if (t60 < 0 && car.speed >= 26.8) t60 = t; return { throttle: 1, brake: 0, steer: 0, handbrake: false }; }, 15);
  ok(t60 > 6 && t60 < 11, `0-60 mph in ${t60.toFixed(1)} s (target 7-10 s for a hatchback)`);
}
// 3. braking 60-0
{
  let phase = 0, startX = 0, stopDist = -1;
  sim(0, (t, car) => {
    const x = car.body.translation().x;
    if (phase === 0 && car.speed >= 26.8) { phase = 1; startX = x; }
    if (phase === 1 && car.speed < 0.3) { phase = 2; stopDist = x - startX; }
    return { throttle: phase === 0 ? 1 : 0, brake: phase === 1 ? 1 : 0, steer: 0, handbrake: false };
  }, 25);
  ok(stopDist > 30 && stopDist < 50, `60-0 mph braking distance ${stopDist.toFixed(1)} m (target 35-45 m)`);
}
// 4. steering sign: steer +1 (right) while heading east must curve south (+Z)
{
  const r = sim(0, () => ({ throttle: 0.5, brake: 0, steer: -1, handbrake: false }), 4);
  ok(r.dz > 5, `steer=-1 turns right (dz=${r.dz.toFixed(1)}, expect +)`);
}
// 5. hills: 15% and 30% grades from a standstill
for (const g of [0.15, 0.3]) {
  const r = sim(g, () => ({ throttle: 1, brake: 0, steer: 0, handbrake: false }), 8);
  ok(r.dx > 20, `climbs ${g * 100}% grade: ${r.dx.toFixed(0)} m in 8 s, speed ${(r.speed * 2.237).toFixed(0)} mph`);
}
// 6. holds on 15% with brake, then reverse engages on flat
{
  const r = sim(0.15, () => ({ throttle: 0, brake: 1, steer: 0, handbrake: false }), 4);
  ok(Math.abs(r.dx) < 3 || r.speed < 0, `brake on 15%: moved ${r.dx.toFixed(2)} m (reverse may engage)`);
  const r2 = sim(0, () => ({ throttle: 0, brake: 1, steer: 0, handbrake: false }), 3);
  ok(r2.dx < -2, `reverse engages from standstill: ${r2.dx.toFixed(1)} m`);
}
// 7. hill-hold: no input on a 20% grade should not roll away
{
  const r = sim(0.2, () => ({ throttle: 0, brake: 0, steer: 0, handbrake: false }), 4);
  ok(Math.abs(r.dx) < 1.5, `hill-hold on 20% grade: drift ${r.dx.toFixed(2)} m`);
}
