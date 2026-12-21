import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Sky } from 'three/addons/objects/Sky.js';
import { Terrain } from './world/terrain';
import { Roads, type Road } from './world/roads';
import { buildBuildings, type Building } from './world/buildings';
import { Car, HATCHBACK } from './vehicle/car';
import { ChaseCam } from './camera';
import { Input } from './input';
import { Minimap } from './ui/minimap';
import { localToLl, llToLocal, headingFromDir } from './geo';

const WORLD = new URLSearchParams(location.search).get('world') || 'demo';
const BASE = `${import.meta.env.BASE_URL}world/${WORLD}/`;
const $ = (id: string) => document.getElementById(id)!;
const STEP = 1 / 60;

async function fetchWithProgress(files: string[], onProgress: (f: number) => void) {
  let done = 0;
  return Promise.all(files.map(async (f) => {
    const r = await fetch(BASE + f);
    if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
    const out = f.endsWith('.json') ? await r.json() : await r.arrayBuffer();
    onProgress(++done / files.length);
    return out;
  }));
}

async function main() {
  const t0 = performance.now();
  const bar = $('bar') as HTMLDivElement;
  const status = $('status');
  status.textContent = 'Loading Pittsburgh…';
  const [, data] = await Promise.all([
    RAPIER.init(),
    fetchWithProgress(['meta.json', 'terrain.bin', 'terrain_flags.bin', 'roads.json', 'buildings.json', 'terrain_tunnels.bin'], (f) => (bar.style.width = `${Math.round(f * 85)}%`)),
  ]);
  const [meta, terrainBuf, flagBuf, roadList, buildingList, tunnelBuf] = data as [any, ArrayBuffer, ArrayBuffer, Road[], Building[], ArrayBuffer];
  status.textContent = 'Building the city…';
  await new Promise((r) => setTimeout(r, 0));

  // renderer + scene
  const renderer = new THREE.WebGLRenderer({ antialias: devicePixelRatio < 2, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.55;
  $('game').appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const chase = new ChaseCam(innerWidth / innerHeight);

  // golden-hour lighting (Grandview at sunset is the reference shot)
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 11), THREE.MathUtils.degToRad(250));
  const sky = new Sky();
  sky.scale.setScalar(20000);
  const u = sky.material.uniforms;
  u.turbidity.value = 6; u.rayleigh.value = 1.6; u.mieCoefficient.value = 0.006; u.mieDirectionalG.value = 0.85;
  u.sunPosition.value.copy(sunDir);
  scene.add(sky);
  scene.fog = new THREE.Fog('#c4b8a8', 900, 6500);
  scene.add(new THREE.HemisphereLight('#cfe0ff', '#5a4a3a', 1.3));
  const sun = new THREE.DirectionalLight('#ffd7a8', 2.6);
  sun.position.copy(sunDir).multiplyScalar(1000);
  scene.add(sun);

  // physics + world
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = STEP;
  const terrain = new Terrain(meta.grid, terrainBuf, flagBuf, meta.water_level, tunnelBuf);
  scene.add(terrain.buildMeshes(new THREE.MeshLambertMaterial({ vertexColors: true })));
  terrain.buildCollider(RAPIER, world);
  const roads = new Roads(roadList);
  scene.add(roads.build(RAPIER, world, {
    road: new THREE.MeshLambertMaterial({ vertexColors: true }),
    mark: new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    glow: new THREE.MeshBasicMaterial({ color: '#fff1c8' }),
    tunnel: new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }), // artificially lit: ignore the sun
  }, undefined, terrain));
  scene.add(buildBuildings(buildingList, RAPIER, world));
  const water = new THREE.Mesh(new THREE.PlaneGeometry(40000, 40000),
    new THREE.MeshStandardMaterial({ color: '#2d4f5e', roughness: 0.18, metalness: 0.35 }));
  water.rotation.x = -Math.PI / 2;
  water.position.y = meta.water_level;
  scene.add(water);
  bar.style.width = '100%';

  // car + spawn (shared link #@lat,lon,heading overrides the default spawn)
  const car = new Car(RAPIER, world, HATCHBACK);
  scene.add(car.mesh);
  const spawnAt = (x: number, n: number, heading: number, preferH?: number) => {
    const near = roads.nearest(x, n, 60, preferH);
    const h = near ? near.h : terrain.heightAt(x, n);
    const hd = near ? snapHeading(heading, headingFromDir(near.dirX, -near.dirN)) : heading;
    car.place(near ? near.x : x, h + 1.0, -(near ? near.n : n), hd);
    chase.reset();
  };
  const fromLink = parseLink();
  const start = fromLink ?? { x: meta.spawn.x, n: meta.spawn.n, heading: meta.spawn.heading, h: undefined as number | undefined };
  spawnAt(start.x, start.n, start.heading, start.h ?? roads.nearest(start.x, start.n, 30)?.h);

  // HUD
  const input = new Input();
  const minimap = new Minimap($('minimap') as HTMLCanvasElement, roadList, terrain, buildingList);
  const toast = (msg: string, ms = 2500) => {
    const el = $('toast'); el.textContent = msg; el.classList.add('show');
    clearTimeout((toast as any).t); (toast as any).t = setTimeout(() => el.classList.remove('show'), ms);
  };
  let lastGood: { x: number; n: number; h: number; heading: number } | null = null;
  let crumbTimer = 0, underwater = 0, upsideDown = 0, fpsAcc = 0, fpsN = 0, showFps = false;
  $('attrib').textContent = meta.attribution;
  const loadSec = ((performance.now() - t0) / 1000).toFixed(1);
  console.info(`[pgh] ready in ${loadSec}s; ${roadList.length} roads, ${buildingList.length} buildings`);
  (window as any).__pgh = { ready: true, loadSec, renderer, scene, car, terrain, roads, chase, meta };

  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight);
    chase.cam.aspect = innerWidth / innerHeight; chase.cam.updateProjectionMatrix();
  });

  // title -> drive
  const startDrive = () => { $('title').classList.add('hidden'); started = true; };
  let started = new URLSearchParams(location.search).has('autostart');
  if (started) $('title').classList.add('hidden');
  $('loading').classList.add('hidden');
  $('play').addEventListener('click', startDrive);
  addEventListener('keydown', (e) => { if (!started && (e.code === 'Enter' || e.code === 'Space')) startDrive(); });

  let acc = 0, last = performance.now();
  const loop = (now: number) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const c = started ? input.read(dt) : { throttle: 0, brake: 0, steer: 0, handbrake: false };
    acc += dt;
    let steps = 0;
    while (acc >= STEP && steps < 4) { car.update(c); world.step(); acc -= STEP; steps++; }
    if (steps === 4) acc = 0;
    car.sync();
    chase.update(dt, car, terrain, RAPIER, world);

    const t = car.body.translation();
    const n = -t.z;
    const f = new THREE.Vector3(1, 0, 0).applyQuaternion(car.rot());
    const heading = headingFromDir(f.x, f.z);
    // breadcrumbs for respawn: on a road, upright, wheels down
    crumbTimer += dt;
    const near = roads.nearest(t.x, n, 12, t.y);
    if (crumbTimer > 1 && near && car.wheelsOnGround() >= 3) { lastGood = { x: near.x, n: near.n, h: near.h, heading }; crumbTimer = 0; }
    // river, rollover, map edge
    if (t.y < terrain.waterLevel - 0.3 && terrain.isWater(t.x, n)) {
      if ((underwater += dt) > 1.2) { respawn(); toast('Splash! Into the river — back on the road.'); }
    } else underwater = 0;
    const upY = new THREE.Vector3(0, 1, 0).applyQuaternion(car.rot()).y;
    if (upY < 0.2 && Math.abs(car.speed) < 2) { if ((upsideDown += dt) > 2.5) { respawn(); toast('Flipped — reset.'); } } else upsideDown = 0;
    if (!terrain.inside(t.x, n, 40)) {
      const cx = (terrain.g.x0 + terrain.xMax) / 2, cn = (terrain.g.n0 + terrain.nMax) / 2;
      const d = new THREE.Vector2(cx - t.x, cn - n).normalize();
      const lv = car.body.linvel();
      car.body.setLinvel({ x: lv.x * 0.9 + d.x * 2, y: lv.y, z: lv.z * 0.9 - d.y * 2 }, true);
      toast('Edge of the map — more of Pittsburgh is coming in the next update.');
    }
    if (input.hit('KeyR')) respawn();
    if (input.hit('KeyC')) chase.toggle();
    if (input.hit('KeyM')) minimap.zoom = minimap.zoom === 1 ? 0.45 : 1;
    if (input.hit('KeyH')) $('help').classList.toggle('hidden');
    if (input.hit('Backquote')) { showFps = !showFps; $('fps').classList.toggle('hidden', !showFps); }
    if (input.hit('KeyL')) shareLink(t.x, n, heading, toast);

    // HUD
    const mph = Math.abs(car.speed) * 2.23694;
    $('speed').textContent = String(Math.round(mph));
    const label = near?.road.n || roads.nearest(t.x, n, 25)?.road.n || '';
    $('street').textContent = label;
    $('street').classList.toggle('hidden', !label);
    minimap.draw(t.x, n, heading);
    fpsAcc += dt; fpsN++;
    if (fpsAcc > 0.5) { $('fps').textContent = `${Math.round(fpsN / fpsAcc)} fps · ${renderer.info.render.calls} draws · ${(renderer.info.render.triangles / 1000).toFixed(0)}k tris`; fpsAcc = 0; fpsN = 0; }

    renderer.render(scene, chase.cam);
    requestAnimationFrame(loop);
  };

  function respawn() {
    const t = car.body.translation();
    if (lastGood) spawnAt(lastGood.x, lastGood.n, lastGood.heading, lastGood.h);
    else spawnAt(t.x, -t.z, 0);
    underwater = 0; upsideDown = 0;
  }
  requestAnimationFrame(loop);
}

function snapHeading(want: number, roadHeading: number) {
  const diff = Math.abs(((want - roadHeading + 540) % 360) - 180);
  return diff > 90 ? (roadHeading + 180) % 360 : roadHeading;
}

function parseLink() {
  const m = location.hash.match(/^#@(-?[\d.]+),(-?[\d.]+)(?:,(-?[\d.]+))?(?:,(-?[\d.]+))?/);
  if (!m) return null;
  const { x, n } = llToLocal(parseFloat(m[1]), parseFloat(m[2]));
  return { x, n, heading: parseFloat(m[3] ?? '0'), h: m[4] ? parseFloat(m[4]) : undefined };
}

function shareLink(x: number, n: number, heading: number, toast: (m: string, ms?: number) => void) {
  const { lat, lon } = localToLl(x, n);
  const url = `${location.origin}${location.pathname}#@${lat.toFixed(6)},${lon.toFixed(6)},${Math.round(heading)}`;
  history.replaceState(null, '', url);
  navigator.clipboard?.writeText(url).then(() => toast('Link to this exact spot copied — send it to a friend.'), () => toast(url, 6000));
}

main().catch((e) => {
  console.error(e);
  $('status').textContent = `Could not load the city: ${e.message}`;
});
