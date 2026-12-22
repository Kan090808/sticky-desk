import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { DeskPhysics } from "./physics";
import { Peel } from "./peel";
import { Paper } from "./paper";
import type { Board, DeskObject, DeskPose, Theme } from "./types";
type Poses = Record<string, DeskPose>;
type Container = "folder" | "trash";
const DESK_OBJECTS = ["folder", "trash", "lamp", "stationery"] as const;
export interface DeskLighting {
  roomOn: boolean;
  lampOn: boolean;
}
type Options = {
  onOpenContainer: (location: Container) => void;
  onCreateNote: () => void;
  onPlaceBlank: (position: {
    x: number;
    y: number;
  }) => Promise<string | undefined>;
  onToggleLamp: () => void;
  onRotateNote: (id: string, rotation: number) => void;
  savePoses: (poses: Poses) => void;
  onObjectDragChange: (dragging: boolean) => void;
  onError?: (message: string) => void;
};
type RotateTarget = { kind: "paper" | "object"; id: string };
const PAPER_Y = 0.013;
const YAW_AXIS = new THREE.Vector3(0, 1, 0);
const SNAP = Math.PI / 12;
/** Fixed physical desktop. Coordinates describe paper centers, not their upper-left corners. */
export class DeskScene {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(
    -12,
    12,
    8,
    -8,
    0.1,
    140,
  );
  private physics?: DeskPhysics;
  private pending?: [Board, Map<string, HTMLElement>];
  private readonly bodies = new Map<string, THREE.Object3D>();
  private saved: Poses = {};
  private latest: Poses = {};
  private dirty = false;
  private lastFrame = 0;
  private deskWidth = 22;
  private deskDepth = 13;
  private readonly listeners = new AbortController();
  private readonly renderer: THREE.WebGLRenderer;
  private readonly labels = document.createElement("div");
  private readonly buttons = new Map<Container, HTMLButtonElement>();
  private readonly papers = new Map<string, Paper>();
  private draggingNote: string | null = null;
  private readonly rotateHandle = document.createElement("button");
  private hoverTarget: RotateTarget | null = null;
  private focusTarget: RotateTarget | null = null;
  private rotateGesture: {
    target: RotateTarget;
    pointerId: number;
    centerX: number;
    centerY: number;
    startX: number;
    startY: number;
    startAngle: number;
    startYaw: number;
    startQuaternion: THREE.Quaternion;
    moved: boolean;
  } | null = null;
  private readonly textures = new Map<Theme, THREE.CanvasTexture>();
  private readonly topMaterial = new THREE.MeshStandardMaterial({
    roughness: 0.78,
    metalness: 0,
    bumpScale: 0.025,
  });
  private readonly highlightMeshes = new Map<Container, THREE.Mesh>();
  private readonly props = new Map<Container, THREE.Group>();
  private readonly lamp = new THREE.Group();
  private readonly lampHead = new THREE.Group();
  private readonly lampHandle = document.createElement("button");
  private lampAzimuth = -66;
  private lampTilt = 35;
  private layoutReady = false;
  private objectGesture: {
    object: DeskObject;
    button: HTMLButtonElement;
    pointerId: number;
    clientX: number;
    clientY: number;
    offsetX: number;
    offsetZ: number;
    peel?: Peel;
    moved: boolean;
  } | null = null;
  private suppressClick = false;
  private readonly dropping = new Set<string>();
  private readonly pendingWrinkles = new Map<string, number>();
  private foregroundNote: string | null = null;
  setForeground(id: string | null, folderOpen: boolean) {
    // Leave the body's visibility flag to physics so an open folder is
    // never mistaken for one that fell off the desk.
    for (const part of this.objectGroup("folder").children)
      part.visible = !folderOpen;
    this.foregroundNote = id;
    this.requestRender();
  }
  private lampGesture: {
    pointerId: number;
    x: number;
    y: number;
    azimuth: number;
    tilt: number;
    moved: boolean;
  } | null = null;
  private readonly stationery = new THREE.Group();
  private readonly actionButtons = new Map<
    "create" | "lamp",
    HTMLButtonElement
  >();
  private readonly roomAmbient = new THREE.HemisphereLight(
    0xfff3db,
    0x706c61,
    1.2,
  );
  private readonly roomSun = new THREE.DirectionalLight(0xffe4bc, 2.2);
  private readonly roomFill = new THREE.DirectionalLight(0xe3e8e2, 0.35);
  private readonly bulb = new THREE.SpotLight(0xffd099, 130, 60, 0.68, 0.95, 2);
  private readonly diffuserMaterial = new THREE.MeshStandardMaterial({
    color: 0xffefc8,
    emissive: 0xffcd7d,
    emissiveIntensity: 1.5,
    side: THREE.DoubleSide,
  });
  private lighting: DeskLighting = {
    roomOn: true,
    lampOn: true,
  };
  private readonly table = new THREE.Mesh(
    new THREE.PlaneGeometry(1,1).rotateX(-Math.PI/2),
    this.topMaterial,
  );
  private readonly projected = new THREE.Vector3();
  private readonly projectedTarget = new THREE.Vector3();
  private readonly lampDirection = new THREE.Vector3();
  private readonly lampPivot = new THREE.Vector3();
  private readonly lampAimStart = new THREE.Vector3();
  private readonly lampAimRight = new THREE.Vector3();
  private readonly lampAimDown = new THREE.Vector3();
  private readonly downward = new THREE.Vector3(0, -1, 0);
  private readonly lightSample = new THREE.Vector3();

