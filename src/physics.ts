import R from "@dimforge/rapier3d-compat";
import { Box3, Matrix4, Object3D, Quaternion, Vector3 } from "three";
import type { DeskObject } from "./types";

type Kind = DeskObject | "paper";
type Piece = {
  kind: Kind;
  object: Object3D;
  body: R.RigidBody;
  scale: number;

  righting: boolean;
};
const up = new Vector3(0, 1, 0);
const zero = new Vector3();
// Origin-relative bounds match the collider assembly, including the lamp
// shade and folder tab. Rotate the complete footprint on load and resize.
function bounds(piece: Piece) {
  const [x0, x1, y0, y1, z0, z1] = {
    paper: [-1.6, 1.6, -paperHalf, paperHalf, -1.35, 1.35],
    folder: [-1.475, 1.475, 0, 0.19, -2.085, 1.775],
    trash: [-1.06, 1.06, 0, 1.68, -1.06, 1.06],
    lamp: [-1.63, 0.95, 0, 3.83, -0.95, 1.18],
    stationery: [-1.475, 1.53, 0, 0.32, -1.28, 1.28],
  }[piece.kind];
  return new Box3(
    new Vector3(x0, y0, z0),
    new Vector3(x1, y1, z1),
  ).applyMatrix4(
    new Matrix4().compose(
      zero,
      piece.object.quaternion,
      new Vector3().setScalar(piece.scale),
    ),
  );
}
const stepTime = 1 / 90;
const gravity = 55;
const paperHalf = 0.013;
const paperGap = 0.002;
// Papers keep the ambient membership bit. While dragged, a sheet switches to
// its own bit and filters out other sheets so overlapping papers add no
// friction or collision drag; heavy desk objects still collide normally.
const PAPER_GROUPS = (0x0002 << 16) | 0xffff;
const DRAGGED_PAPER_GROUPS = (0x0004 << 16) | 0xfffd;
let initialized: Promise<void> | undefined;

// Dimensions are in the local horizontal frame of each model. The bin's
// open rim is approximated by a convex hull for contacts with broad sheets.
function shapes(kind: Kind, s: number) {
  const shape = R.ColliderDesc;
  const box = (x: number, y: number, z: number) =>
    shape.cuboid((x * s) / 2, (y * s) / 2, (z * s) / 2);
  const rod = (a: Vector3, b: Vector3) => {
    const d = b.clone().sub(a);
    const p = a.clone().lerp(b, 0.5).multiplyScalar(s);
    return shape
      .capsule((d.length() * s) / 2, 0.075 * s)
      .setRotation(new Quaternion().setFromUnitVectors(up, d.normalize()))
      .setTranslation(p.x, p.y, p.z)
      .setMass(0.06);
  };
  switch (kind) {
    case "paper":
      return [
        box(3.2, 2 * paperHalf, 2.7)
          .setMass(0.13)
          .setFrictionCombineRule(R.CoefficientCombineRule.Min)
          .setFriction(0.31),
      ];
    case "lamp": {
      const joint = new Vector3(0.15, 2.35, 0);
      const head = new Vector3(-0.9, 3.45, 0.45);
      return [
        shape
          .cylinder(0.1 * s, 0.95 * s)
          .setTranslation(0, 0.1 * s, 0)
          .setMass(1.7)
          .setFriction(0.62),
        rod(new Vector3(0, 0.16, 0), joint),
        rod(joint, head),
        shape
          .ball(0.73 * s)
          .setTranslation(-0.9 * s, 3.1 * s, 0.45 * s)
          .setMass(0.18),
      ];
    }
    case "trash": {
      const vertices: number[] = [];
      for (let i = 0; i < 20; i++) {
        const a = (Math.PI * i) / 10;
        for (const [r, h] of [
          [0.75, 0.045],
          [1.06, 1.68],
        ])
          vertices.push(r * s * Math.cos(a), h * s, r * s * Math.sin(a));
      }
      return [
        shape
          .convexHull(new Float32Array(vertices))!
          .setMass(0.32)
          .setFriction(0.54),
        shape
          .cylinder(0.025 * s, 0.75 * s)
          .setTranslation(0, 0.025 * s, 0)
          .setMass(0.1),
      ];
    }
    case "stationery":
      return [
        box(2.45, 0.32, 2)
          .setTranslation(-0.25 * s, 0.16 * s, 0)
          .setMass(0.34),
        box(0.16, 0.16, 2.55)
          .setTranslation(1.28 * s, 0.08 * s, 0)
          .setRotation(new Quaternion().setFromAxisAngle(up, -0.13))
          .setMass(0.03),
      ];
    case "folder":
      return [
        box(2.95, 0.19, 3.55)
          .setTranslation(0, 0.095 * s, 0)
          .setMass(0.28),
        box(1.02, 0.035, 0.31)
          .setTranslation(-0.75 * s, 0.0175 * s, -1.93 * s)
          .setMass(0.01),
      ];
  }
}

