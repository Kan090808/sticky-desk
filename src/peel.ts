import * as THREE from "three";

function noise(index: number, salt: number) {
  let h = Math.imul(index + 1, 374761393) ^ Math.imul(salt, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// The top edge stays glued to the pad until the bend reaches it. Once free,
// keep the grip fixed relative to the pointer, even when moving back over the pad.
export class Peel {
  private geometry = new THREE.PlaneGeometry(3.2, 2.7, 24, 24).rotateX(
    -Math.PI / 2,
  );
  private material = new THREE.MeshStandardMaterial({
    color: 0xf5e6bc,
    roughness: 0.94,
    side: THREE.DoubleSide,
  });
  readonly sheet = new THREE.Mesh(this.geometry, this.material);
  private start: THREE.Vector3;
  private grip: THREE.Vector3;
  private turn: THREE.Quaternion;
  private pointer: THREE.Vector3;
  private progress = 0;
  private wad: Float32Array;
  private creases: Float32Array;
  private crumple = 0;
  private crumpleTarget = 0;
  private wrinkled = 0;
  private everCrumpled = false;
  constructor(pad: THREE.Object3D, pointer: THREE.Vector3) {
    this.start = pad.localToWorld(new THREE.Vector3(-0.218, 0.331, -0.028));
    this.grip = pointer.clone().sub(this.start).setY(0);
    this.pointer = pointer.clone();
    this.turn = pad.quaternion.clone();
    this.sheet.castShadow = this.sheet.receiveShadow = true;
    const uv = this.geometry.attributes.uv;
    const count = uv.count;
    this.wad = new Float32Array(count * 3);
    this.creases = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const x = 3.2 * (uv.getX(i) - 0.5),
        z = 2.7 * (0.5 - uv.getY(i));
      const radial = Math.min(
        1,
        Math.hypot(x / 1.6, z / 1.35) / Math.SQRT2,
      );
      const angle = Math.atan2(z / 1.35, x / 1.6);
      const radius = 0.56 * (0.82 + 0.34 * noise(i, 1));
      const theta = radial * Math.PI * 0.94 + (noise(i, 2) - 0.5) * 0.24;
      const phi = angle + (noise(i, 3) - 0.5) * 0.24;
      const sin = Math.sin(theta);
      this.wad[i * 3] = radius * sin * Math.cos(phi);
      this.wad[i * 3 + 1] = 0.56 + radius * Math.cos(theta) * 0.9;
      this.wad[i * 3 + 2] = radius * sin * Math.sin(phi);
      this.creases[i] =
        0.5 * Math.sin(x * 2.45 + z * 1.15) +
        0.35 * Math.sin(x * 1.05 - z * 3.65 + 1.7) +
        0.9 * (noise(i, 7) - 0.5);
    }
  }
  setCrumpled(on: boolean) {
    if (on) this.everCrumpled = true;
    this.crumpleTarget = on ? 1 : 0;
  }
  update(dt: number) {
    const folding = this.crumple !== this.crumpleTarget;
    const wrinkling = this.everCrumpled && this.wrinkled < 1;
    if (!folding && !wrinkling) return false;
    if (folding) {
      this.crumple +=
        (this.crumpleTarget - this.crumple) * (1 - Math.exp(-14 * dt));
      if (Math.abs(this.crumpleTarget - this.crumple) < 0.002)
        this.crumple = this.crumpleTarget;
    }
    if (wrinkling) {
      this.wrinkled += (1 - this.wrinkled) * (1 - Math.exp(-7 * dt));
      if (this.wrinkled > 0.995) this.wrinkled = 1;
    }
    this.shape();
    return (
      this.crumple !== this.crumpleTarget ||
      (this.everCrumpled && this.wrinkled < 1)
    );
  }
  wrinkledAmount() {
    return this.wrinkled;
  }
  move(pointer: THREE.Vector3) {
    this.pointer.copy(pointer);
    const center = pointer.clone().sub(this.grip);
    const delta = center.clone().sub(this.start).setY(0);
    const distance = delta.length();
    const t = (this.progress = Math.max(
      this.progress,
      THREE.MathUtils.smoothstep(distance, 0, 1.35),
    ));
    this.sheet.position.copy(this.start).addScaledVector(delta, t);
    this.sheet.quaternion.copy(this.turn).slerp(new THREE.Quaternion(), t);
    this.sheet.scale.set(0.765 + 0.235 * t, 1, 0.741 + 0.259 * t);
    this.shape(delta, t);
  }
  private shape(delta?: THREE.Vector3, t?: number) {
    const center = this.pointer.clone().sub(this.grip);
    delta ??= center.clone().sub(this.start).setY(0);
    t ??= this.progress;
    const points = this.geometry.attributes.position;
    const uv = this.geometry.attributes.uv;
    const local = delta.clone().applyQuaternion(this.turn.clone().invert());
    const e = this.crumple * this.crumple * (3 - 2 * this.crumple);
    const wrinkle = this.wrinkled * this.wrinkled * (3 - 2 * this.wrinkled);
    for (let i = 0; i < points.count; i++) {
      const v = uv.getY(i);
      const lift = THREE.MathUtils.smoothstep(t - v * 0.64, -0.12, 0.36);
      const shift = (lift - t) * (1 - t);
      const x = 3.2 * (uv.getX(i) - 0.5),
        z = 2.7 * (0.5 - v);
      const sag =
        0.19 *
        Math.exp(-0.65 * ((x - this.grip.x) ** 2 + (z - this.grip.z) ** 2));
      const crease = wrinkle * (0.5 + 0.5 * this.creases[i]) * 0.032;
      const flatX = x + local.x * shift,
        flatZ = z + local.z * shift,
        flatY =
          0.28 * lift +
          0.34 * Math.sin(Math.PI * lift) +
          sag * t +
          crease;
      if (e === 0) {
        points.setXYZ(i, flatX, flatY, flatZ);
      } else {
        const j = i * 3;
        points.setXYZ(
          i,
          flatX + (this.wad[j] - flatX) * e,
          flatY + (this.wad[j + 1] - flatY) * e,
          flatZ + (this.wad[j + 2] - flatZ) * e,
        );
      }
    }
    points.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
  }
  drop(width = 22, depth = 13) {
    const { x, z } = this.sheet.position;
    if (this.progress < 1 || Math.abs(x) > width / 2 || Math.abs(z) > depth / 2)
      return null;
    return {
      x: THREE.MathUtils.clamp(0.5 + x / (width - 3.2), 0, 1),
      y: THREE.MathUtils.clamp(0.5 + z / (depth - 2.7), 0, 1),
    };
  }
  dispose() {
    this.sheet.removeFromParent();
    this.material.dispose();
    this.geometry.dispose();
  }
}