  private readonly raycaster = new THREE.Raycaster();
  private readonly cursor = new THREE.Vector2();
  private readonly intersection = new THREE.Vector3();
  private readonly deskPlane = new THREE.Plane(
    new THREE.Vector3(0, 1, 0),
    -PAPER_Y,
  );
  private readonly targetPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  private readonly objectPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  private readonly observer: ResizeObserver;
  private width = 1;
  private height = 1;
  private frame: number | null = null;
  private disposed = false;
  private activeHighlight: Container | null = null;
  private appliedTheme: Theme | null = null;
  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.options.onError?.("3D 桌面的繪圖連線中斷，請重新整理頁面。");
  };

  constructor(
    private readonly host: HTMLElement,
    private readonly options: Options,
  ) {
    try {
      this.renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch (error) {
      options.onError?.("無法啟動 3D 桌面，請確認瀏覽器已開啟硬體加速。");
      throw error;
    }
    this.host.classList.add("desk-scene");
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.className = "desk-webgl";
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    this.renderer.domElement.addEventListener(
      "webglcontextlost",
      this.onContextLost,
    );
    this.labels.className = "desk-label-layer";
    this.host.append(this.renderer.domElement,this.labels);
    this.camera.position.set(0, 24, 10.5);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    this.buildLighting();
    this.buildTable();
    this.buildFolder();
    this.buildWastebasket();
    this.buildLamp();
    this.buildStationery();
    for (const location of ["folder", "trash"] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `desk-container-button desk-container-${location}`;
      button.setAttribute(
        "aria-label",
        location === "folder"
          ? "開啟文件夾，查看保留的紙條"
          : "開啟垃圾桶，查看暫存的紙條",
      );
      button.title =
        location === "folder"
          ? "文件夾：點擊開啟，拖曳移動"
          : "垃圾桶：點擊開啟，拖曳移動";
      this.configureObjectButton(button, location, () =>
        this.options.onOpenContainer(location),
      );
      this.buttons.set(location, button);
      this.labels.append(button);
    }
    for (const action of ["create", "lamp"] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `desk-object-button desk-object-${action}`;
      button.setAttribute(
        "aria-label",
        action === "create" ? "從便利貼紙疊新增便條紙" : "開關桌燈",
      );
      button.title =
        action === "create"
          ? "點一下新增，拖曳紙疊撕下一張，拖鉛筆搬動整組"
          : "桌燈：點擊開關，拖曳底座移動";
      this.configureObjectButton(
        button,
        action === "create" ? "stationery" : "lamp",
        action === "create" ? options.onCreateNote : options.onToggleLamp,
      );
      this.actionButtons.set(action, button);
      this.labels.append(button);
    }
    this.lampHandle.type = "button";
    this.lampHandle.className = "desk-object-button desk-lamp-aim";
    this.lampHandle.setAttribute("aria-label", "拖曳燈頭調整照射方向");
    this.lampHandle.setAttribute(
      "aria-description",
      "往哪裡拖曳，就往畫面同方向照射；也可使用方向鍵，Shift 加快。",
    );
    this.lampHandle.title = "拖曳燈頭調整方向";
    this.lampHandle.addEventListener("pointerdown", (event) => {
      if (
        event.button !== 0 ||
        this.lampGesture ||
        this.objectGesture ||
        this.draggingNote
      )
        return;
      event.preventDefault();
      this.lampHandle.focus({ preventScroll: true });
      this.lampHandle.setPointerCapture(event.pointerId);
      this.lampAimStart.copy(this.lampDirection);
      this.lampGesture = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        azimuth: this.lampAzimuth,
        tilt: this.lampTilt,
        moved: false,
      };
      this.options.onObjectDragChange(true);
    });
    this.lampHandle.addEventListener("pointermove", (event) => {
      const gesture = this.lampGesture;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      this.moveLampHead(event);
    });
    this.lampHandle.addEventListener("pointerup", (event) =>
      this.endLampDrag(event, false),
    );
    this.lampHandle.addEventListener("pointercancel", (event) =>
      this.endLampDrag(event, true),
    );
    this.lampHandle.addEventListener("lostpointercapture", (event) =>
      this.endLampDrag(event, true),
    );
    this.lampHandle.addEventListener("keydown", (event) => {
      if (this.objectGesture || this.lampGesture) return;
      const step = event.shiftKey ? 10 : 3;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        this.lampAzimuth =
          THREE.MathUtils.euclideanModulo(
            this.lampAzimuth + (event.key === "ArrowLeft" ? -step : step) + 180,
            360,
          ) - 180;
      } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        this.lampTilt = THREE.MathUtils.clamp(
          this.lampTilt + (event.key === "ArrowUp" ? -step : step),
          -90,
          90,
        );
      } else return;
      event.preventDefault();
      this.applyLighting();
      this.requestRender();
    });
    this.labels.append(this.lampHandle);
    this.rotateHandle.type = "button";
    this.rotateHandle.className = "desk-rotate-handle";
    this.rotateHandle.hidden = true;
    this.rotateHandle.setAttribute("aria-label", "旋轉紙條或桌上物件");
    this.rotateHandle.setAttribute(
      "aria-description",
      "拖曳把手繞中心旋轉，按住 Shift 以 15 度為間距吸附；雙擊或按 0 歸零，方向鍵可逐步旋轉。",
    );
    this.rotateHandle.title = "拖曳旋轉（Shift 吸附 15°）；雙擊或按 0 歸零";
    this.rotateHandle.innerHTML =
      '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/></svg>';
    this.rotateHandle.addEventListener("pointerdown", this.beginRotate);
    this.rotateHandle.addEventListener("pointermove", this.moveRotate);
    this.rotateHandle.addEventListener("pointerup", (event) =>
      this.endRotate(event, false),
    );
    this.rotateHandle.addEventListener("pointercancel", (event) =>
      this.endRotate(event, true),
    );
    this.rotateHandle.addEventListener("lostpointercapture", (event) =>
      this.endRotate(event, true),
    );
    this.rotateHandle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    this.rotateHandle.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.rotateGesture) return;
      const target = this.currentRotateTarget();
      if (target) this.resetRotation(target);
    });
    this.rotateHandle.addEventListener("keydown", this.rotateByKey);
    this.labels.append(this.rotateHandle);
    this.setTheme("oak");
    const signal = this.listeners.signal;
    window.addEventListener("keydown", this.peek, { signal });
    window.addEventListener("keyup", this.peek, { signal });
    window.addEventListener("keydown", this.resetByKey, { signal });
    window.addEventListener("blur", this.hidePeek, { signal });
    this.host.addEventListener("pointermove", this.updateRotateHover, {
      signal,
    });
    this.host.addEventListener(
      "pointerleave",
      () => {
        if (this.hoverTarget) {
          this.hoverTarget = null;
          this.requestRender();
        }
      },
      { signal },
    );
    this.host.addEventListener("focusin", this.onFocusIn, { signal });
    this.host.addEventListener("focusout", this.onFocusOut, { signal });
    for (const type of ["pointerdown", "click", "dblclick"])
      this.host.addEventListener(type, this.routeHit, {
        capture: true,
        signal,
      });
    this.resize();
    DeskPhysics.create(this.deskWidth, this.deskDepth)
      .then((physics) => {
        if (this.disposed) {
          physics.dispose();
          return;
        }
        this.physics = physics;
        physics.resize(this.deskWidth,this.deskDepth);
        if (this.pending) this.sync(...this.pending);
        this.pending = undefined;
      })
      .catch((error) => {
        console.error(error);
        this.options.onError?.("無法啟動桌面物理模擬。");
      });
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
  }

  sync(board: Board, elements: Map<string, HTMLElement>) {
    if (!this.physics) {
      this.pending = [board, elements];
      return;
    }
    const { layout, poses = {} } = board.settings;
    if (!this.layoutReady) {
      for (const id of DESK_OBJECTS) {
        const obj = this.objectGroup(id),
          { x, y } = layout[id];
        const dx=this.deskWidth/2 - {lamp:2.4, trash:1.85,folder:2.2,stationery:2.25}[id];
        const dz=this.deskDepth/2 - {lamp:3.5, trash:1.9,folder:2.55,stationery:2.15}[id];
        obj.position.set((x * 2 - 1) * dx, 0.01, (y * 2 - 1) * dz);
        this.register(id, obj, poses[id]);
      }
      this.layoutReady = true;
    }
    // A second open window can move a piece. Ignore polling while a local
    // drag is in flight, and never reset bodies for our own save response.
    if (!this.dirty && !this.objectGesture && !this.draggingNote) {
      for (const [id, obj] of this.bodies) {
        const pose = poses[id];
        if (
          !pose ||
          this.latest[id] ||
          JSON.stringify(pose) === JSON.stringify(this.saved[id])
        )
          continue;
        this.register(id, obj, pose);
      }
    }
    const live = new Set<string>();
    for (const note of board.notes) {
      const id = note.id,
        element = elements.get(id);
      if (note.location !== "desk" || !element) continue;
      live.add(id);
      let paper = this.papers.get(id);
      if (!paper) {
        element.className = "desk-note-surface";
        this.labels.append(element);
        paper = new Paper(element);
        this.papers.set(id, paper);
        this.scene.add(paper.object);
        const wrinkle = this.pendingWrinkles.get(id);
        if (wrinkle) {
          paper.setWrinkled(wrinkle);
          this.pendingWrinkles.delete(id);
        }
        const x = (this.deskWidth-3.2) * (note.x - 0.5),
          z = (this.deskDepth-2.7) * (note.y - 0.5);
        const released = this.dropping.delete(id);
        let y = released ? 0.64 : 0.06;
        if (released) this.dirty = true;
        if (!poses[id]) {
          for (const other of this.bodies.values()) {
            if (!other.visible) continue;
            const bounds = new THREE.Box3().setFromObject(other);
            if (
              bounds.min.x < x + 1.75 &&
              bounds.max.x > x - 1.75 &&
              bounds.min.z < z + 1.5 &&
              bounds.max.z > z - 1.5
            )
              y = Math.max(y, bounds.max.y + 0.05);
          }
        }
        paper.object.position.set(x, y, z);
        paper.object.rotation.y = THREE.MathUtils.degToRad(note.rotation);
        this.register(id, paper.object, poses[id]);
      }
      paper.update(note, () => this.requestRender());
    }
    for (const [id, paper] of this.papers)
      if (!live.has(id)) this.removePaper(id, paper);
    this.requestRender();
  }
  private register(id: string, obj: THREE.Object3D, pose?: DeskPose) {
    this.bodies.set(id, obj);
    if (pose) {
      obj.position.fromArray(pose.position);
      obj.quaternion.fromArray(pose.rotation);
    }
    this.physics!.add(
      id,
      this.papers.has(id) ? "paper" : (id as DeskObject),
      obj,
      1,
      pose?.fallen,
    );
    this.saved[id] = pose ?? this.pose(obj);
  }
  private pose(obj: THREE.Object3D): DeskPose {
    return {
      position: obj.position.toArray(),
      rotation: obj.quaternion.toArray(),
      fallen: false,
    };
  }
  private persist() {
    const poses: Poses = {};
    for (const [id, obj] of this.bodies) {
      const pose = this.pose(obj),
        prior = this.latest[id] ?? this.saved[id];
      if (
        prior.fallen === pose.fallen &&
        prior.position.every(
          (n, i) => Math.abs(n - pose.position[i]) < 0.0001,
        ) &&
        prior.rotation.every((n, i) => Math.abs(n - pose.rotation[i]) < 0.0001)
      )
        continue;
      this.latest[id] = poses[id] = pose;
    }
    this.dirty = false;
    if (Object.keys(poses).length) this.options.savePoses(poses);
  }
  confirmPoses(saved: Poses, submitted: Poses) {
    for (const [id, pose] of Object.entries(saved)) {
      if (!this.bodies.has(id)) continue;
      if (this.latest[id] === submitted[id]) delete this.latest[id];
      this.saved[id] = pose;
    }
  }
  rollback(failed: Poses) {
    for (const [id, pose] of Object.entries(failed)) {
      if (this.latest[id] !== pose || !this.bodies.has(id)) continue;
      delete this.latest[id];
      this.register(id, this.bodies.get(id)!, this.saved[id]);
    }
    this.requestRender();
  }
  private removePaper(id: string, paper: Paper) {
    this.physics?.remove(id);
    this.bodies.delete(id);
    this.scene.remove(paper.object);
    paper.dispose();
    this.papers.delete(id);

    delete this.latest[id];
    delete this.saved[id];
    if (this.draggingNote === id) this.draggingNote = null;
  }

  grab(id: string, x: number, y: number) {
    const paper = this.papers.get(id);
    if (
      !paper ||
      this.objectGesture ||
      this.lampGesture ||
      !this.screenPoint(x, y)
    )
      return false;
    paper.grip
      .copy(this.intersection)
      .sub(paper.object.position)
      .applyQuaternion(paper.object.quaternion.clone().invert());
    return true;
  }
  private screenPoint(x: number, y: number) {
    const rect = this.host.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this.cursor.set(
      ((x - rect.left) * 2) / rect.width - 1,
      1 - ((y - rect.top) * 2) / rect.height,
    );
    this.raycaster.setFromCamera(this.cursor, this.camera);
    return this.raycaster.ray.intersectPlane(this.deskPlane, this.intersection);
  }
  dragPaper(id: string, x: number, y: number) {
    const paper = this.papers.get(id);
    if (!paper || !this.screenPoint(x, y)) return;
    this.suppressClick = true;
    this.draggingNote = id;
    const center = this.intersection.sub(
      paper.grip.clone().applyQuaternion(paper.object.quaternion),
    );
    const bin = this.objectGroup("trash");
    const lift =
      bin.visible &&
      Math.hypot(bin.position.x - center.x, bin.position.z - center.z) < 4.25
        ? 2
        : 0.42;
    this.physics!.drag(id, center.x, center.z, lift);
    this.requestRender();
  }
  releasePaper(cancel: boolean) {
    if (!this.draggingNote) return;
    if (cancel) this.physics!.cancel();
    else {
      this.physics!.release(this.draggingNote);
      this.dirty = true;
    }
    this.draggingNote = null;
    this.requestRender();
  }

  private targetExists(target: RotateTarget) {
    return target.kind === "paper"
      ? this.papers.has(target.id)
      : this.bodies.has(target.id) &&
          (DESK_OBJECTS as readonly string[]).includes(target.id);
  }

  private currentRotateTarget(): RotateTarget | null {
    if (this.rotateGesture) return this.rotateGesture.target;
    if (this.draggingNote || this.objectGesture || this.lampGesture) return null;
    if (this.hoverTarget && this.targetExists(this.hoverTarget))
      return this.hoverTarget;
    if (this.focusTarget && this.targetExists(this.focusTarget))
      return this.focusTarget;
    return null;
  }

  private targetObject(target: RotateTarget): THREE.Object3D {
    return target.kind === "paper"
      ? this.papers.get(target.id)!.object
      : this.objectGroup(target.id as DeskObject);
  }

  private pickRotateTarget(
    clientX: number,
    clientY: number,
  ): RotateTarget | null {
    const rect = this.host.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this.cursor.set(
      ((clientX - rect.left) * 2) / rect.width - 1,
      1 - ((clientY - rect.top) * 2) / rect.height,
    );
    this.raycaster.setFromCamera(this.cursor, this.camera);
    const roots = [...this.bodies.values()].filter((obj) => obj.visible);
    const hit = this.raycaster.intersectObjects(roots, true)[0];
    if (!hit) return null;
    let obj = hit.object;
    while (obj.parent && obj.parent !== this.scene) obj = obj.parent;
    for (const [id, body] of this.bodies)
      if (body === obj)
        return this.papers.has(id)
          ? { kind: "paper", id }
          : { kind: "object", id };
    return null;
  }

  private updateRotateHover = (event: PointerEvent) => {
    if (
      this.rotateGesture ||
      this.draggingNote ||
      this.objectGesture ||
      this.lampGesture
    )
      return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.(".desk-rotate-handle")) return;
    const next = this.pickRotateTarget(event.clientX, event.clientY);
    if (
      next?.kind === this.hoverTarget?.kind &&
      next?.id === this.hoverTarget?.id
    )
      return;
    this.hoverTarget = next;
    this.requestRender();
  };

  private targetFromElement(element: EventTarget | null): RotateTarget | null {
    if (!(element instanceof HTMLElement)) return null;
    if (element === this.rotateHandle || element === this.lampHandle)
      return null;
    const surface = element.closest<HTMLElement>(".desk-note-surface");
    if (surface) {
      const id = surface.dataset.noteId;
      if (id && this.papers.has(id)) return { kind: "paper", id };
    }
    const button = element.closest("button");
    if (!button) return null;
    for (const [id, candidate] of this.buttons)
      if (candidate === button) return { kind: "object", id };
    for (const [action, candidate] of this.actionButtons)
      if (candidate === button)
        return {
          kind: "object",
          id: action === "create" ? "stationery" : "lamp",
        };
    return null;
  }

  private onFocusIn = (event: FocusEvent) => {
    if (event.target === this.rotateHandle) return;
    const target = this.targetFromElement(event.target);
    if (!target) return;
    this.focusTarget = target;
    this.requestRender();
  };

  private onFocusOut = (event: FocusEvent) => {
    const next = event.relatedTarget;
    if (next === this.rotateHandle) return;
    if (this.targetFromElement(next)) return;
    if (event.target === this.rotateHandle) {
      this.focusTarget = null;
      this.requestRender();
      return;
    }
    const target = this.targetFromElement(event.target);
    if (
      target &&
      target.kind === this.focusTarget?.kind &&
      target.id === this.focusTarget?.id
    ) {
      this.focusTarget = null;
      this.requestRender();
    }
  };

  private clientPoint(position: THREE.Vector3) {
    const rect = this.host.getBoundingClientRect();
    const p = this.projected.copy(position).project(this.camera);
    return {
      x: rect.left + ((p.x + 1) * rect.width) / 2,
      y: rect.top + ((1 - p.y) * rect.height) / 2,
    };
  }

  private yawOf(quaternion: THREE.Quaternion) {
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion);
    return Math.atan2(forward.x, forward.z);
  }

  private quaternionAtYaw(
    start: THREE.Quaternion,
    startYaw: number,
    yaw: number,
  ) {
    const tilt = new THREE.Quaternion()
      .setFromAxisAngle(YAW_AXIS, -startYaw)
      .multiply(start);
    return new THREE.Quaternion().setFromAxisAngle(YAW_AXIS, yaw).multiply(tilt);
  }

  private setTargetQuaternion(target: RotateTarget, quaternion: THREE.Quaternion) {
    const obj = this.targetObject(target);
    if (this.physics) this.physics.setQuaternion(target.id, quaternion);
    else obj.quaternion.copy(quaternion).normalize();
    this.requestRender();
  }

  private rotationDegrees(obj: THREE.Object3D) {
    const degrees = THREE.MathUtils.radToDeg(this.yawOf(obj.quaternion));
    const normalized = ((degrees + 180) % 360 + 360) % 360 - 180;
    return Math.abs(normalized) < 0.05 ? 0 : Math.round(normalized * 10) / 10;
  }

  private commitRotation(target: RotateTarget) {
    this.dirty = true;
    if (target.kind === "paper")
      this.options.onRotateNote(
        target.id,
        this.rotationDegrees(this.papers.get(target.id)!.object),
      );
  }

  private beginRotate = (event: PointerEvent) => {
    if (
      event.button !== 0 ||
      this.rotateGesture ||
      this.objectGesture ||
      this.lampGesture ||
      this.draggingNote ||
      !this.physics
    )
      return;
    const target = this.currentRotateTarget();
    if (!target) return;
    const obj = this.targetObject(target);
    const center = this.clientPoint(obj.position);
    event.stopPropagation();
    this.rotateHandle.focus({ preventScroll: true });
    this.rotateHandle.setPointerCapture(event.pointerId);
    const startQuaternion = obj.quaternion.clone();
    this.rotateGesture = {
      target,
      pointerId: event.pointerId,
      centerX: center.x,
      centerY: center.y,
      startX: event.clientX,
      startY: event.clientY,
      startAngle: Math.atan2(
        event.clientY - center.y,
        event.clientX - center.x,
      ),
      startYaw: this.yawOf(startQuaternion),
      startQuaternion,
      moved: false,
    };
    this.options.onObjectDragChange(true);
  };

  private moveRotate = (event: PointerEvent) => {
    const gesture = this.rotateGesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (
      !gesture.moved &&
      Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) <
        3
    )
      return;
    const angle = Math.atan2(
      event.clientY - gesture.centerY,
      event.clientX - gesture.centerX,
    );
    let yaw = gesture.startYaw - (angle - gesture.startAngle);
    if (event.shiftKey) yaw = Math.round(yaw / SNAP) * SNAP;
    gesture.moved = true;
    this.suppressClick = true;
    this.setTargetQuaternion(
      gesture.target,
      this.quaternionAtYaw(gesture.startQuaternion, gesture.startYaw, yaw),
    );
  };

  private endRotate(event: PointerEvent, cancel: boolean) {
    const gesture = this.rotateGesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (!cancel) this.moveRotate(event);
    this.rotateGesture = null;
    if (this.rotateHandle.hasPointerCapture(gesture.pointerId))
      this.rotateHandle.releasePointerCapture(gesture.pointerId);
    if (cancel) {
      if (gesture.moved)
        this.setTargetQuaternion(gesture.target, gesture.startQuaternion);
    } else if (gesture.moved) {
      this.hoverTarget = gesture.target;
      this.commitRotation(gesture.target);
    }
    this.options.onObjectDragChange(false);
    this.requestRender();
  }

  private resetRotation(target: RotateTarget) {
    const obj = this.targetObject(target);
    const quaternion =
      target.kind === "paper"
        ? new THREE.Quaternion()
        : new THREE.Quaternion()
            .setFromAxisAngle(YAW_AXIS, -this.yawOf(obj.quaternion))
            .multiply(obj.quaternion);
    this.setTargetQuaternion(target, quaternion);
    this.commitRotation(target);
  }

  private rotateByKey = (event: KeyboardEvent) => {
    if (this.objectGesture || this.lampGesture || this.draggingNote || this.rotateGesture)
      return;
    const target = this.currentRotateTarget();
    if (!target) return;
    if (event.key === "0" || event.code === "Digit0" || event.code === "Numpad0") {
      event.preventDefault();
      event.stopPropagation();
      this.resetRotation(target);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    const step = THREE.MathUtils.degToRad(
      event.shiftKey ? 1 : 15,
    ) * (event.key === "ArrowLeft" ? 1 : -1);
    const obj = this.targetObject(target);
    const next = new THREE.Quaternion()
      .setFromAxisAngle(YAW_AXIS, step)
      .multiply(obj.quaternion);
    this.setTargetQuaternion(target, next);
    this.commitRotation(target);
  };

  private resetByKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const reset =
      event.key === "0" || event.code === "Digit0" || event.code === "Numpad0";
    const arrow =
      event.key === "ArrowLeft" || event.key === "ArrowRight";
    if (!reset && !arrow) return;
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      document.querySelector('dialog[open],[role="dialog"]') ||
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement ||
      (event.target instanceof HTMLElement && event.target.isContentEditable)
    )
      return;
    if (
      this.rotateGesture ||
      this.draggingNote ||
      this.objectGesture ||
      this.lampGesture
    )
      return;
    if (reset) {
      if (event.repeat) return;
      const target = this.currentRotateTarget();
      if (!target) return;
      event.preventDefault();
      this.resetRotation(target);
      return;
    }
    const target = this.focusTarget;
    if (!target || !this.targetExists(target)) return;
    event.preventDefault();
    const step =
      THREE.MathUtils.degToRad(event.shiftKey ? 1 : 15) *
      (event.key === "ArrowLeft" ? 1 : -1);
    const obj = this.targetObject(target);
    this.setTargetQuaternion(
      target,
      new THREE.Quaternion()
        .setFromAxisAngle(YAW_AXIS, step)
        .multiply(obj.quaternion),
    );
    this.commitRotation(target);
  };

  private rotateAnchor(target: RotateTarget) {
    if (target.kind === "paper") return new THREE.Vector3(1.48, 0.2, 0);
    switch (target.id as DeskObject) {
      case "folder":
        return new THREE.Vector3(1.3, 0.28, 0);
      case "trash":
        return new THREE.Vector3(0.94, 0.55, 0);
      case "lamp":
        return new THREE.Vector3(0.92, 0.3, 0);
      case "stationery":
        return new THREE.Vector3(1.35, 0.24, 0);
    }
  }

  private projectRotateHandle(target: RotateTarget) {
    const obj = this.targetObject(target);
    const world = this.rotateAnchor(target)
      .applyQuaternion(obj.quaternion)
      .add(obj.position);
    const projected = this.projected.copy(world).project(this.camera);
    const depth = -this.projectedTarget
      .copy(world)
      .applyMatrix4(this.camera.matrixWorldInverse).z;
    this.rotateHandle.style.left =
      ((projected.x + 1) * this.width) / 2 + "px";
    this.rotateHandle.style.top =
      ((1 - projected.y) * this.height) / 2 + "px";
    this.rotateHandle.style.zIndex = String(
      Math.round(10000 - depth * 100) + 30,
    );
  }

  private finishRotate(cancel: boolean) {
    const gesture = this.rotateGesture;
    if (!gesture) return;
    this.rotateGesture = null;
    if (this.rotateHandle.hasPointerCapture(gesture.pointerId))
      this.rotateHandle.releasePointerCapture(gesture.pointerId);
    if (cancel && gesture.moved)
      this.setTargetQuaternion(gesture.target, gesture.startQuaternion);
    else if (!cancel && gesture.moved) this.commitRotation(gesture.target);
    this.options.onObjectDragChange(false);
  }

  setTheme(theme: Theme): void {
    if (this.disposed || this.appliedTheme === theme) return;
    let texture = this.textures.get(theme);
    if (!texture) {
      texture = this.makeWoodTexture(theme);
      this.fitGrain(texture);
      this.textures.set(theme, texture);
    }
    this.topMaterial.map = texture;
    this.topMaterial.bumpMap = texture;
    this.topMaterial.color.setHex(0xffffff);
    this.topMaterial.needsUpdate = true;
    this.host.dataset.deskTheme = theme;
    this.appliedTheme = theme;
    this.requestRender();
  }
  setLighting(lighting: DeskLighting): void {
    if (this.disposed) return;
    this.lighting = {
      roomOn: lighting.roomOn,
      lampOn: lighting.lampOn,
      // Orientation belongs to direct manipulation, not to the app's light switches.
    };
    this.applyLighting();
    this.requestRender();
  }

  getDropTarget(clientX: number, clientY: number): Container | null {
    if (this.disposed) return null;
    const rect = this.host.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this.cursor.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.cursor, this.camera);
    for (const location of ["trash", "folder"] as const) {
      if (
        !this.props.get(location)!.visible ||
        this.physics?.isTipped(location)
      )
        continue;
      const obj = this.props.get(location)!;
      this.targetPlane.constant = -(
        obj.position.y + (location === "trash" ? 1.55 : 0.2)
      );
      if (
        !this.raycaster.ray.intersectPlane(this.targetPlane, this.intersection)
      )
        continue;
      obj.worldToLocal(this.intersection);
      const { x, z } = this.intersection;
      if (
        location === "trash"
          ? x * x + z * z < 1.18 ** 2
          : Math.abs(x) < 1.5 && Math.abs(z) < 1.8
      )
        return location;
    }
    return null;
  }

  setDropHighlight(location: Container | null): void {
    if (this.disposed || this.activeHighlight === location) return;
    this.activeHighlight = location;
    for (const [target, mesh] of this.highlightMeshes)
      mesh.visible = target === location;
    for (const [target, button] of this.buttons)
      button.classList.toggle("desk-drop-active", target === location);
    for (const [id, paper] of this.papers)
      paper.setCrumpled(id === this.draggingNote && location === "trash");
    this.objectGesture?.peel?.setCrumpled(location === "trash");
    this.requestRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.observer.disconnect();
    this.finishRotate(true);
    this.finishObjectDrag(true);
    this.finishLampDrag(true);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.renderer.domElement.removeEventListener(
      "webglcontextlost",
      this.onContextLost,
    );
    for (const [id, paper] of this.papers) this.removePaper(id, paper);
    this.listeners.abort();
    this.physics?.dispose();

    this.scene.environment?.dispose();
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>([this.topMaterial]);
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        geometries.add(object.geometry);
        for (const material of Array.isArray(object.material)
          ? object.material
          : [object.material])
          materials.add(material);
      }
      if (
        object instanceof THREE.DirectionalLight ||
        object instanceof THREE.SpotLight
      )
        object.shadow.dispose();
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    for (const texture of this.textures.values()) texture.dispose();
    this.scene.clear();

    this.renderer.dispose();
    this.renderer.domElement.remove();

    this.labels.remove();
    this.buttons.clear();
    this.actionButtons.clear();
    this.props.clear();
    this.host.classList.remove("desk-scene");
    delete this.host.dataset.deskTheme;
  }

  private configureObjectButton(
    button: HTMLButtonElement,
    object: DeskObject,
    onClick: () => void,
  ): void {
    button.setAttribute("aria-description", button.title);
    button.addEventListener("click", (event) => {
      if (this.objectGesture || this.lampGesture) return;
      if (object === "trash" && this.physics?.isTipped(object)) {
        if (event.detail >= 2 || event.detail === 0) {
          this.physics.upright(object);
          this.dirty = true;
          this.requestRender();
        }
        return;
      }
      onClick();
    });
    button.addEventListener("pointerdown", (event) => {
      if (
        event.button !== 0 ||
        !this.layoutReady ||
        this.draggingNote ||
        this.objectGesture ||
        this.lampGesture
      )
        return;
      const group = this.objectGroup(object);
      this.objectPlane.constant = -(
        group.position.y + (object === "stationery" ? 0.32 : 0)
      );
      if (!this.intersectObjectPlane(event)) return;

      button.focus({ preventScroll: true });
      button.setPointerCapture(event.pointerId);
      this.objectGesture = {
        object,
        button,
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        peel:
          object === "stationery" &&
          !event.shiftKey &&
          group.worldToLocal(this.intersection.clone()).x < 1.02
            ? new Peel(group, this.intersection)
            : undefined,
        offsetX: group.position.x - this.intersection.x,
        offsetZ: group.position.z - this.intersection.z,
        moved: false,
      };
      this.options.onObjectDragChange(true);
    });
    button.addEventListener("pointermove", (event) => {
      if (this.objectGesture?.pointerId === event.pointerId)
        this.moveObject(event);
    });
    button.addEventListener("pointerup", (event) => {
      if (this.objectGesture?.pointerId !== event.pointerId) return;
      this.moveObject(event);
      this.finishObjectDrag(false);
    });
    for (const type of ["pointercancel", "lostpointercapture"] as const) {
      button.addEventListener(type, (event) => {
        if (this.objectGesture?.pointerId === event.pointerId)
          this.finishObjectDrag(true);
      });
    }
  }

  private intersectObjectPlane(event: PointerEvent): boolean {
    const rect = this.host.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    this.cursor.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.cursor, this.camera);
    return (
      this.raycaster.ray.intersectPlane(this.objectPlane, this.intersection) !==
      null
    );
  }

  private moveObject(event: PointerEvent): void {
    const gesture = this.objectGesture!;
    if (
      !gesture.moved &&
      Math.hypot(
        event.clientX - gesture.clientX,
        event.clientY - gesture.clientY,
      ) < 5
    )
      return;
    if (!this.intersectObjectPlane(event)) return;
    gesture.moved = true;
    gesture.button.classList.add("is-dragging");
    if (gesture.peel) gesture.button.blur();
    this.suppressClick = true;
    if (gesture.peel) {
      if (!gesture.peel.sheet.parent) this.scene.add(gesture.peel.sheet);
      gesture.peel.move(this.intersection);
      const target = this.getDropTarget(event.clientX, event.clientY);
      this.setDropHighlight(target);
      this.requestRender();
      return;
    }
    this.physics?.drag(
      gesture.object,
      this.intersection.x + gesture.offsetX,
      this.intersection.z + gesture.offsetZ,
    );
    this.requestRender();
  }

  private finishObjectDrag(cancel: boolean): void {
    const gesture = this.objectGesture;
    if (!gesture) return;
    const overTrash = !cancel && this.activeHighlight === "trash";
    this.setDropHighlight(null);
    this.objectGesture = null;
    gesture.button.classList.remove("is-dragging");
    if (gesture.button.hasPointerCapture(gesture.pointerId))
      gesture.button.releasePointerCapture(gesture.pointerId);
    if (gesture.peel) {
      const position =
        cancel || overTrash
          ? null
          : gesture.peel.drop(this.deskWidth, this.deskDepth);
      if (position) {
        const peel = gesture.peel;
        const wrinkle = peel.wrinkledAmount();
        void this.options
          .onPlaceBlank(position)
          .then((id) => {
            if (id && !this.disposed) {
              this.dropping.add(id);
              if (wrinkle > 0) this.pendingWrinkles.set(id, wrinkle);
            }
          })
          .finally(() => {
            peel.dispose();
            this.requestRender();
          });
      } else gesture.peel.dispose();
      this.requestRender();
    } else if (gesture.moved) {
      if (cancel) this.physics?.cancel();
      else {
        this.physics?.release(gesture.object);
        this.dirty = true;
      }
      this.requestRender();
    }
    this.options.onObjectDragChange(false);
  }

  private moveLampHead(event: PointerEvent): void {
    const gesture = this.lampGesture!;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
    gesture.moved = true;
    this.suppressClick = true;
    this.lampHandle.classList.add("is-dragging");
    this.aimLampInScreenSpace(this.lampAimStart, dx, dy);
    this.applyLighting();
    this.requestRender();
  }

  private aimLampInScreenSpace(
    direction: THREE.Vector3,
    dx: number,
    dy: number,
  ): void {
    // Move a virtual aim point along the camera's right/down axes, not Euler angles.
    // Normalizing its direction preserves the drag direction at every lamp heading.
    this.lightSample
      .copy(direction)
      .addScaledVector(this.lampAimRight, dx)
      .addScaledVector(this.lampAimDown, dy);
    this.lightSample.applyQuaternion(this.lamp.quaternion.clone().invert());
    if (this.lightSample.lengthSq() < 1e-8) return;
    this.lampAzimuth = THREE.MathUtils.radToDeg(
      Math.atan2(this.lightSample.x, this.lightSample.z),
    );
    this.lampTilt = THREE.MathUtils.radToDeg(
      Math.atan2(
        -this.lightSample.y,
        Math.hypot(this.lightSample.x, this.lightSample.z),
      ),
    );
  }

  private endLampDrag(event: PointerEvent, cancel: boolean): void {
    if (this.lampGesture?.pointerId !== event.pointerId) return;
    if (!cancel) this.moveLampHead(event);
    this.finishLampDrag(cancel);
  }

  private finishLampDrag(cancel: boolean): void {
    const gesture = this.lampGesture;
    if (!gesture) return;
    this.lampGesture = null;
    this.lampHandle.classList.remove("is-dragging");
    if (this.lampHandle.hasPointerCapture(gesture.pointerId))
      this.lampHandle.releasePointerCapture(gesture.pointerId);
    if (cancel && gesture.moved) {
      this.lampAzimuth = gesture.azimuth;
      this.lampTilt = gesture.tilt;
      this.applyLighting();
      this.requestRender();
    }

    this.options.onObjectDragChange(false);
  }

  private objectGroup(object: DeskObject): THREE.Group {
    if (object === "lamp") return this.lamp;
    if (object === "stationery") return this.stationery;
    return this.props.get(object)!;
  }

  private peekMaterials = new Map<THREE.Material, [boolean, number, boolean]>();
  private hidePeek = () => {
    for (const [mat, [transparent, opacity, depthWrite]] of this
      .peekMaterials) {
      Object.assign(mat, {
        transparent,
        opacity,
        depthWrite,
        needsUpdate: true,
      });
    }
    this.peekMaterials.clear();
    this.requestRender();
  };
  private peek = (e: KeyboardEvent) => {
    if (e.code !== "KeyV") return;
    if (e.type === "keyup") return this.hidePeek();
    if (
      e.repeat ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      document.querySelector('[role="dialog"]') ||
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement
    )
      return;
    for (const id of DESK_OBJECTS)
      this.objectGroup(id).traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return;
        for (const mat of [child.material].flat()) {
          if (this.peekMaterials.has(mat)) continue;
          this.peekMaterials.set(mat, [
            mat.transparent,
            mat.opacity,
            mat.depthWrite,
          ]);
          Object.assign(mat, {
            transparent: true,
            opacity: 0.14,
            depthWrite: false,
            needsUpdate: true,
          });
        }
      });
    this.requestRender();
  };
  private button(id: DeskObject) {
    if (id === "lamp" || id === "stationery")
      return this.actionButtons.get(id === "lamp" ? "lamp" : "create")!;
    return this.buttons.get(id)!;
  }
  // DOM hit areas preserve keyboard and pointer capture. Resolve intersections
  // against the visible meshes first, including when V is held.
  private routeHit = (event: Event) => {
    if(!event.isTrusted||!(event instanceof MouseEvent))return;
    if (
      event.target instanceof Element &&
      event.target.closest(".desk-rotate-handle")
    )
      return;
    if (event.type === "pointerdown") this.suppressClick = false;
    else {
      // Keyboard activation has no pointer coordinates.
      if (event.detail === 0) return;
      if (this.suppressClick) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    if (!this.screenPoint(event.clientX, event.clientY)) return;
    const roots = [...this.bodies.values()].filter((obj) => obj.visible);
    const hit = this.raycaster.intersectObjects(roots, true)[0];
    let target: HTMLElement | undefined;
    if (hit) {
      let obj = hit.object;
      let head = false;
      while (obj.parent && obj.parent !== this.scene) {
        if (obj === this.lampHead) head = true;
        obj = obj.parent;
      }
      for (const [id, body] of this.bodies)
        if (body === obj) {
          target = head
            ? this.lampHandle
            : (this.papers.get(id)?.element.querySelector("article") ??
              this.button(id as DeskObject));
          break;
        }
    }
    // The pencil is narrower than a fingertip. Allow its adjacent gap,
    // but never intercept another visible object or note.
    if (
      !hit &&
      this.stationery.visible &&
      event.target === this.button("stationery")
    ) {
      const point = this.stationery.worldToLocal(this.intersection.clone());
      if (point.x >= 1.02 && point.x <= 1.65 && Math.abs(point.z) < 1.45)
        return;
    }
    if (target?.contains(event.target as Node)) return;
    event.stopPropagation();
    if (!target) return;
    const init = {
      bubbles: true,
      cancelable: true,
      clientX: event.clientX,
      clientY: event.clientY,
      button: event.button,
      detail: event.detail,
    };
    target.dispatchEvent(
      event instanceof PointerEvent
        ? new PointerEvent(event.type, {
            ...init,
            pointerId: event.pointerId,
            pointerType: event.pointerType,
          })
        : new MouseEvent(event.type, init),
    );
  };

  private resize() {
    this.finishRotate(true);
    this.finishObjectDrag(true);
    this.finishLampDrag(true);
    this.width = Math.max(this.host.clientWidth, 1);
    this.height = Math.max(this.host.clientHeight, 1);
    const aspect = this.width / this.height;
    const halfHeight = Math.max(6.4,6.8/aspect,Math.min(10,11.3/aspect));
    this.camera.top = halfHeight;
    this.camera.bottom = -halfHeight;
    this.camera.left = -halfHeight * aspect;
    this.camera.right = halfHeight * aspect;
    this.camera.updateProjectionMatrix();
    // Project the entire viewport onto y=0, including the foreshortened
    // depth. Keep a narrow margin for the raised silhouettes at the back.
    const width=2*this.camera.right;
    const depth=2*halfHeight/Math.abs(this.camera.getWorldDirection(this.projected).y);
    this.table.scale.set(width+.2,1,depth+.2);
    this.deskWidth=width-.24;
    this.deskDepth=depth-1.05;
    this.physics?.resize(this.deskWidth,this.deskDepth);
    for(const texture of this.textures.values())this.fitGrain(texture);
    const radius=Math.max(14,Math.hypot(width,depth)*.52);
    const shadow=this.roomSun.shadow.camera;
    Object.assign(shadow,{left:-radius,right:radius,top:radius,bottom:-radius});
    shadow.updateProjectionMatrix();
    const aimScale = halfHeight / (this.height * 3);
    this.lampAimRight
      .setFromMatrixColumn(this.camera.matrixWorld, 0)
      .multiplyScalar(aimScale);
    this.lampAimDown
      .setFromMatrixColumn(this.camera.matrixWorld, 1)
      .multiplyScalar(-aimScale);
    this.renderer.setSize(this.width, this.height);
    this.requestRender();
  }
  private projectButton(
    button: HTMLElement,
    anchor: THREE.Vector3,
    width: number,
    height: number,
    paper = false,
  ) {
    const projected = this.projected.copy(anchor).project(this.camera);
    const depth = -this.projectedTarget
      .copy(anchor)
      .applyMatrix4(this.camera.matrixWorldInverse).z;
    const pixels = this.height / (this.camera.top - this.camera.bottom);
    button.style.left = ((projected.x + 1) * this.width) / 2 + "px";
    button.style.top = ((1 - projected.y) * this.height) / 2 + "px";
    if (paper)
      button.style.transform =
        "translate(-50%,-50%) scale(" + pixels / 100 + ")";
    else {
      button.style.width = Math.max(44, width * pixels) + "px";
      button.style.height = Math.max(44, height * pixels) + "px";
    }
    button.style.zIndex = String(Math.round(10000 - depth * 100));
  }

  private requestRender() {
    if (this.disposed || this.frame !== null) return;
    this.frame = requestAnimationFrame((now) => {
      this.frame = null;
      if (this.disposed) return;
      const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      let moving = this.physics?.step(dt) ?? false;
      for (const [id, paper] of this.papers) {
        // Notes on the desk must always stay opaque and rendered, including
        // while another note is open in the editor.
        if (!paper.object.visible) paper.object.visible = true;
        paper.material.visible = true;
        paper.object.castShadow = true;
        const held = this.draggingNote === id;
        if (
          paper.flex(
            Math.min(dt, 0.035),
            held,
            held ? this.physics!.pressure(id) : undefined,
          )
        )
          moving = true;
        paper.element.style.visibility = paper.object.visible
          ? "visible"
          : "hidden";
        this.projectButton(
          paper.element,
          paper.object.position,
          3.2,
          2.7,
          true,
        );
      }
      if (
        this.objectGesture?.peel?.update(Math.min(dt, 0.035))
      )
        moving = true;
      if (moving) this.requestRender();
      else if (this.dirty && !this.draggingNote && !this.objectGesture)
        this.persist();
      this.applyLighting();

      for (const id of DESK_OBJECTS) {
        const obj = this.objectGroup(id),
          button = this.button(id);
        button.style.visibility = obj.visible ? "visible" : "hidden";
        if (id === "folder" || id === "trash") {
          const highlight = this.highlightMeshes.get(id)!;
          highlight.position.set(obj.position.x, 0.025, obj.position.z);
          highlight.rotation.y = obj.rotation.y;
        }
        if (id === "trash") {
          const tipped = this.physics?.isTipped(id);
          button.title = tipped
            ? "雙擊扶正垃圾桶"
            : "垃圾桶：點擊開啟，拖曳移動";
          button.setAttribute(
            "aria-label",
            tipped ? "扶正垃圾桶" : "開啟垃圾桶，查看暫存的紙條",
          );
        }
        const anchor = obj.localToWorld(
          new THREE.Vector3(0, id === "trash" ? 1.18 : 0.14, 0),
        );
        const [w, h] = {
          folder: [3, 3.15],
          trash: [2.2, 2.6],
          lamp: [1.95, 1.65],
          stationery: [3, 2.15],
        }[id];
        this.projectButton(button, anchor, w, h);
      }
      this.lampHandle.style.visibility = this.lamp.visible
        ? "visible"
        : "hidden";
      this.projectButton(
        this.lampHandle,
        this.lampPivot.clone().addScaledVector(this.lampDirection, 0.35),
        1.6,
        1.6,
      );
      const rotateTarget = this.currentRotateTarget();
      if (rotateTarget) {
        this.projectRotateHandle(rotateTarget);
        this.rotateHandle.hidden = false;
        this.rotateHandle.classList.add("is-visible");
        this.rotateHandle.setAttribute(
          "aria-label",
          rotateTarget.kind === "paper" ? "旋轉紙條" : "旋轉桌上物件",
        );
      } else {
        this.rotateHandle.hidden = true;
        this.rotateHandle.classList.remove("is-visible");
      }
      this.renderer.render(this.scene, this.camera);
    });
  }

  private applyLighting(): void {
    const { roomOn, lampOn } = this.lighting;
    this.roomAmbient.intensity = roomOn
      ? 0.7
      : lampOn && this.lamp.visible
        ? 0.12
        : 0;
    this.roomSun.intensity = roomOn ? 1.85 : 0;
    this.roomFill.intensity = roomOn ? 0.26 : 0;
    this.scene.environmentIntensity = roomOn
      ? 0.42
      : lampOn && this.lamp.visible
        ? 0.18
        : 0;
    this.bulb.intensity = lampOn && this.lamp.visible ? 130 : 0;
    this.diffuserMaterial.emissiveIntensity = lampOn ? 1.5 : 0;
    const heading = THREE.MathUtils.degToRad(this.lampAzimuth);
    const pitch = THREE.MathUtils.degToRad(this.lampTilt);
    this.lampDirection.set(
      Math.sin(heading) * Math.cos(pitch),
      -Math.sin(pitch),
      Math.cos(heading) * Math.cos(pitch),
    );
    this.lampHead.quaternion.setFromUnitVectors(
      this.downward,
      this.lampDirection,
    );
    this.lampDirection.applyQuaternion(this.lamp.quaternion);
    this.lamp.updateMatrixWorld(true);
    this.lampHead.getWorldPosition(this.lampPivot);
    // The emitter starts beyond the open shade/diffuser: the lamp cannot shadow its own beam.
    this.bulb.position
      .copy(this.lampPivot)
      .addScaledVector(this.lampDirection, 0.7);
    this.bulb.target.position
      .copy(this.bulb.position)
      .addScaledVector(this.lampDirection, 20);
    this.actionButtons
      .get("lamp")
      ?.setAttribute("aria-pressed", String(lampOn));
    this.updateBounce();
  }

  private readonly woodBounce = new THREE.PointLight(0xffae6b, 0, 8, 2);

  // Approximate one diffuse bounce from the spot's footprint on the desktop.
  private updateBounce(): void {
    const bounce = this.woodBounce;
    bounce.intensity = 0;
    const down = -this.lampDirection.y;
    if (down <= 0 || this.bulb.position.y <= 0) return;
    const distance = this.bulb.position.y / down;
    bounce.position
      .copy(this.bulb.position)
      .addScaledVector(this.lampDirection, distance);
    const edge = Math.min(
      this.deskWidth/2 - Math.abs(bounce.position.x),
      this.deskDepth/2 - Math.abs(bounce.position.z),
    );
    bounce.position.y = -0.9;
    bounce.intensity =
      ((0.13 * this.bulb.intensity * down) / (distance * distance + 1)) *
      THREE.MathUtils.smoothstep(edge, -1, 1);
  }

  private buildLighting(): void {
    const sun = this.roomSun;
    sun.position.set(-14, 19, -9);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, {
      left: -14,
      right: 14,
      top: 14,
      bottom: -14,
      near: 0.5,
      far: 48,
    });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.normalBias = 0.012;
    sun.shadow.bias = -0.00008;
    sun.shadow.radius = 2;
    this.roomFill.position.set(6, 7, 10);
    this.roomFill.color.setHex(0xd4e4ff);
    this.roomAmbient.groundColor.setHex(0xaa724c);
    this.bulb.castShadow = true;
    this.bulb.shadow.mapSize.set(2048, 2048);
    this.bulb.shadow.camera.near = 0.08;
    this.bulb.shadow.normalBias = 0.008;
    this.bulb.shadow.bias = -0.000014;
    this.bulb.shadow.radius = 1.3;
    this.scene.add(
      this.roomAmbient,
      sun,
      this.roomFill,
      this.bulb,
      this.bulb.target,
      this.woodBounce,
    );

    // A cool window and a warm wall give polished fittings distinct reflections.
    const sky = this.surface(512, 256);
    const gradient = sky.createLinearGradient(0, 0, 0, 256);
    gradient.addColorStop(0, "#f3ede4");
    gradient.addColorStop(0.43, "#978f81");
    gradient.addColorStop(0.51, "#3d362d");
    gradient.addColorStop(1, "#bc875c");
    sky.fillStyle = gradient;
    sky.fillRect(0, 0, 512, 256);
    sky.fillStyle = "#f6fbff";
    for (let i = 0; i < 3; i++) sky.fillRect(288 + 22 * i, 46, 20, 78);
    sky.fillStyle = "#fff1cb";
    sky.fillRect(57, 78, 16, 50);
    const environment = new THREE.CanvasTexture(sky.canvas);
    environment.mapping = THREE.EquirectangularReflectionMapping;
    environment.colorSpace = THREE.SRGBColorSpace;
    this.scene.environment = environment;
  }

  private surface(width: number, height: number) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("無法建立桌面材質");
    return context;
  }

  private place(
    parent: THREE.Object3D,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
  ) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }

  private ring(
    parent: THREE.Object3D,
    material: THREE.Material,
    radius: number,
    thickness: number,
    y: number,
  ) {
    const mesh = this.place(
      parent,
      new THREE.TorusGeometry(radius, thickness, 10, 64),
      material,
      0,
      y,
    );
    mesh.rotation.x = Math.PI / 2;
  }

  private turned(
    parent: THREE.Object3D,
    material: THREE.Material,
    profile: [number, number][],
  ) {
    const points = profile.map(([radius, y]) => new THREE.Vector2(radius, y));
    return this.place(parent, new THREE.LatheGeometry(points, 64), material);
  }

  // Fine paper fibres and machined striations break up specular highlights.
  private finish(color: number, roughness: number, metalness = 0) {
    const ctx = this.surface(256, 256);
    const random = this.grainRandom(color);
    ctx.fillStyle = "#ddd";
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 3600; i++) {
      const x = random() * 256,
        y = random() * 256;
      ctx.strokeStyle = random() > 0.5 ? "#ffffff63" : "#421e0a30";
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(
        x + random() * (metalness ? 64 : 5),
        y + (metalness ? 0 : random() * 8 - 4),
      );
      ctx.stroke();
    }
    const texture = new THREE.CanvasTexture(ctx.canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    const material = new THREE.MeshStandardMaterial({
      color,
      roughness,
      metalness,
      map: texture,
      bumpMap: texture,
      bumpScale: 0.012,
    });
    material.addEventListener("dispose", () => texture.dispose());
    return material;
  }

  private buildTable(): void {
    this.table.receiveShadow=true;
    this.topMaterial.roughness=.56;
    this.topMaterial.bumpScale=.012;
    this.scene.add(this.table);
  }
  private fitGrain(texture:THREE.CanvasTexture){
    texture.wrapS=texture.wrapT=THREE.MirroredRepeatWrapping;
    texture.repeat.set(this.table.scale.x/22,this.table.scale.z/13);
    texture.offset.set((1-texture.repeat.x)/2,(1-texture.repeat.y)/2);
  }

  private buildFolder(): void {
    const group = new THREE.Group();
    this.scene.add(group);
    this.props.set("folder", group);
    const cover = this.finish(0x8d9b6a, 0.9);
    const spine = this.finish(0x66724d, 0.93);
    const stock = this.finish(0xfaf2df, 0.97);
    const board = (w: number, d: number, h: number) =>
      new RoundedBoxGeometry(w, h, d, 2, h * 0.46);
    this.place(group, board(2.95, 3.55, 0.036), spine, 0, 0.018);
    this.place(group, board(1.09, 0.4, 0.034), spine, -0.75, 0.017, -1.885);
    this.place(group, board(0.83, 0.15, 0.006), stock, -0.75, 0.037, -1.94);
    for (let i = 0; i < 5; i++) {
      const page = this.place(
        group,
        board(2.79, 3.37, 0.022),
        stock,
        0.014 * i,
        0.047 + i * 0.022,
        -0.055 + i * 0.012,
      );
      page.rotation.y = (i - 2) * 0.012;
    }
    this.place(group, board(2.95, 3.28, 0.044), cover, 0, 0.168, 0.135);
    this.place(group, board(2.95, 0.065, 0.19), spine, 0, 0.095, 1.743);
    this.place(group, board(2.83, 0.021, 0.004), spine, 0, 0.192, 1.6);
    const label = this.place(
      group,
      board(1.32, 0.49, 0.008),
      stock,
      -0.49,
      0.194,
      -0.86,
    );
    label.rotation.y = -0.018;
    for (const z of [-0.06, 0.06])
      this.place(label, board(1.12, 0.009, 0.002), spine, 0, 0.005, z);
    const wear = new THREE.MeshStandardMaterial({
      color: 0xc6bb91,
      roughness: 0.98,
    });
    for (const [x, length] of [
      [-1.27, 0.26],
      [-0.92, 0.12],
      [0.68, 0.24],
      [1.19, 0.47],
    ])
      this.place(group, board(length, 0.016, 0.007), wear, x, 0.184, -1.494);
    this.addHighlight("folder", 3.35, 4.12, -8, -2);
  }

  private buildWastebasket(): void {
    const group = new THREE.Group();
    this.scene.add(group);
    this.props.set("trash", group);
    const metal = this.finish(0xb0b5ab, 0.31, 0.74);
    const dark = this.finish(0x555e59, 0.5, 0.46);
    this.place(
      group,
      new THREE.CylinderGeometry(0.77, 0.735, 0.135, 64),
      dark,
      0,
      0.0675,
    );
    this.ring(group, metal, 0.765, 0.034, 0.135);
    this.ring(group, metal, 1, 0.06, 1.62);
    this.ring(group, dark, 0.99, 0.024, 1.545);
    // A perforated metal sleeve shares its diamond cutouts with both shadow passes.
    const mask = this.surface(128, 128);
    mask.fillStyle = "black";
    mask.fillRect(0, 0, 128, 128);
    mask.strokeStyle = "white";
    mask.lineWidth = 15;
    mask.beginPath();
    mask.moveTo(0, 0);
    mask.lineTo(128, 128);
    mask.moveTo(128, 0);
    mask.lineTo(0, 128);
    mask.stroke();
    const mesh = this.finish(0x858d85, 0.4, 0.63);
    const texture = new THREE.CanvasTexture(mask.canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(22, 6);
    texture.anisotropy = 4;
    mesh.alphaMap = texture;
    mesh.alphaTest = 0.41;
    mesh.side = THREE.DoubleSide;
    mesh.addEventListener("dispose", () => texture.dispose());
    this.place(
      group,
      new THREE.CylinderGeometry(1, 0.765, 1.5, 64, 1, true),
      mesh,
      0,
      0.87,
    );
    this.addHighlight("trash", 2.65, 2.65, 8.05, 3.15);
  }

  private buildLamp(): void {
    const group = this.lamp;
    this.scene.add(group);
    const brass = this.finish(0xe1ab62, 0.3, 0.76);
    const enamel = this.finish(0x345f59, 0.27, 0.28);
    this.turned(group, enamel, [
      [0, 0],
      [0.89, 0],
      [0.94, 0.035],
      [0.95, 0.09],
      [0.934, 0.15],
      [0.87, 0.19],
      [0.51, 0.21],
      [0.24, 0.22],
      [0, 0.22],
    ]);
    this.ring(group, brass, 0.943, 0.014, 0.073);
    this.place(
      group,
      new THREE.CylinderGeometry(0.155, 0.24, 0.17, 40),
      brass,
      0,
      0.277,
    );
    this.place(
      group,
      new THREE.CylinderGeometry(0.093, 0.093, 0.08, 28),
      brass,
      0.46,
      0.242,
      0.34,
    );
    const elbow = new THREE.Vector3(0.15, 2.35, 0);
    const pivot = new THREE.Vector3(-0.9, 3.45, 0.45);
    this.addRod(group, new THREE.Vector3(0, 0.22, 0), elbow, 0.075, brass, 20);
    this.addRod(group, elbow, pivot, 0.075, brass, 20);
    for (const anchor of [elbow, pivot]) {
      this.place(
        group,
        new THREE.SphereGeometry(0.143, 24, 16),
        enamel,
      ).position.copy(anchor);
      this.place(
        group,
        new THREE.CylinderGeometry(0.082, 0.082, 0.29, 24),
        brass,
        anchor.x,
        anchor.y,
        anchor.z,
      ).rotation.x = Math.PI / 2;
    }
    const head = this.lampHead;
    head.position.copy(pivot);
    group.add(head);
    this.place(
      head,
      new THREE.CylinderGeometry(0.157, 0.205, 0.22, 32),
      brass,
      0,
      0.04,
    );
    this.turned(head, enamel, [
      [0.77, -0.62],
      [0.76, -0.56],
      [0.64, -0.33],
      [0.49, -0.15],
      [0.36, -0.054],
      [0.25, -0.018],
      [0.19, -0.014],
      [0, -0.014],
    ]);
    this.ring(head, brass, 0.755, 0.024, -0.614);
    const diffuser = this.place(
      head,
      new THREE.CircleGeometry(0.746, 64),
      this.diffuserMaterial,
      0,
      -0.617,
    );
    diffuser.rotation.x = Math.PI / 2;
    diffuser.castShadow = diffuser.receiveShadow = false;
  }

  private buildStationery(): void {
    this.scene.add(this.stationery);
    const stock = this.finish(0xd6a24b, 0.91);
    const sheet = this.finish(0xffdf82, 0.96);
    this.place(
      this.stationery,
      new RoundedBoxGeometry(2.45, 0.23, 2, 2, 0.023),
      stock,
      -0.25,
      0.115,
    );
    for (let i = 0; i < 5; i++) {
      const page = this.place(
        this.stationery,
        new RoundedBoxGeometry(2.45, 0.018, 2, 1, 0.008),
        sheet,
        -0.25 + i * 0.008,
        0.239 + i * 0.018,
        -i * 0.007,
      );
      page.rotation.y = (i - 2) * 0.012;
    }
    const pencil = new THREE.Group();
    pencil.position.set(1.28, 0.08, 0);
    pencil.rotation.y = -0.13;
    this.stationery.add(pencil);
    const paint = this.finish(0xcc6232, 0.43);
    const wood = this.finish(0xf0c492, 0.86);
    const graphite = this.finish(0x353735, 0.48);
    const aluminum = this.finish(0xbcb8af, 0.34, 0.73);
    const rubber = this.finish(0xc9786d, 0.92);
    const segment = (
      from: number,
      to: number,
      base: number,
      end: number,
      material: THREE.Material,
      sides = 24,
    ) => {
      this.place(
        pencil,
        new THREE.CylinderGeometry(end, base, to - from, sides),
        material,
        0,
        0,
        (from + to) / 2,
      ).rotation.x = Math.PI / 2;
    };
    segment(-1.275, -1.11, 0.076, 0.076, rubber);
    segment(-1.11, -0.965, 0.081, 0.081, aluminum);
    for (const z of [-1.09, -1.06, -0.99])
      segment(z, z + 0.012, 0.085, 0.085, aluminum);
    segment(-0.965, 0.965, 0.08, 0.08, paint, 6);
    segment(0.965, 1.21, 0.08, 0.016, wood, 6);
    segment(1.21, 1.275, 0.016, 0.004, graphite);
  }
  private addRod(
    parent: THREE.Object3D,
    start: THREE.Vector3,
    end: THREE.Vector3,
    radius: number,
    material: THREE.Material,
    sides = 10,
  ): void {
    const direction = end.clone().sub(start);
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, direction.length(), sides),
      material,
    );
    mesh.position.copy(start).add(end).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      direction.normalize(),
    );
    mesh.castShadow = true;
    parent.add(mesh);
  }

  private addHighlight(
    location: Container,
    width: number,
    depth: number,
    x: number,
    z: number,
  ): void {
    const shape = this.roundedShape(
      width,
      depth,
      location === "trash" ? 1.15 : 0.14,
    );
    const geometry = new THREE.ShapeGeometry(shape);
    geometry.rotateX(-Math.PI / 2);
    const material = new THREE.MeshBasicMaterial({
      color: 0xd3bc78,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, 0.02, z);
    mesh.visible = false;
    this.scene.add(mesh);
    this.highlightMeshes.set(location, mesh);
  }

  private roundedShape(
    width: number,
    height: number,
    radius: number,
  ): THREE.Shape {
    const x = -width / 2,
      y = -height / 2;
    const shape = new THREE.Shape();
    shape.moveTo(x + radius, y);
    shape.lineTo(x + width - radius, y);
    shape.quadraticCurveTo(x + width, y, x + width, y + radius);
    shape.lineTo(x + width, y + height - radius);
    shape.quadraticCurveTo(
      x + width,
      y + height,
      x + width - radius,
      y + height,
    );
    shape.lineTo(x + radius, y + height);
    shape.quadraticCurveTo(x, y + height, x, y + height - radius);
    shape.lineTo(x, y + radius);
    shape.quadraticCurveTo(x, y, x + radius, y);
    return shape;
  }

  private grainRandom(seed: number) {
    return () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  }

  private makeWoodTexture(theme: Theme): THREE.CanvasTexture {
    const width = 2048,
      height = 1280;
    const ctx = this.surface(width, height);
    const random = this.grainRandom(47021);
    const base =
      theme === "walnut"
        ? [116, 76, 54]
        : theme === "ivory"
          ? [220, 211, 188]
          : [176, 126, 84];
    const image = ctx.createImageData(width, height);
    // Multiple bands share a slowly bending growth pattern within each stave.
    const plankHeight = height / 8;
    for (let plank = 0; plank < 8; plank++) {
      const phase = random() * 14,
        tint = random() * 22 - 11,
        knot = random() * width;
      const grain = Float32Array.from(
        { length: 1024 },
        () => random() * 15 - 7.5,
      );
      for (let x = 0; x < width; x++) {
        const wave =
          6 * Math.sin(x / 253 + phase) + 1.3 * Math.sin(x / 75 + phase);
        const swell = 36 * Math.exp(-(((x - knot) / 289) ** 2));
        for (let row = 0; row < plankHeight; row++) {
          const y = plank * plankHeight + row;
          const v = row + wave + 25 + swell * Math.sin(row / 36 + phase);
          const ring = Math.sin(v * 0.46 + Math.sin(v * 0.19) * 2.4);
          const fibre = grain[Math.floor(v * 3) + 128];
          const seam = row === 0 ? -47 : row === 1 ? 12 : 0;
          const light =
            (tint +
              7 * ring +
              4 * Math.sin(v * 0.18) +
              fibre +
              random() * 13 -
              6.5 +
              seam) *
            (theme === "ivory" ? 0.57 : 1);
          const offset = (y * width + x) * 4;
          for (let c = 0; c < 3; c++) image.data[offset + c] = base[c] + light;
          image.data[offset + 3] = 255;
        }
      }
    }
    ctx.putImageData(image, 0, 0);
    for (let i = 0; i < 370; i++) {
      const x = random() * width,
        y = random() * height;
      ctx.strokeStyle = random() > 0.55 ? "#fff5cd35" : "#46270b30";
      ctx.lineWidth = 0.25 + random() * 0.7;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + random() * 48, y + (random() - 0.5) * 24);
      ctx.stroke();
    }
    const texture = new THREE.CanvasTexture(ctx.canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = Math.min(
      8,
      this.renderer.capabilities.getMaxAnisotropy(),
    );
    return texture;
  }
}
