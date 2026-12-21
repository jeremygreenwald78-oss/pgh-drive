import * as THREE from 'three';
import type RAPIER_T from '@dimforge/rapier3d-compat';
import type { Car } from './vehicle/car';
import type { Terrain } from './world/terrain';

/** Chase camera with smoothing, look-ahead, terrain and wall avoidance (ray cast), plus hood view. */
export class ChaseCam {
  cam: THREE.PerspectiveCamera;
  mode: 'chase' | 'hood' = 'chase';
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private fwd = new THREE.Vector3(1, 0, 0);
  private init = false;

  constructor(aspect: number) {
    this.cam = new THREE.PerspectiveCamera(62, aspect, 0.5, 9000);
  }

  toggle() { this.mode = this.mode === 'chase' ? 'hood' : 'chase'; }

  update(dt: number, car: Car, terrain: Terrain, R: typeof RAPIER_T, world: RAPIER_T.World) {
    const t = car.body.translation();
    const q = car.rot();
    const carPos = new THREE.Vector3(t.x, t.y, t.z);
    const f = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    if (this.mode === 'hood') {
      const p = new THREE.Vector3(0.3, 0.62, 0).applyQuaternion(q).add(carPos);
      this.cam.position.copy(p);
      this.cam.lookAt(p.clone().add(f.clone().multiplyScalar(20)).add(new THREE.Vector3(0, -0.6, 0).applyQuaternion(q)));
      this.cam.fov = 70; this.cam.updateProjectionMatrix();
      return;
    }
    // heading follows velocity when moving, car nose when slow; reversing keeps the camera behind the nose
    const lv = car.body.linvel();
    const vel = new THREE.Vector3(lv.x, 0, lv.z);
    const flat = new THREE.Vector3(f.x, 0, f.z).normalize();
    const target = vel.length() > 4 && vel.dot(flat) > 0 ? vel.normalize() : flat;
    if (!this.init) this.fwd.copy(target);
    else this.fwd.lerp(target, 1 - Math.exp(-dt * 3.5)).normalize();
    const speed = Math.abs(car.speed);
    const dist = 6.2 + Math.min(speed, 40) * 0.05, height = 2.2 + Math.min(speed, 40) * 0.012;
    const want = carPos.clone().addScaledVector(this.fwd, -dist).add(new THREE.Vector3(0, height, 0));
    const lookAt = carPos.clone().addScaledVector(this.fwd, 4 + speed * 0.12).add(new THREE.Vector3(0, 1.0, 0));
    if (!this.init) { this.pos.copy(want); this.look.copy(lookAt); this.init = true; }
    const k = 1 - Math.exp(-dt * 7);
    this.pos.lerp(want, k);
    this.look.lerp(lookAt, 1 - Math.exp(-dt * 10));
    // occlusion: pull the camera in front of tunnel walls, buildings, hills
    const from = carPos.clone().add(new THREE.Vector3(0, 1.4, 0));
    const dir = this.pos.clone().sub(from);
    const len = dir.length();
    dir.normalize();
    const hit = world.castRay(new R.Ray(from, dir), len, true, undefined, undefined, undefined, car.body);
    const p = this.pos.clone();
    if (hit) p.copy(from).addScaledVector(dir, Math.max(0.8, hit.timeOfImpact - 0.4));
    // keep the camera above the hillside, but never when the car itself is underground (tunnels)
    const carUnderground = carPos.y < terrain.heightAt(carPos.x, -carPos.z) - 3;
    const n = -p.z, ground = terrain.heightAt(p.x, n);
    if (!hit && !carUnderground && p.y < ground + 1.2) p.y = ground + 1.2;
    this.cam.position.copy(p);
    this.cam.lookAt(this.look);
    const fov = 62 + Math.min(speed, 45) * 0.22;
    if (Math.abs(this.cam.fov - fov) > 0.05) { this.cam.fov = fov; this.cam.updateProjectionMatrix(); }
  }

  reset() { this.init = false; }
}
