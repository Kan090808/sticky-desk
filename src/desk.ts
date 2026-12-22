import * as THREE from "three";
import {
  CSS3DObject,
  CSS3DRenderer,
} from "three/addons/renderers/CSS3DRenderer.js";
import type {
  DeskLayout,
  DeskObject,
  DeskPosition,
  Note,
  Theme,
} from "./types";

type Container = "folder" | "trash";
const DESK_OBJECTS = ["folder", "trash", "lamp", "stationery"] as const;
type ObjectBounds = {
  left: number;
  right: number;
  back: number;
  front: number;
};
export interface DeskLighting {
  roomOn: boolean;
  lampOn: boolean;
}
type Options = {
  onOpenContainer: (location: Container) => void;
  onCreateNote: () => void;
  onToggleLamp: () => void;
  onMoveObject: (object: DeskObject, position: DeskPosition) => void;
  onObjectDragChange: (dragging: boolean) => void;
  onError?: (message: string) => void;
};
type Paper = {
  object: CSS3DObject;
  shadow: THREE.Mesh;
  element: HTMLElement;
  x: number;
  y: number;
  elevation: number;
};

const PAPER_WIDTH = 3.2;
const PAPER_HEIGHT = 2.7;
const PAPER_Y = 0.105;
const PAPER_THICKNESS = 0.001;
const PAPER_SPACING = 0.0015;
const PAPER_DRAG_LIFT = 0.14;
const PAPER_COLORS = {
  cream: 0xf3ead3,
  sage: 0xdde3ce,
  rose: 0xecd8ce,
  blue: 0xd9e3e2,
};

