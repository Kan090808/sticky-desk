import * as THREE from "three";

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
  private progress = 0;
  constructor(pad: THREE.Object3D, pointer: THREE.Vector3) {
    this.start = pad.localToWorld(new THREE.Vector3(-0.218, 0.331, -0.028));
    this.grip = pointer.clone().sub(this.start).setY(0);
    this.turn = pad.quaternion.clone();
    this.sheet.castShadow = this.sheet.receiveShadow = true;
  }
  move(pointer: THREE.Vector3) {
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
    const points = this.geometry.attributes.position;
    const uv = this.geometry.attributes.uv;
    const local = delta.applyQuaternion(this.turn.clone().invert());
    for (let i = 0; i < points.count; i++) {
      const v = uv.getY(i);
      const lift = THREE.MathUtils.smoothstep(t - v * 0.64, -0.12, 0.36);
      const shift = (lift - t) * (1 - t);
      const x = 3.2 * (uv.getX(i) - 0.5),
        z = 2.7 * (0.5 - v);
      const sag =
        0.19 *
        Math.exp(-0.65 * ((x - this.grip.x) ** 2 + (z - this.grip.z) ** 2));
      points.setXYZ(
        i,
        x + local.x * shift,
        0.28 * lift + 0.34 * Math.sin(Math.PI * lift) + sag * t,
        z + local.z * shift,
      );
    }
    points.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
  }
  drop(width=22,depth=13) {
    const { x, z } = this.sheet.position;
    if (this.progress < 1 || Math.abs(x) > width/2 || Math.abs(z) > depth/2) return null;
    return {
      x: THREE.MathUtils.clamp(0.5 + x / (width-3.2), 0, 1),
      y: THREE.MathUtils.clamp(0.5 + z / (depth-2.7), 0, 1),
    };
  }
  dispose() {
    this.sheet.removeFromParent();
    this.material.dispose();
    this.geometry.dispose();
  }
}