export class DeskPhysics {
  private readonly world = new R.World({ x: 0, y: -gravity, z: 0 });
  private readonly pieces = new Map<string, Piece>();
  private readonly beforeDrag = new Map<
    Piece,
    { p: R.Vector; q: R.Rotation }
  >();
  private halfWidth = 0;
  private halfDepth = 0;
  private enclosure?: R.RigidBody;
  private grip?: { piece: Piece; target: Vector3; settling: boolean };
  private releaseTime = 0;
  private elapsed = 0;
  private active = true;

  static async create(width: number, depth: number) {
    await (initialized ??= R.init());
    return new DeskPhysics(width, depth);
  }

  private constructor(width: number, depth: number) {
    this.world.timestep = stepTime;
    this.world.numSolverIterations = 18;
    this.world.integrationParameters.contact_natural_frequency = 45;
    this.world.maxCcdSubsteps = 3;
    this.world.integrationParameters.normalizedAllowedLinearError = 0.0004;
    this.resize(width, depth);
  }

  resize(width: number, depth: number) {
    const w = width / 2,
      d = depth / 2;
    if (w === this.halfWidth && d === this.halfDepth) return;
    if (this.grip) this.cancel();
    this.halfWidth = w;
    this.halfDepth = d;
    if (this.enclosure) this.world.removeRigidBody(this.enclosure);
    this.enclosure = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    const wall = (
      x: number,
      y: number,
      z: number,
      hx: number,
      hy: number,
      hz: number,
      friction = 0.06,
    ) =>
      this.world.createCollider(
        R.ColliderDesc.cuboid(hx, hy, hz)
          .setTranslation(x, y, z)
          .setFriction(friction),
        this.enclosure,
      );
    // The walls sit well outside the viewport; per-piece clamping keeps each
    // footprint center within the desk edge so up to half may overhang.
    const margin = 4;
    wall(0, -0.5, 0, w + margin, 0.5, d + margin, 0.48);
    for (const sign of [-1, 1]) {
      wall(sign * (w + margin + 0.5), 5, 0, 0.5, 6, d + margin);
      wall(0, 5, sign * (d + margin + 0.5), w + margin, 6, 0.5);
    }
    for (const piece of this.pieces.values()) this.contain(piece);
    this.active = true;
  }

  private clamp(position: Vector3, box: Box3) {
    // Keep the footprint center inside the visible desk rectangle. The
    // bounding box center equals the rotated local footprint center.
    const centerX = (box.min.x + box.max.x) / 2;
    const centerZ = (box.min.z + box.max.z) / 2;
    position.x = Math.max(
      -this.halfWidth - centerX,
      Math.min(this.halfWidth - centerX, position.x),
    );
    position.z = Math.max(
      -this.halfDepth - centerZ,
      Math.min(this.halfDepth - centerZ, position.z),
    );
    return position;
  }

  private contain(piece: Piece, restored = false) {
    const box = bounds(piece);
    const p = this.clamp(piece.object.position.clone(), box);
    if (!restored && p.equals(piece.object.position)) return;
    // A newly narrowed view can put several bodies in one corner. Place
    // clamped bodies above the occupants, then let the solver settle them.
    const placed = box.clone().translate(p);
    for (const other of this.pieces.values()) {
      if (other === piece) continue;
      const occupied = bounds(other).translate(other.object.position);
      if (placed.intersectsBox(occupied))
        p.y = Math.max(p.y, occupied.max.y - box.min.y + 0.02);
    }
    piece.body.setTranslation(p, true);
    this.sync(piece);
  }