/** Fixed physical desktop. Coordinates describe paper centers, not their upper-left corners. */
export class DeskScene {
  private readonly scene = new THREE.Scene();
  private readonly domScene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(
    -12,
    12,
    8,
    -8,
    0.1,
    100,
  );
  private readonly renderer: THREE.WebGLRenderer;
  private readonly css = new CSS3DRenderer();
  private readonly labels = document.createElement("div");
  private readonly buttons = new Map<Container, HTMLButtonElement>();
  private readonly papers = new Map<string, Paper>();
  private draggingNote: string | null = null;
  private readonly paperGeometry = new THREE.BoxGeometry(
    PAPER_WIDTH,
    PAPER_HEIGHT,
    PAPER_THICKNESS,
  );
  private readonly paperMaterials = new Map<
    Note["color"],
    THREE.MeshStandardMaterial
  >();
  private readonly textures = new Map<Theme, THREE.CanvasTexture>();
  private readonly topMaterial = new THREE.MeshStandardMaterial({
    roughness: 0.78,
    metalness: 0,
    bumpScale: 0.025,
  });
  private readonly targets: Record<Container, THREE.Vector3> = {
    folder: new THREE.Vector3(-8.0, 0.2, -2.0),
    trash: new THREE.Vector3(8.05, 0.65, 3.15),
  };
  private readonly labelAnchors: Record<Container, THREE.Vector3> = {
    folder: new THREE.Vector3(-8.0, 0.4, 0.07),
    trash: new THREE.Vector3(8.05, 0.12, 4.56),
  };
  private readonly highlightMeshes = new Map<Container, THREE.Mesh>();
  private readonly workspace = { left: -4, right: 4, back: -3, front: 3 };
  private readonly props = new Map<Container, THREE.Group>();
  private readonly lamp = new THREE.Group();
  private readonly lampHead = new THREE.Group();
  private readonly lampHandle = document.createElement("button");
  private lampAzimuth = 0;
  private lampTilt = 35;
  private readonly layout: DeskLayout = {
    folder: { x: 0, y: 0 },
    trash: { x: 1, y: 1 },
    lamp: { x: 1, y: 0 },
    stationery: { x: 0, y: 1 },
  };
  private layoutReady = false;
  private pendingLayout: DeskLayout | null = null;
  private readonly objectBounds: Record<DeskObject, ObjectBounds> = {
    folder: { left: 0, right: 0, back: 0, front: 0 },
    trash: { left: 0, right: 0, back: 0, front: 0 },
    lamp: { left: 0, right: 0, back: 0, front: 0 },
    stationery: { left: 0, right: 0, back: 0, front: 0 },
  };
  private objectGesture: {
    object: DeskObject;
    button: HTMLButtonElement;
    pointerId: number;
    clientX: number;
    clientY: number;
    offsetX: number;
    offsetZ: number;
    originalX: number;
    originalY: number;
    moved: boolean;
  } | null = null;
  private suppressedClick: DeskObject | null = null;
  private lampGesture: {
    pointerId: number;
    x: number;
    y: number;
    azimuth: number;
    tilt: number;
    moved: boolean;
  } | null = null;
  private readonly stationery = new THREE.Group();
  private readonly stationeryBounds = new THREE.Box3();
  private readonly stationeryCenter = new THREE.Vector3();
  private readonly stationerySize = new THREE.Vector3();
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
  private readonly bulb = new THREE.SpotLight(0xffd099, 220, 60, 0.68, 0.7, 2);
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
    new THREE.BoxGeometry(1, 0.6, 1),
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
  private propScale = 0.7;
  private paperScale = 1;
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
    this.renderer.toneMappingExposure = 1.16;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.className = "desk-webgl";
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    this.renderer.domElement.addEventListener(
      "webglcontextlost",
      this.onContextLost,
    );
    this.css.domElement.className = "desk-css3d";
    this.labels.className = "desk-label-layer";
    this.host.append(
      this.renderer.domElement,
      this.css.domElement,
      this.labels,
    );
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
          ? "便利貼紙疊與筆：點擊新增便條紙，拖曳移動"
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
      if (event.button !== 0 || this.lampGesture || this.objectGesture) return;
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
    this.setTheme("oak");
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.resize();
  }

  syncNotes(notes: Note[], elements: Map<string, HTMLElement>): void {
    if (this.disposed) return;
    const live = new Set<string>();
    for (const note of notes) {
      if (note.location !== "desk") continue;
      const element = elements.get(note.id);
      if (!element) continue;
      live.add(note.id);
      let paper = this.papers.get(note.id);
      if (paper && paper.element !== element) {
        this.domScene.remove(paper.object);
        this.releasePaperElement(paper.element);
        element.classList.add("desk-note-surface");
        paper.element = element;
        paper.object = new CSS3DObject(element);
        this.domScene.add(paper.object);
      }
      if (!paper) {
        element.classList.add("desk-note-surface");
        const object = new CSS3DObject(element);
        object.scale.setScalar(0.01);
        const shadow = new THREE.Mesh(
          this.paperGeometry,
          this.getPaperMaterial(note.color),
        );
        shadow.castShadow = true;
        shadow.receiveShadow = true;
        this.domScene.add(object);
        this.scene.add(shadow);
        paper = { object, shadow, element, x: note.x, y: note.y, elevation: 0 };
        this.papers.set(note.id, paper);
      }
      // Keep unbounded transient drag coordinates; only the persistence layer clamps resting positions.
      paper.x = note.x;
      paper.y = note.y;
      paper.object.rotation.set(
        -Math.PI / 2,
        0,
        THREE.MathUtils.degToRad(note.rotation),
      );
      paper.shadow.quaternion.copy(paper.object.quaternion);
      paper.shadow.material = this.getPaperMaterial(note.color);
    }
    for (const [id, paper] of this.papers) {
      if (!live.has(id)) this.removePaper(id, paper);
    }
    this.stackPapers();
    this.requestRender();
  }

  setNoteInteraction(id: string | null, dragging = false): void {
    if (this.disposed) return;
    const paper = id === null ? undefined : this.papers.get(id);
    if (paper && id !== null) {
      // Map order is the scene's single stacking order; polling never resets it.
      this.papers.delete(id);
      this.papers.set(id, paper);
    }
    this.draggingNote = paper && dragging ? id : null;
    this.stackPapers();
    this.requestRender();
  }

  setTheme(theme: Theme): void {
    if (this.disposed || this.appliedTheme === theme) return;
    let texture = this.textures.get(theme);
    if (!texture) {
      texture = this.makeWoodTexture(theme);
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

  setLayout(layout: DeskLayout): void {
    if (this.disposed) return;
    if (this.objectGesture || this.lampGesture) {
      this.pendingLayout = layout;
      return;
    }
    const preserveDirection = this.layoutReady;
    let changed = false;
    for (const object of DESK_OBJECTS) {
      const current = this.layout[object];
      const next = layout[object];
      if (this.layoutReady && current.x === next.x && current.y === next.y)
        continue;
      current.x = next.x;
      current.y = next.y;
      this.positionObject(object, preserveDirection);
      changed = true;
    }
    this.layoutReady = true;
    if (changed) this.requestRender();
  }

  screenToDesk(
    clientX: number,
    clientY: number,
  ): { x: number; y: number } | null {
    if (this.disposed) return null;
    const rect = this.host.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this.cursor.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.cursor, this.camera);
    if (!this.raycaster.ray.intersectPlane(this.deskPlane, this.intersection))
      return null;
    return {
      x:
        (this.intersection.x - this.workspace.left) /
        (this.workspace.right - this.workspace.left),
      y:
        (this.intersection.z - this.workspace.back) /
        (this.workspace.front - this.workspace.back),
    };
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
    // Test world-space footprints rather than DOM hit testing: a dragged note cannot mask these targets.
    for (const location of ["trash", "folder"] as const) {
      const anchor = this.targets[location];
      this.targetPlane.constant = -anchor.y;
      if (
        !this.raycaster.ray.intersectPlane(this.targetPlane, this.intersection)
      )
        continue;
      const dx = this.intersection.x - anchor.x;
      const dz = this.intersection.z - anchor.z;
      if (
        location === "folder"
          ? Math.abs(dx) < 1.65 * this.propScale &&
            Math.abs(dz) < 2.0 * this.propScale
          : dx * dx + dz * dz < (1.55 * this.propScale) ** 2
      )
        return location;
    }
    // The visible labels are also valid drop targets, including their accessible hit padding.
    for (const [location, button] of this.buttons) {
      const bounds = button.getBoundingClientRect();
      if (
        clientX >= bounds.left &&
        clientX <= bounds.right &&
        clientY >= bounds.top &&
        clientY <= bounds.bottom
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
    this.requestRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.observer.disconnect();
    this.finishObjectDrag(true);
    this.finishLampDrag(true);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.renderer.domElement.removeEventListener(
      "webglcontextlost",
      this.onContextLost,
    );
    for (const [id, paper] of this.papers) this.removePaper(id, paper);
    const geometries = new Set<THREE.BufferGeometry>([this.paperGeometry]);
    const materials = new Set<THREE.Material>([
      this.topMaterial,
      ...this.paperMaterials.values(),
    ]);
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
    this.domScene.clear();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.css.domElement.remove();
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
    button.setAttribute("aria-description", "點擊操作，拖曳移動位置。");
    button.addEventListener("click", (event) => {
      if (this.objectGesture || this.lampGesture) return;
      if (event.detail !== 0 && this.suppressedClick === object) {
        this.suppressedClick = null;
        return;
      }
      onClick();
    });
    button.addEventListener("pointerdown", (event) => {
      if (
        event.button !== 0 ||
        !this.layoutReady ||
        this.objectGesture ||
        this.lampGesture
      )
        return;
      const group = this.objectGroup(object);
      this.objectPlane.constant = -group.position.y;
      if (!this.intersectObjectPlane(event)) return;
      this.suppressedClick = null;
      button.focus({ preventScroll: true });
      button.setPointerCapture(event.pointerId);
      this.objectGesture = {
        object,
        button,
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        offsetX: group.position.x - this.intersection.x,
        offsetZ: group.position.z - this.intersection.z,
        originalX: this.layout[object].x,
        originalY: this.layout[object].y,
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
    this.suppressedClick = gesture.object;
    const bounds = this.objectBounds[gesture.object];
    const position = this.layout[gesture.object];
    position.x =
      bounds.right === bounds.left
        ? gesture.originalX
        : THREE.MathUtils.clamp(
            (this.intersection.x + gesture.offsetX - bounds.left) /
              (bounds.right - bounds.left),
            0,
            1,
          );
    position.y =
      bounds.front === bounds.back
        ? gesture.originalY
        : THREE.MathUtils.clamp(
            (this.intersection.z + gesture.offsetZ - bounds.back) /
              (bounds.front - bounds.back),
            0,
            1,
          );
    this.positionObject(gesture.object, true);
    this.requestRender();
  }

  private finishObjectDrag(cancel: boolean): void {
    const gesture = this.objectGesture;
    if (!gesture) return;
    this.objectGesture = null;
    gesture.button.classList.remove("is-dragging");
    if (gesture.button.hasPointerCapture(gesture.pointerId))
      gesture.button.releasePointerCapture(gesture.pointerId);
    if (cancel) {
      const position = this.layout[gesture.object];
      position.x = gesture.originalX;
      position.y = gesture.originalY;
      this.positionObject(gesture.object, true);
      this.requestRender();
    }
    const position = this.layout[gesture.object];
    const x = position.x;
    const y = position.y;
    this.applyPendingLayout();
    if (!cancel && gesture.moved) {
      position.x = x;
      position.y = y;
      this.positionObject(gesture.object, true);
      this.options.onMoveObject(gesture.object, { x, y });
    }
    this.options.onObjectDragChange(false);
  }

  private moveLampHead(event: PointerEvent): void {
    const gesture = this.lampGesture!;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
    gesture.moved = true;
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
    if (this.lightSample.lengthSq() < 1e-8) return;
    this.lampAzimuth = THREE.MathUtils.radToDeg(
      Math.atan2(this.lightSample.x, this.lightSample.z) -
        Math.atan2(-this.lamp.position.x, -this.lamp.position.z),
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
    this.applyPendingLayout();
    this.options.onObjectDragChange(false);
  }

  private applyPendingLayout(): void {
    const layout = this.pendingLayout;
    this.pendingLayout = null;
    if (layout) this.setLayout(layout);
  }

  private objectGroup(object: DeskObject): THREE.Group {
    if (object === "lamp") return this.lamp;
    if (object === "stationery") return this.stationery;
    return this.props.get(object)!;
  }

  private positionObject(object: DeskObject, preserveDirection: boolean): void {
    const group = this.objectGroup(object);
    const bounds = this.objectBounds[object];
    const position = this.layout[object];
    const oldHeading = Math.atan2(-group.position.x, -group.position.z);
    group.scale.setScalar(this.propScale);
    group.position.set(
      THREE.MathUtils.lerp(bounds.left, bounds.right, position.x),
      object === "folder" || object === "stationery" ? 0.035 : 0.03,
      THREE.MathUtils.lerp(bounds.back, bounds.front, position.y),
    );
    if (object === "lamp") {
      // Azimuth is relative to the desk center; compensate translation so moving
      // the base never steers the beam or changes a manually aimed world direction.
      if (preserveDirection)
        this.lampAzimuth += THREE.MathUtils.radToDeg(
          oldHeading - Math.atan2(-group.position.x, -group.position.z),
        );
      this.applyLighting();
    } else if (object === "folder" || object === "trash") {
      this.targets[object].copy(group.position);
      this.targets[object].y = object === "trash" ? 0.65 * this.propScale : 0.2;
      this.labelAnchors[object].copy(this.targets[object]);
      const highlight = this.highlightMeshes.get(object)!;
      highlight.position.set(group.position.x, 0.02, group.position.z);
      highlight.scale.setScalar(this.propScale);
    }
  }

  private setObjectBounds(
    object: DeskObject,
    width: number,
    depth: number,
    left: number,
    right: number,
    back: number,
    front: number,
  ): void {
    const bounds = this.objectBounds[object];
    bounds.left = -width / 2 + left;
    bounds.right = width / 2 - right;
    bounds.back = -depth / 2 + back;
    bounds.front = depth / 2 - front;
    // Extremely short/narrow viewports cannot fit the complete footprint.
    // Collapse only that axis; retain its normalized coordinate for later resize.
    if (bounds.left > bounds.right)
      bounds.left = bounds.right = (bounds.left + bounds.right) / 2;
    if (bounds.back > bounds.front)
      bounds.back = bounds.front = (bounds.back + bounds.front) / 2;
  }

  private getPaperMaterial(color: Note["color"]): THREE.MeshStandardMaterial {
    let material = this.paperMaterials.get(color);
    if (!material) {
      material = new THREE.MeshStandardMaterial({
        color: PAPER_COLORS[color],
        roughness: 0.96,
      });
      this.paperMaterials.set(color, material);
    }
    return material;
  }

  private removePaper(id: string, paper: Paper): void {
    this.domScene.remove(paper.object);
    this.scene.remove(paper.shadow);
    this.releasePaperElement(paper.element);
    if (this.draggingNote === id) this.draggingNote = null;
    this.papers.delete(id);
  }

  private releasePaperElement(element: HTMLElement): void {
    element.classList.remove("desk-note-surface");
    for (const property of ["filter", "z-index", "--paper-contact-shadow"])
      element.style.removeProperty(property);
  }

  private stackPapers(): void {
    if (this.draggingNote !== null) {
      const dragged = this.papers.get(this.draggingNote);
      if (dragged) {
        this.papers.delete(this.draggingNote);
        this.papers.set(this.draggingNote, dragged);
      }
    }
    let index = 0;
    for (const [id, paper] of this.papers) {
      paper.elevation =
        index * PAPER_SPACING +
        (id === this.draggingNote ? PAPER_DRAG_LIFT : 0);
      paper.element.style.zIndex = String(++index);
      this.positionPaper(paper);
    }
  }

  private positionPaper(paper: Paper): void {
    const x = THREE.MathUtils.lerp(
      this.workspace.left,
      this.workspace.right,
      paper.x,
    );
    const z = THREE.MathUtils.lerp(
      this.workspace.back,
      this.workspace.front,
      paper.y,
    );
    paper.object.position.set(x, PAPER_Y + paper.elevation, z);
    paper.shadow.position.set(
      x,
      PAPER_Y + paper.elevation - PAPER_THICKNESS / 2 - 0.0002,
      z,
    );
    paper.object.scale.setScalar(0.01 * this.paperScale);
    paper.shadow.scale.set(this.paperScale, this.paperScale, 1);
    this.illuminatePaper(paper);
  }

  private illuminatePaper(paper: Paper): void {
    let pool = 0;
    if (this.lighting.lampOn) {
      this.lightSample.copy(paper.object.position).sub(this.bulb.position);
      const distanceSquared = this.lightSample.lengthSq();
      const cosine = this.lightSample.normalize().dot(this.lampDirection);
      const edge = Math.cos(this.bulb.angle);
      const center = Math.cos(this.bulb.angle * (1 - this.bulb.penumbra));
      const falloff = THREE.MathUtils.smoothstep(cosine, edge, center);
      pool =
        (this.bulb.intensity * falloff * Math.max(0, -this.lightSample.y)) /
        Math.max(distanceSquared, 0.01);
    }
    // CSS3D cannot receive GPU lighting. Sample the same Lambertian irradiance at
    // each sheet center, then approximate ACES + sRGB instead of dimming linear
    // irradiance directly in CSS (which made lit sheets almost black).
    const room =
      this.roomAmbient.intensity +
      this.roomSun.intensity * 0.83 +
      this.roomFill.intensity * 0.51;
    const exposed =
      (((room + pool) * 0.82) / Math.PI) * this.renderer.toneMappingExposure;
    const mapped = THREE.MathUtils.clamp(
      (exposed * (2.51 * exposed + 0.03)) /
        (exposed * (2.43 * exposed + 0.59) + 0.14),
      0,
      1,
    );
    const srgb =
      mapped <= 0.0031308
        ? mapped * 12.92
        : 1.055 * Math.pow(mapped, 1 / 2.4) - 0.055;
    const brightness = Math.max(0.055, srgb / 0.94);
    const warmth = (0.24 * pool) / Math.max(room + pool, 0.001);
    paper.element.style.filter = `brightness(${brightness.toFixed(3)}) sepia(${warmth.toFixed(3)})`;
    // GPU shadows stop at the opaque CSS3D surface. A small, light-directed
    // contact shadow in that same HTML layer can also land on lower sheets.
    const sun = this.roomSun.intensity * 0.83;
    const direct = sun + pool;
    const lift =
      this.draggingNote !== null &&
      this.papers.get(this.draggingNote) === paper;
    const height = lift ? 18.5 : 6;
    const lampHeight = Math.max(
      this.bulb.position.y - paper.object.position.y,
      0.2,
    );
    const worldX =
      (sun * (-this.roomSun.position.x / this.roomSun.position.y) +
        pool *
          THREE.MathUtils.clamp(
            (paper.object.position.x - this.bulb.position.x) / lampHeight,
            -1.4,
            1.4,
          )) /
      Math.max(direct, 0.001);
    const worldZ =
      (sun * (-this.roomSun.position.z / this.roomSun.position.y) +
        pool *
          THREE.MathUtils.clamp(
            (paper.object.position.z - this.bulb.position.z) / lampHeight,
            -1.4,
            1.4,
          )) /
      Math.max(direct, 0.001);
    const angle = paper.object.rotation.z;
    const x = height * (worldX * Math.cos(angle) - worldZ * Math.sin(angle));
    const y = height * (worldX * Math.sin(angle) + worldZ * Math.cos(angle));
    const opacity = Math.min(
      0.4,
      (0.55 * direct) / Math.max(room + pool, 0.001),
    );
    paper.element.style.setProperty(
      "--paper-contact-shadow",
      `${x.toFixed(2)}px ${y.toFixed(2)}px ${lift ? 10 : 4.5}px rgba(29, 20, 9, ${opacity.toFixed(3)})`,
    );
  }

  private resize(): void {
    if (this.disposed) return;
    this.finishObjectDrag(true);
    this.finishLampDrag(true);
    this.width = Math.max(this.host.clientWidth, 1);
    this.height = Math.max(this.host.clientHeight, 1);
    const aspect = this.width / this.height;
    const width = Math.max(7.2, this.width / 80);
    const height = width / aspect;
    const depth = height / (24 / Math.hypot(24, 10.5));
    this.camera.left = -width / 2;
    this.camera.right = width / 2;
    this.camera.top = height / 2;
    this.camera.bottom = -height / 2;
    this.camera.updateProjectionMatrix();
    this.table.scale.set(width + 4, 1, depth + 4);
    // Box UVs are normalized, so retain the same physical grain density as the original timber.
    for (const texture of this.textures.values())
      texture.repeat.set((width + 4) / 20.2, (depth + 4) / 9.8);
    this.paperScale = this.width < 600 ? 1.5 : 1;
    this.propScale = this.width < 600 ? 0.56 : 0.7;
    const aimScale = width / (this.width * 6 * this.propScale);
    this.lampAimRight
      .setFromMatrixColumn(this.camera.matrixWorld, 0)
      .multiplyScalar(aimScale);
    this.lampAimDown
      .setFromMatrixColumn(this.camera.matrixWorld, 1)
      .multiplyScalar(-aimScale);
    const halfPaper = (PAPER_WIDTH * this.paperScale) / 2;
    const halfPaperDepth = (PAPER_HEIGHT * this.paperScale) / 2;
    this.workspace.left = -width / 2 + halfPaper + 0.2;
    this.workspace.right = width / 2 - halfPaper - 0.2;
    this.workspace.back = -depth / 2 + halfPaperDepth + 1.25;
    this.workspace.front = depth / 2 - halfPaperDepth - 0.3;
    const scale = this.propScale;
    this.setObjectBounds(
      "folder",
      width,
      depth,
      1.6 * scale + 0.3,
      1.6 * scale + 0.3,
      2 * scale + 1,
      2 * scale + 0.3,
    );
    this.setObjectBounds(
      "trash",
      width,
      depth,
      1.15 * scale + 0.3,
      1.15 * scale + 0.3,
      (1.1 + (1.7 * 10.5) / 24) * scale + 0.3,
      1.05 * scale + 0.3,
    );
    // Include the raised head's projection and its full aiming sweep, not just
    // the base footprint. Original near-corner defaults retain their composition.
    this.setObjectBounds(
      "lamp",
      width,
      depth,
      2 * scale + 0.3,
      1.05 * scale + 0.35,
      Math.max(2.5, 2.5 * scale + 0.3),
      1.5 * scale + 0.3,
    );
    const footprint = this.stationeryBounds;
    this.setObjectBounds(
      "stationery",
      width,
      depth,
      -footprint.min.x * scale + 0.3,
      footprint.max.x * scale + 0.3,
      (-footprint.min.z + footprint.max.y * (10.5 / 24)) * scale + 0.3,
      footprint.max.z * scale + 0.3,
    );
    for (const object of DESK_OBJECTS)
      this.positionObject(object, this.layoutReady);
    for (const paper of this.papers.values()) this.positionPaper(paper);
    this.renderer.setSize(this.width, this.height);
    this.css.setSize(this.width, this.height);
    this.requestRender();
  }

  private projectButton(
    button: HTMLButtonElement,
    anchor: THREE.Vector3,
    width: number,
    height: number,
  ): void {
    this.projected.copy(anchor).project(this.camera);
    const pixelsPerUnit = this.width / (this.camera.right - this.camera.left);
    button.style.left = `${(this.projected.x * 0.5 + 0.5) * this.width}px`;
    button.style.top = `${(-this.projected.y * 0.5 + 0.5) * this.height}px`;
    button.style.width = `${Math.max(44, width * pixelsPerUnit)}px`;
    button.style.height = `${Math.max(44, height * pixelsPerUnit)}px`;
    button.style.zIndex = String(
      Math.round(1000 + anchor.y * 24 + anchor.z * 10.5),
    );
  }

  private requestRender(): void {
    if (this.disposed || this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (this.disposed) return;
      this.renderer.render(this.scene, this.camera);
      this.css.render(this.domScene, this.camera);
      for (const [location, button] of this.buttons)
        this.projectButton(
          button,
          this.labelAnchors[location],
          (location === "folder" ? 3.15 : 2.5) * this.propScale,
          (location === "folder" ? 3.8 : 3) * this.propScale,
        );
      this.projectedTarget
        .copy(this.stationeryCenter)
        .multiplyScalar(this.propScale)
        .add(this.stationery.position);
      this.projectButton(
        this.actionButtons.get("create")!,
        this.projectedTarget,
        (this.stationerySize.x + 0.1) * this.propScale,
        ((this.stationerySize.z * 24 + this.stationerySize.y * 10.5) /
          Math.hypot(24, 10.5) +
          0.1) *
          this.propScale,
      );
      this.projectedTarget.copy(this.lamp.position);
      this.projectedTarget.y += 0.12 * this.propScale;
      this.projectButton(
        this.actionButtons.get("lamp")!,
        this.projectedTarget,
        2 * this.propScale,
        1.9 * this.propScale,
      );
      this.projectedTarget
        .copy(this.lampPivot)
        .addScaledVector(this.lampDirection, 0.35 * this.propScale);
      this.projectButton(
        this.lampHandle,
        this.projectedTarget,
        1.8 * this.propScale,
        1.8 * this.propScale,
      );
    });
  }

  private applyLighting(): void {
    const { roomOn, lampOn } = this.lighting;
    this.roomAmbient.intensity = roomOn ? 1.2 : 0;
    this.roomSun.intensity = roomOn ? 2.2 : 0;
    this.roomFill.intensity = roomOn ? 0.35 : 0;
    this.bulb.intensity = lampOn ? 220 : 0;
    this.diffuserMaterial.emissiveIntensity = lampOn ? 1.5 : 0;
    const heading =
      Math.atan2(-this.lamp.position.x, -this.lamp.position.z) +
      THREE.MathUtils.degToRad(this.lampAzimuth);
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
    this.lamp.updateMatrixWorld(true);
    this.lampHead.getWorldPosition(this.lampPivot);
    // The emitter starts beyond the open shade/diffuser: the lamp cannot shadow its own beam.
    this.bulb.position
      .copy(this.lampPivot)
      .addScaledVector(this.lampDirection, 0.7 * this.propScale);
    this.bulb.target.position
      .copy(this.bulb.position)
      .addScaledVector(this.lampDirection, 20);
    this.actionButtons
      .get("lamp")
      ?.setAttribute("aria-pressed", String(lampOn));
    for (const paper of this.papers.values()) this.illuminatePaper(paper);
  }

  private buildLighting(): void {
    const sun = this.roomSun;
    sun.position.set(-8, 15, -6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -25;
    sun.shadow.camera.right = 25;
    sun.shadow.camera.top = 25;
    sun.shadow.camera.bottom = -25;
    sun.shadow.camera.near = 0.5;
    sun.shadow.camera.far = 55;
    sun.shadow.normalBias = 0.018;
    sun.shadow.bias = -0.00025;
    sun.shadow.radius = 3;
    this.roomFill.position.set(6, 7, 10);
    this.bulb.castShadow = true;
    this.bulb.shadow.mapSize.set(2048, 2048);
    this.bulb.shadow.camera.near = 0.1;
    this.bulb.shadow.camera.far = 60;
    this.bulb.shadow.normalBias = 0.012;
    this.bulb.shadow.bias = -0.0001;
    this.bulb.shadow.radius = 2;
    this.scene.add(
      this.roomAmbient,
      sun,
      this.roomFill,
      this.bulb,
      this.bulb.target,
    );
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

  private solid(
    width: number,
    depth: number,
    thickness: number,
    radius: number,
    material: THREE.Material | THREE.Material[],
  ): THREE.Mesh {
    const geometry = new THREE.ExtrudeGeometry(
      this.roundedShape(width, depth, radius),
      {
        depth: thickness,
        bevelEnabled: true,
        bevelSegments: 3,
        steps: 1,
        bevelSize: Math.min(0.045, thickness * 0.22),
        bevelThickness: Math.min(0.045, thickness * 0.22),
        curveSegments: 8,
      },
    );
    geometry.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  private buildTable(): void {
    this.table.position.y = -0.3;
    this.table.receiveShadow = true;
    this.scene.add(this.table);
  }

  private buildFolder(): void {
    const group = new THREE.Group();
    group.position.set(-8, 0.035, -2.0);
    group.rotation.y = -0.055;
    this.scene.add(group);
    this.props.set("folder", group);
    const backMaterial = new THREE.MeshStandardMaterial({
      color: 0x858b68,
      roughness: 0.95,
    });
    const frontMaterial = new THREE.MeshStandardMaterial({
      color: 0xa3a783,
      roughness: 0.94,
    });
    const back = this.solid(2.95, 3.55, 0.035, 0.08, backMaterial);
    group.add(back);
    const tab = this.solid(1.02, 0.43, 0.03, 0.075, backMaterial);
    tab.position.set(-0.75, 0.005, -1.87);
    group.add(tab);
    const paperMaterial = new THREE.MeshStandardMaterial({
      color: 0xf2eddd,
      roughness: 1,
    });
    for (let i = 0; i < 3; i++) {
      const sheet = this.solid(2.7, 3.3, 0.014, 0.035, paperMaterial);
      sheet.position.set(0.025 * i, 0.055 + i * 0.025, -0.065 + i * 0.025);
      sheet.rotation.y = (i - 1) * 0.018;
      group.add(sheet);
    }
    const front = this.solid(2.95, 3.36, 0.04, 0.08, frontMaterial);
    front.position.set(0, 0.145, 0.1);
    group.add(front);
    const binding = new THREE.Mesh(
      new THREE.BoxGeometry(2.8, 0.018, 0.045),
      new THREE.MeshStandardMaterial({ color: 0x737b57, roughness: 1 }),
    );
    binding.position.set(0, 0.2, 1.62);
    group.add(binding);
    const sticker = this.solid(
      1.3,
      0.48,
      0.006,
      0.015,
      new THREE.MeshStandardMaterial({ color: 0xebe4cf, roughness: 1 }),
    );
    sticker.position.set(-0.45, 0.192, -0.76);
    group.add(sticker);
    this.addHighlight("folder", 3.35, 4.12, -8, -2.0);
  }

  private buildWastebasket(): void {
    const group = new THREE.Group();
    group.position.set(8.05, 0.03, 3.15);
    this.scene.add(group);
    this.props.set("trash", group);
    const metal = new THREE.MeshStandardMaterial({
      color: 0x88877a,
      metalness: 0.72,
      roughness: 0.39,
    });
    const dark = new THREE.MeshStandardMaterial({
      color: 0x565b53,
      metalness: 0.58,
      roughness: 0.55,
    });
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.76, 0.72, 0.09, 40),
      dark,
    );
    base.position.y = 0.065;
    base.receiveShadow = true;
    base.castShadow = true;
    group.add(base);
    for (const [radius, y, thickness] of [
      [0.77, 0.15, 0.036],
      [1.0, 1.62, 0.06],
      [1.0, 1.54, 0.024],
    ] as const) {
      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(radius, thickness, 8, 56),
        metal,
      );
      rim.rotation.x = Math.PI / 2;
      rim.position.y = y;
      rim.castShadow = true;
      group.add(rim);
    }
    const start = new THREE.Vector3(),
      end = new THREE.Vector3();
    for (let i = 0; i < 36; i++) {
      const angle = (i / 36) * Math.PI * 2;
      start.set(Math.cos(angle) * 0.77, 0.13, Math.sin(angle) * 0.77);
      end.set(Math.cos(angle) * 0.99, 1.6, Math.sin(angle) * 0.99);
      this.addRod(group, start, end, 0.012, metal);
    }
    for (let i = 1; i < 10; i++) {
      const t = i / 10;
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.77 + 0.23 * t, 0.009, 5, 48),
        metal,
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.13 + 1.47 * t;
      group.add(ring);
    }
    // A dark open interior and sparse wirework keep this recognizably a bin, not a solid cylinder.
    this.addHighlight("trash", 2.65, 2.65, 8.05, 3.15);
  }

  private buildLamp(): void {
    const group = this.lamp;
    this.scene.add(group);
    const brass = new THREE.MeshStandardMaterial({
      color: 0x9f8759,
      roughness: 0.34,
      metalness: 0.75,
    });
    const enamel = new THREE.MeshStandardMaterial({
      color: 0x465248,
      roughness: 0.38,
      metalness: 0.4,
    });
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.88, 0.95, 0.16, 48),
      enamel,
    );
    base.position.y = 0.09;
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);
    this.addRod(
      group,
      new THREE.Vector3(0, 0.16, 0),
      new THREE.Vector3(0.15, 2.35, 0),
      0.045,
      brass,
    );
    this.addRod(
      group,
      new THREE.Vector3(0.15, 2.35, 0),
      new THREE.Vector3(-0.9, 3.45, 0.45),
      0.052,
      brass,
    );
    for (const position of [
      new THREE.Vector3(0.15, 2.35, 0),
      new THREE.Vector3(-0.9, 3.45, 0.45),
    ]) {
      const joint = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 16, 12),
        brass,
      );
      joint.position.copy(position);
      group.add(joint);
    }
    const shade = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.77, 0.62, 40, 1, true),
      new THREE.MeshStandardMaterial({
        color: 0x475448,
        roughness: 0.4,
        metalness: 0.35,
        side: THREE.DoubleSide,
      }),
    );
    this.lampHead.position.set(-0.9, 3.45, 0.45);
    group.add(this.lampHead);
    shade.position.y = -0.31;
    shade.receiveShadow = true;
    this.lampHead.add(shade);
    const diffuser = new THREE.Mesh(
      new THREE.CircleGeometry(0.68, 40),
      this.diffuserMaterial,
    );
    diffuser.rotation.x = Math.PI / 2;
    diffuser.position.y = -0.625;
    this.lampHead.add(diffuser);
  }

  private buildStationery(): void {
    this.scene.add(this.stationery);
    const stock = new THREE.MeshStandardMaterial({
      color: 0xe6ce83,
      roughness: 0.95,
    });
    const sheet = new THREE.MeshStandardMaterial({
      color: 0xffe7a0,
      roughness: 1,
    });
    const stack = this.solid(2.45, 2, 0.22, 0.045, stock);
    stack.position.set(-0.25, 0.015, 0);
    this.stationery.add(stack);
    for (let index = 0; index < 5; index++) {
      const page = this.solid(2.45, 2, 0.012, 0.03, sheet);
      page.position.set(
        -0.25 + index * 0.009,
        0.245 + index * 0.017,
        -index * 0.009,
      );
      page.rotation.y = (index - 2) * 0.012;
      this.stationery.add(page);
    }
    const pencil = new THREE.Group();
    pencil.position.set(1.28, 0.14, 0);
    pencil.rotation.y = -0.32;
    pencil.scale.setScalar(0.82);
    this.stationery.add(pencil);
    const paint = new THREE.MeshStandardMaterial({
      color: 0xc09555,
      roughness: 0.58,
    });
    const wood = new THREE.MeshStandardMaterial({
      color: 0xc4a17c,
      roughness: 0.88,
    });
    const graphite = new THREE.MeshStandardMaterial({
      color: 0x353735,
      roughness: 0.65,
    });
    this.addRod(
      pencil,
      new THREE.Vector3(0, 0, -1.25),
      new THREE.Vector3(0, 0, 1.2),
      0.055,
      paint,
      6,
    );
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.28, 6), wood);
    tip.rotation.x = Math.PI / 2;
    tip.position.z = 1.34;
    pencil.add(tip);
    this.addRod(
      pencil,
      new THREE.Vector3(0, 0, 1.45),
      new THREE.Vector3(0, 0, 1.51),
      0.014,
      graphite,
      6,
    );
    this.addRod(
      pencil,
      new THREE.Vector3(0, 0, -1.35),
      new THREE.Vector3(0, 0, -1.2),
      0.058,
      new THREE.MeshStandardMaterial({
        color: 0x9b8c75,
        metalness: 0.7,
        roughness: 0.35,
      }),
    );
    this.addRod(
      pencil,
      new THREE.Vector3(0, 0, -1.56),
      new THREE.Vector3(0, 0, -1.35),
      0.056,
      new THREE.MeshStandardMaterial({ color: 0xb88175, roughness: 0.9 }),
    );
    this.stationeryBounds.setFromObject(this.stationery);
    this.stationeryBounds.getCenter(this.stationeryCenter);
    this.stationeryBounds.getSize(this.stationerySize);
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

  private makeWoodTexture(theme: Theme): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 1536;
    canvas.height = 1024;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("無法建立桌面材質");
    const palette =
      theme === "walnut"
        ? { base: "#76533d", light: "#ba8e61", dark: "#36271f" }
        : theme === "ivory"
          ? { base: "#d9d4c2", light: "#f2edda", dark: "#aaa18c" }
          : { base: "#bb946b", light: "#e6c18b", dark: "#785234" };
    context.fillStyle = palette.base;
    context.fillRect(0, 0, 1536, 1024);
    let seed = 47021;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    // The same deterministic cut of timber is retained across all three finishes.
    for (let plank = 0; plank < 7; plank++) {
      const y = (plank / 7) * 1024;
      context.fillStyle = `rgba(${plank % 2 ? "255,241,210" : "65,43,25"},0.035)`;
      context.fillRect(0, y, 1536, 1024 / 7);
      context.fillStyle = "rgba(50,31,18,0.065)";
      context.fillRect(0, y, 1536, 1);
    }
    for (let i = 0; i < 2000; i++) {
      const y = random() * 1024;
      const phase = random() * Math.PI * 2;
      const amplitude = 1.2 + random() * 6;
      context.beginPath();
      context.strokeStyle = random() > 0.42 ? palette.dark : palette.light;
      context.globalAlpha = 0.018 + random() * 0.105;
      context.lineWidth = 0.3 + random() * 1.15;
      for (let x = 0; x <= 1536; x += 24) {
        const bend =
          Math.sin(x / 210 + phase) * amplitude +
          Math.sin(x / 63 + phase) * 0.6;
        if (x === 0) context.moveTo(x, y + bend);
        else context.lineTo(x, y + bend);
      }
      context.stroke();
    }
    context.globalAlpha = 1;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(this.table.scale.x / 20.2, this.table.scale.z / 9.8);
    texture.offset.set(0.5, 0.5);
    texture.anisotropy = Math.min(
      8,
      this.renderer.capabilities.getMaxAnisotropy(),
    );
    return texture;
  }
}
