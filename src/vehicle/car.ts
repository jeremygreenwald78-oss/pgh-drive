import * as THREE from 'three';
import type RAPIER_T from '@dimforge/rapier3d-compat';

/** Vehicle tuning. Fictional make; demo vehicle = slot 1, compact hatchback ("Mon Valley Hopper"). */
export interface CarSpec {
  name: string; mass: number; powerW: number; maxDriveForce: number; drive: 'fwd' | 'rwd' | 'awd';
  length: number; width: number; height: number; wheelbase: number; track: number; wheelRadius: number;
  comY: number; suspRest: number; suspTravel: number; suspStiffness: number; frictionFront: number; frictionRear: number;
  brakeImpulse: number; cdA: number; downforce: number; maxSteer: number; color: string;
}

export const HATCHBACK: CarSpec = {
  name: 'Mon Valley Hopper', mass: 1250, powerW: 95_000, maxDriveForce: 5400, drive: 'fwd',
  length: 4.1, width: 1.76, height: 1.45, wheelbase: 2.56, track: 1.52, wheelRadius: 0.31,
  comY: -0.32, suspRest: 0.3, suspTravel: 0.22, suspStiffness: 34, frictionFront: 1.9, frictionRear: 1.75,
  brakeImpulse: 48, cdA: 0.68, downforce: 1.6, maxSteer: 0.6, color: '#c8102e',
};

export interface Controls { throttle: number; brake: number; steer: number; handbrake: boolean }

const STEP = 1 / 60;

export class Car {
  spec: CarSpec;
  body: RAPIER_T.RigidBody;
  ctrl: RAPIER_T.DynamicRayCastVehicleController;
  mesh: THREE.Group;
  private wheels: THREE.Object3D[] = [];
  private steerNow = 0;
  private reverseHold = 0;
  speed = 0; // m/s forward
  private R: typeof RAPIER_T;
  private world: RAPIER_T.World;

  constructor(R: typeof RAPIER_T, world: RAPIER_T.World, spec: CarSpec) {
    this.R = R; this.world = world; this.spec = spec;
    const s = spec;
    const bd = R.RigidBodyDesc.dynamic().setCanSleep(false).setAngularDamping(0.6).setLinearDamping(0.02).setCcdEnabled(true);
    this.body = world.createRigidBody(bd);
    // chassis collider: local +X forward, +Y up, +Z right
    world.createCollider(R.ColliderDesc.cuboid(s.length / 2, 0.38, s.width / 2).setTranslation(0, 0.12, 0).setDensity(0).setFriction(0.3).setRestitution(0.05), this.body);
    const m = s.mass, l = s.length, h = s.height, w = s.width;
    this.body.setAdditionalMassProperties(m, { x: 0, y: s.comY, z: 0 },
      { x: (m / 12) * (h * h + w * w), y: (m / 12) * (l * l + w * w), z: (m / 12) * (l * l + h * h) }, { x: 0, y: 0, z: 0, w: 1 }, true);
    this.ctrl = world.createVehicleController(this.body);
    const fx = s.wheelbase / 2, sz = s.track / 2;
    for (const [x, z] of [[fx, -sz], [fx, sz], [-fx, -sz], [-fx, sz]]) {
      this.ctrl.addWheel({ x, y: -0.12, z }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, s.suspRest, s.wheelRadius);
    }
    const k = s.suspStiffness, crit = 2 * Math.sqrt(k);
    for (let i = 0; i < 4; i++) {
      this.ctrl.setWheelSuspensionStiffness(i, k);
      this.ctrl.setWheelSuspensionCompression(i, 0.35 * crit);
      this.ctrl.setWheelSuspensionRelaxation(i, 0.55 * crit);
      this.ctrl.setWheelMaxSuspensionTravel(i, s.suspTravel);
      this.ctrl.setWheelMaxSuspensionForce(i, 1e5);
      this.ctrl.setWheelFrictionSlip(i, i < 2 ? s.frictionFront : s.frictionRear);
      this.ctrl.setWheelSideFrictionStiffness(i, 1.0);
    }
    this.mesh = this.buildMesh();
  }