  add(id: string, kind: Kind, object: Object3D, scale: number, fallen = false) {
    this.remove(id);
    const p = object.position;
    // Boards from the former open-edged desk can contain hidden bodies.
    if (fallen || p.y < -0.05) {
      fallen = true;
      p.y = 0.06;
      object.quaternion.identity();
    }
    object.visible = true;
    // A sheet bends in the surface renderer, so its support plane only
    // rotates around the vertical axis while on the table.
    const tilt = kind !== "paper";
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(p.x, p.y, p.z)
        .setRotation(object.quaternion)
        .enabledRotations(tilt, true, tilt)
        .setCcdEnabled(true)
        .setLinearDamping(0.7)
        .setAngularDamping(1.65),
    );
    for (const shape of shapes(kind, scale)) {
      const collider = this.world.createCollider(
        shape.setRestitution(0.045),
        body,
      );
      if (kind === "paper") collider.setCollisionGroups(PAPER_GROUPS);
    }
    const piece = { body, kind, object, scale, righting: false };
    this.contain(piece, fallen);
    this.pieces.set(id, piece);
    this.active = true;
  }

  remove(id: string) {
    const piece = this.pieces.get(id);
    if (!piece) return;
    if (this.grip?.piece === piece) this.clearGrip();
    this.beforeDrag.delete(piece);
    this.world.removeRigidBody(piece.body);
    this.pieces.delete(id);
    this.active = true;
  }

  setQuaternion(id: string, quaternion: Quaternion) {
    const piece = this.pieces.get(id);
    if (!piece) return;
    piece.body.setRotation(quaternion, true);
    piece.object.quaternion.copy(quaternion).normalize();
    piece.body.setAngvel(zero, true);
    piece.body.wakeUp();
    this.contain(piece);
    this.sync(piece);
    this.active = true;
  }

  isTipped(id: string) {
    const piece = this.pieces.get(id);
    return (
      !!piece && up.clone().applyQuaternion(piece.object.quaternion).y < 0.75
    );
  }

  upright(id: string) {
    const piece = this.pieces.get(id);
    if (!piece || !this.isTipped(id)) return;
    piece.righting = true;
    this.active = true;
  }

  drag(id: string, x: number, z: number, lift = 0) {
    const piece = this.pieces.get(id);
    if (!piece) return;
    if (this.releaseTime > 0) this.clearGrip();
    if (!this.grip) {
      for (const item of this.pieces.values())
        this.beforeDrag.set(item, {
          p: item.body.translation(),
          q: item.body.rotation(),
        });
    }
    let y = lift + (piece.kind === "paper" ? paperHalf * piece.scale : 0);
    if (piece.kind === "paper") {
      let top = -Infinity;
      for (const other of this.pieces.values()) {
        if (other === piece || other.kind !== "paper") continue;
        top = Math.max(
          top,
          other.body.translation().y + paperHalf * other.scale,
        );
      }
      if (top > -Infinity)
        y = Math.max(y, top + paperHalf * piece.scale + 0.035);
    }
    if (!this.grip && piece.kind === "paper") {
      piece.body.collider(0).setFriction(0.055);
      piece.body.collider(0).setCollisionGroups(DRAGGED_PAPER_GROUPS);
    }
    this.grip = {
      piece,
      target: this.clamp(new Vector3(x, y, z), bounds(piece)),
      settling: false,
    };
    this.active = true;
  }

  release(id: string) {
    const piece = this.pieces.get(id);
    if (!piece || this.grip?.piece !== piece) return;
    // Several pointer events can arrive between two frames. Follow the
    // remaining path through the solver, then brake instead of throwing.
    this.releaseTime = 0.65;
    this.beforeDrag.clear();
    if (piece.kind === "paper") {
      // Let the sheet glide over to its drop point and down onto the highest
      // supporting surface there. Restoring sheet-sheet collisions only at
      // rest height keeps the released sheet on top of any stack instead of
      // free-falling between layers or tunnelling through them.
      const target = this.grip!.target;
      target.y = this.restingHeight(piece, target.x, target.z);
      this.grip!.settling = true;
      this.releaseTime = 1.5;
    }
  }

  private overlapsPaper(piece: Piece, x: number, z: number, other: Piece) {
    const axes = (q: Quaternion) => [
      new Vector3(1, 0, 0).applyQuaternion(q),
      new Vector3(0, 0, 1).applyQuaternion(q),
    ];
    const [aX, aZ] = axes(piece.object.quaternion);
    const [bX, bZ] = axes(other.object.quaternion);
    const dx = other.object.position.x - x;
    const dz = other.object.position.z - z;
    const aExtent = [1.6 * piece.scale, 1.35 * piece.scale];
    const bExtent = [1.6 * other.scale, 1.35 * other.scale];
    for (const axis of [aX, aZ, bX, bZ]) {
      const length = Math.hypot(axis.x, axis.z) || 1;
      const nx = axis.x / length,
        nz = axis.z / length;
      const distance = Math.abs(dx * nx + dz * nz);
      const radiusA =
        aExtent[0] * Math.abs(aX.x * nx + aX.z * nz) +
        aExtent[1] * Math.abs(aZ.x * nx + aZ.z * nz);
      const radiusB =
        bExtent[0] * Math.abs(bX.x * nx + bX.z * nz) +
        bExtent[1] * Math.abs(bZ.x * nx + bZ.z * nz);
      if (distance >= radiusA + radiusB - 0.005) return false;
    }
    return true;
  }

  private restingHeight(piece: Piece, x: number, z: number) {
    let support = 0;
    const hit = this.world.castRay(
      new R.Ray({ x, y: 20, z }, { x: 0, y: -1, z: 0 }),
      40,
      true,
      undefined,
      undefined,
      undefined,
      piece.body,
    );
    if (hit) support = 20 - hit.timeOfImpact;
    for (const other of this.pieces.values()) {
      if (other === piece || other.kind !== "paper") continue;
      if (!this.overlapsPaper(piece, x, z, other)) continue;
      support = Math.max(
        support,
        other.body.translation().y + paperHalf * other.scale,
      );
    }
    return support + paperHalf * piece.scale + paperGap;
  }

  cancel() {
    for (const [piece, pose] of this.beforeDrag) {
      piece.body.setTranslation(pose.p, true);
      piece.body.setRotation(pose.q, true);
      this.stop(piece);
      this.sync(piece);
    }
    this.clearGrip();
    this.active = true;
  }

  private clearGrip() {
    this.beforeDrag.clear();
    if (this.grip?.piece.kind === "paper") {
      const collider = this.grip.piece.body.collider(0);
      collider.setFriction(0.31);
      collider.setCollisionGroups(PAPER_GROUPS);
    }
    this.releaseTime = 0;
    this.grip = undefined;
  }

  private stop(piece: Piece) {
    piece.body.setLinvel(zero, true);
    piece.body.setAngvel(zero, true);
    piece.righting = false;
    if (piece.kind === "paper")
      piece.body.setEnabledRotations(false, true, false, false);
  }

  private sync(piece: Piece) {
    piece.object.position.copy(piece.body.translation());
    piece.object.quaternion.copy(piece.body.rotation()).normalize();
  }

  private load(piece: Piece, contacts?: R.Collider[]) {
    let weight = 0;
    const surface = piece.body.collider(0);
    this.world.contactPairsWith(surface, (other) => {
      const parent = other.parent();
      if (
        !parent ||
        parent === this.enclosure ||
        parent.translation().y < piece.body.translation().y - 0.05
      )
        return;
      let upper: Piece | undefined;
      for (const candidate of this.pieces.values())
        if (candidate.body === parent) {
          upper = candidate;
          break;
        }
      if (upper?.kind === "paper") return;
      const contact = surface.contactCollider(other, 0.005);
      if (!contact || contact.normal1.y <= 0.6) return;
      contacts?.push(other);
      // Reduce the load as the sheet slips out from under the object.
      // Approximate the footprint by its inscribed square in sheet space.
      const local = new Vector3()
        .copy(other.translation())
        .sub(piece.body.translation())
        .applyQuaternion(piece.object.quaternion.clone().invert())
        .divideScalar(piece.scale);
      const overlap = (offset: number, extent: number) =>
        Math.max(0, Math.min(1, (extent + 0.8 - Math.abs(offset)) / 1.6));
      const coverage = overlap(local.x, 1.6) * overlap(local.z, 1.35);
      weight += parent.mass() * other.friction() * (0.3 + 0.7 * coverage);
    });
    return weight;
  }

  isPinned(id: string) {
    const piece = this.pieces.get(id);
    return !!piece && this.load(piece) > 0;
  }

  // Sample the underside of the load at the height of the paper surface.
  // The rendered sheet may bend outward only beyond this contact patch.
  pressure(id: string) {
    const piece = this.pieces.get(id);
    const contacts: R.Collider[] = [];
    if (!piece || !this.load(piece, contacts)) return;
    const point = new Vector3();
    return (x: number, z: number) => {
      point
        .set(x, paperHalf + 0.01, z)
        .applyQuaternion(piece.object.quaternion)
        .add(piece.object.position);
      let clearance = 0.45;
      for (const other of contacts) {
        const projection = other.projectPoint(point, true);
        if (!projection) continue;
        if (projection.isInside) return 0;
        clearance = Math.min(clearance, point.distanceTo(projection.point));
      }
      return Math.min(1, Math.max(0, (clearance - 0.035) / 0.415));
    };
  }

  private drive(piece: Piece, target: Vector3) {
    const body = piece.body;
    const delta = target.clone().sub(body.translation());
    const load = piece.kind === "paper" ? this.load(piece) : 0;
    const speed = load ? 10 / (1 + load * 1.2) : 20;
    // A constrained sheet must slide free before it can rise.
    const rise = load ? 0 : delta.y;
    const velocity = delta.setY(0).multiplyScalar(26).clampLength(0, speed);
    if (rise > 0 || (!load && piece.kind === "paper" && target.y > 0.02))
      velocity.y = Math.min(18, rise * 26 + 0.5);
    else velocity.y = body.linvel().y;
    body.setLinvel(velocity, true);
  }

  private settle(piece: Piece, target: Vector3) {
    const body = piece.body;
    const p = body.translation();
    const dx = target.x - p.x,
      dz = target.z - p.z;
    const horizontal = Math.hypot(dx, dz);
    let vy = gravity * stepTime;
    if (horizontal <= 0.05) {
      const dy = target.y - p.y;
      const desired = Math.max(-6, Math.min(16, dy * 18));
      vy += desired;
    }
    body.setLinvel(
      {
        x: Math.max(-20, Math.min(20, dx * 26)),
        y: vy,
        z: Math.max(-20, Math.min(20, dz * 26)),
      },
      true,
    );
  }

  private right(piece: Piece) {
    const body = piece.body;
    const axis = up.clone().applyQuaternion(body.rotation());
    const angle = axis.angleTo(up);
    if (angle < 0.035) {
      this.stop(piece);
      return;
    }
    axis.cross(up);
    if (axis.lengthSq() < 0.00001) axis.set(1, 0, 0);
    body.setAngvel(
      axis.normalize().multiplyScalar(Math.min(angle * 12, 5)),
      true,
    );
    // Lift the rim clear of the desk as the base swings underneath.
    const v = body.linvel();
    body.setLinvel(
      { x: v.x * 0.8, y: Math.min(5, angle * 2), z: v.z * 0.8 },
      true,
    );
  }

  step(dtSeconds: number) {
    if (!this.active) return false;
    this.elapsed += Math.min(0.1, Math.max(0, dtSeconds));
    while (this.elapsed >= stepTime) {
      this.elapsed -= stepTime;
      if (this.grip) {
        const { piece, target, settling } = this.grip;
        const p = piece.body.translation();
        const horizontal = Math.hypot(p.x - target.x, p.z - target.z);
        const reached = settling
          ? horizontal < 0.03 && Math.abs(p.y - target.y) < 0.02
          : horizontal < 0.035;
        if (
          this.releaseTime > 0 &&
          ((this.releaseTime -= stepTime) <= 0 || reached)
        ) {
          piece.body.setLinvel(zero, true);
          piece.body.setAngvel(zero, true);
          if (settling && piece.kind === "paper") {
            const rested = this.releaseTime > 0;
            const x = rested ? target.x : p.x;
            const z = rested ? target.z : p.z;
            piece.body.setTranslation(
              {
                x,
                y: rested ? target.y : this.restingHeight(piece, x, z),
                z,
              },
              true,
            );
          }
          this.clearGrip();
        } else if (settling) this.settle(piece, target);
        else this.drive(piece, target);
      }
      for (const piece of this.pieces.values())
        if (piece.righting) this.right(piece);
      this.world.step();
      // Rapier sleeps settled islands itself. Forcing bodies to sleep by hand
      // can leave contact islands desynchronised: a sleeping sheet later
      // wakes without a floor contact and sinks through the desk.
      this.active = !!this.grip;
      for (const piece of this.pieces.values()) {
        const body = piece.body;
        const t = body.translation();
        const box = bounds(piece);
        const clamped = this.clamp(
          new Vector3(t.x, t.y, t.z),
          box,
        );
        if (
          Math.abs(clamped.x - t.x) > 1e-6 ||
          Math.abs(clamped.z - t.z) > 1e-6
        ) {
          const awake = !body.isSleeping();
          const v = body.linvel();
          body.setTranslation(clamped, awake);
          body.setLinvel(
            {
              x: clamped.x !== t.x ? 0 : v.x,
              y: v.y,
              z: clamped.z !== t.z ? 0 : v.z,
            },
            awake,
          );
        }
        if (piece.righting || !body.isSleeping()) this.active = true;
        this.sync(piece);
      }
    }
    return true;
  }

  dispose() {
    this.world.free();
  }
}