  /** Places the car at world position facing a compass heading (deg, 0 = north). */
  place(x: number, y: number, z: number, headingDeg: number) {
    const yaw = Math.PI / 2 - (headingDeg * Math.PI) / 180; // local +X forward -> compass heading
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body.setTranslation({ x, y, z }, true);
    this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  /** Called once per fixed 1/60 s physics step, before world.step(). */
  update(c: Controls) {
    const s = this.spec, ctrl = this.ctrl;
    this.speed = ctrl.currentVehicleSpeed();
    const v = Math.abs(this.speed);
    // speed-sensitive steering, smoothed
    const maxSteer = s.maxSteer * (1 / (1 + v * 0.065)) + 0.05;
    const target = c.steer * maxSteer;
    this.steerNow += (target - this.steerNow) * Math.min(1, STEP * (Math.abs(target) < Math.abs(this.steerNow) ? 10 : 6));
    ctrl.setWheelSteering(0, this.steerNow);
    ctrl.setWheelSteering(1, this.steerNow);

    // brake vs reverse: holding brake when (nearly) stopped engages reverse
    if (c.brake > 0.1 && this.speed < 0.8) this.reverseHold += STEP; else if (c.brake < 0.1) this.reverseHold = 0;
    const reversing = this.reverseHold > 0.25 || this.speed < -0.5;
    let drive = 0, brake = 0;
    if (c.throttle > 0.05 && this.speed > -0.5) {
      drive = Math.min(s.maxDriveForce, s.powerW / Math.max(v, 1)) * c.throttle;
    } else if (c.throttle > 0.05) {
      brake = s.brakeImpulse * c.throttle;
    }
    if (c.brake > 0.05) {
      if (reversing && this.speed > -8) drive = -2400 * c.brake;
      else if (!reversing) brake = s.brakeImpulse * c.brake;
    }
    const driven = s.drive === 'fwd' ? [0, 1] : s.drive === 'rwd' ? [2, 3] : [0, 1, 2, 3];
    for (let i = 0; i < 4; i++) {
      ctrl.setWheelEngineForce(i, driven.includes(i) ? drive / driven.length : 0);
      const bias = i < 2 ? 1.15 : 0.85;
      let b = brake * bias;
      if (!drive && !brake) b = v < 1.5 ? s.brakeImpulse * 0.7 : 1.2; // hill-hold when idle, else engine braking
      if (c.handbrake && i >= 2) b = s.brakeImpulse * 1.6;
      ctrl.setWheelBrake(i, b);
      if (i >= 2) ctrl.setWheelFrictionSlip(i, c.handbrake ? s.frictionRear * 0.45 : s.frictionRear);
    }
    // aero drag + light downforce
    const lv = this.body.linvel();
    const sp = Math.hypot(lv.x, lv.y, lv.z);
    if (sp > 0.1) {
      const drag = 0.5 * 1.225 * s.cdA * sp * STEP;
      this.body.applyImpulse({ x: -lv.x * drag, y: -lv.y * drag, z: -lv.z * drag }, true);
      const upv = new THREE.Vector3(0, 1, 0).applyQuaternion(this.rot());
      const df = s.downforce * sp * sp * STEP;
      this.body.applyImpulse({ x: -upv.x * df, y: -upv.y * df, z: -upv.z * df }, true);
    }
    this.stickToRoad(sp);
    ctrl.updateVehicle(STEP);
  }

  private lastContacts = 4;
  /** Arcade assist: over crests and bumps keep the car planted (no launching, no flying off the road). */
  private stickToRoad(sp: number) {
    const contacts = this.wheelsOnGround();
    const t = this.body.translation();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.rot());
    if (sp < 3 || up.y < 0.5) { this.lastContacts = contacts; return; } // slow or rolled over: no assist
    const hit = this.world.castRayAndGetNormal(new this.R.Ray(t, { x: 0, y: -1, z: 0 }), 3.0, true, undefined, undefined, undefined, this.body);
    if (!hit) { this.lastContacts = contacts; return; }
    const n = hit.normal, m = this.spec.mass;
    const lv = this.body.linvel();
    const vn = lv.x * n.x + lv.y * n.y + lv.z * n.z; // velocity away from the surface
    if (contacts < 4) {
      // up to +2.5 g toward the road while any wheel is unloaded
      const g = (contacts === 0 ? 2.5 : 1.2) * 9.81 * m * STEP;
      this.body.applyImpulse({ x: -n.x * g, y: -n.y * g, z: -n.z * g }, true);
    }
    if (vn > 0.4) {
      // remove most of the velocity that would lift the car off the surface
      const k = (vn - 0.4) * (contacts < 4 ? 0.75 : 0.35) * m;
      this.body.applyImpulse({ x: -n.x * k, y: -n.y * k, z: -n.z * k }, true);
    }
    this.lastContacts = contacts;
  }

  rot() {
    const r = this.body.rotation();
    return new THREE.Quaternion(r.x, r.y, r.z, r.w);
  }

  /** Copies physics state to the visual mesh (call once per rendered frame). */
  sync() {
    const t = this.body.translation();
    this.mesh.position.set(t.x, t.y, t.z);
    this.mesh.quaternion.copy(this.rot());
    for (let i = 0; i < 4; i++) {
      const cp = this.ctrl.wheelChassisConnectionPointCs(i)!;
      const len = this.ctrl.wheelSuspensionLength(i) ?? this.spec.suspRest;
      const w = this.wheels[i];
      w.position.set(cp.x, cp.y - len, cp.z);
      w.rotation.set(0, this.ctrl.wheelSteering(i) ?? 0, 0);
      (w.children[0] as THREE.Object3D).rotation.z = -(this.ctrl.wheelRotation(i) ?? 0);
    }
  }

  wheelsOnGround(): number {
    let n = 0;
    for (let i = 0; i < 4; i++) if (this.ctrl.wheelIsInContact(i)) n++;
    return n;
  }

  /** Procedural low-poly hatchback (~600 triangles). Replaced by a Blender GLB in v1. */
  private buildMesh(): THREE.Group {
    const s = this.spec, g = new THREE.Group();
    const paint = new THREE.MeshStandardMaterial({ color: s.color, roughness: 0.35, metalness: 0.3 });
    const glass = new THREE.MeshStandardMaterial({ color: '#3a4652', roughness: 0.15, metalness: 0.5 });
    const dark = new THREE.MeshLambertMaterial({ color: '#1a1a1a' });
    const light = new THREE.MeshBasicMaterial({ color: '#fff6d8' });
    const tail = new THREE.MeshBasicMaterial({ color: '#b0101a' });
    const lower = new THREE.Mesh(new THREE.BoxGeometry(s.length, 0.62, s.width), paint);
    lower.position.y = 0.05;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(s.length * 0.58, 0.55, s.width * 0.9), glass);
    cabin.position.set(-0.35, 0.63, 0);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(s.length * 0.52, 0.06, s.width * 0.86), paint);
    roof.position.set(-0.4, 0.93, 0);
    const bumperF = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.2, s.width * 0.98), dark);
    bumperF.position.set(s.length / 2, -0.15, 0);
    const bumperR = bumperF.clone(); bumperR.position.x = -s.length / 2;
    g.add(lower, cabin, roof, bumperF, bumperR);
    for (const z of [-0.6, 0.6]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.14, 0.32), light); hl.position.set(s.length / 2 + 0.01, 0.15, z);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.14, 0.3), tail); tl.position.set(-s.length / 2 - 0.01, 0.2, z);
      g.add(hl, tl);
    }
    const tyreGeo = new THREE.CylinderGeometry(s.wheelRadius, s.wheelRadius, 0.22, 14);
    tyreGeo.rotateX(Math.PI / 2);
    const hubGeo = new THREE.CylinderGeometry(s.wheelRadius * 0.6, s.wheelRadius * 0.6, 0.23, 8);
    hubGeo.rotateX(Math.PI / 2);
    const hubMat = new THREE.MeshStandardMaterial({ color: '#b8bcc0', metalness: 0.8, roughness: 0.3 });
    for (let i = 0; i < 4; i++) {
      const steerNode = new THREE.Object3D();
      const spin = new THREE.Group();
      spin.add(new THREE.Mesh(tyreGeo, dark), new THREE.Mesh(hubGeo, hubMat));
      steerNode.add(spin);
      this.wheels.push(steerNode);
      g.add(steerNode);
    }
    // soft contact shadow
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(s.length * 1.1, s.width * 1.2),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }));
    sh.rotation.x = -Math.PI / 2; sh.position.y = -0.74;
    g.add(sh);
    return g;
  }
}
