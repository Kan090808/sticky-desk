import * as THREE from "three";
import type { Note } from "./types";

const colors = {
  cream: "#f5e6bc",
  sage: "#d5e4c8",
  rose: "#f0d1c5",
  blue: "#cedfe8",
};

// Use the browser's actual Markdown layout and font fallback, including the
// locally bundled TC glyphs. Only paint the preview's visible lines.
function paint(element: HTMLElement, color: Note["color"]) {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 540;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = colors[color];
  ctx.fillRect(0, 0, 640, 540);
  const pixels = ctx.getImageData(0, 0, 640, 540);
  let seed = 317;
  for (let i = 0; i < pixels.data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const n = (seed / 2147483647) * 13 - 6;
    for (let j = 0; j < 3; j++) pixels.data[i + j] += n;
  }
  ctx.putImageData(pixels, 0, 0);
  if (element.querySelector(".blank-paper")) return canvas;
  ctx.scale(2, 2);
  const origin = element.getBoundingClientRect();
  const scale = origin.width / 320;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement!;
    if (
      !node.textContent?.trim() ||
      parent.closest("svg,.paper-bottom span:last-child")
    )
      continue;
    if (parent.getBoundingClientRect().top > origin.bottom) continue;
    const style = getComputedStyle(parent);
    const size = parseFloat(style.fontSize);
    ctx.font =
      style.fontStyle +
      " " +
      style.fontWeight +
      " " +
      size +
      "px " +
      style.fontFamily;
    ctx.fillStyle = parent.closest(".paper-content") ? "#363023" : "#968466";
    const content = parent.closest(".paper-content");
    let line = "",
      x = 0,
      y = 0;
    const flush = () => {
      if (line) ctx.fillText(line, x, y + size * 0.85);
      line = "";
    };
    let offset = 0;
    for (const char of node.textContent) {
      range.setStart(node, offset);
      offset += char.length;
      range.setEnd(node, offset);
      const r = range.getBoundingClientRect();
      const top = (r.top - origin.top) / scale;
      if (content && top + size > 221) break;
      if (!r.width) continue;
      if (Math.abs(top - y) > 0.2) flush();
      if (!line) {
        x = (r.left - origin.left) / scale;
        y = top;
      }
      line += char;
    }
    flush();
  }
  for (const li of element.querySelectorAll("li")) {
    const r = li.getBoundingClientRect(),
      y = (r.top - origin.top) / scale;
    if (y < 200) {
      ctx.font = "18px sans-serif";
      ctx.fillText(
        li.parentElement?.tagName === "OL"
          ? String(Array.from(li.parentElement.children).indexOf(li) + 1) + "."
          : "•",
        (r.left - origin.left) / scale - 20,
        y + 25,
      );
    }
  }
  return canvas;
}

// Deterministic per-vertex noise keeps the wadded ball and leftover creases
// stable across frames and reloads.
function noise(index: number, salt: number) {
  let h = Math.imul(index + 1, 374761393) ^ Math.imul(salt, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

export class Paper {
  readonly geometry = new THREE.PlaneGeometry(3.2, 2.7, 24, 20).rotateX(
    -Math.PI / 2,
  );
  readonly material = new THREE.MeshStandardMaterial({
    side: THREE.DoubleSide,
    roughness: 0.93,
    transparent: false,
    opacity: 1,
    depthWrite: true,
    depthTest: true,
  });
  readonly object = new THREE.Mesh(this.geometry, this.material);
  readonly grip = new THREE.Vector3();
  private readonly base: Float32Array;
  private readonly wad: Float32Array;
  private readonly creases: Float32Array;
  private key = "";
  private bend = 0;
  private speed = 0;
  private crumple = 0;
  private crumpleTarget = 0;
  private wrinkled = 0;
  private everCrumpled = false;
  private previous = new THREE.Vector3();
  private disposed = false;
  readonly element: HTMLElement;
  constructor(element: HTMLElement) {
    this.element = element;
    this.object.castShadow = this.object.receiveShadow = true;
    this.object.customDepthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      side: THREE.DoubleSide,
    });
    this.material.shadowSide = THREE.DoubleSide;
    const pos = this.geometry.attributes.position;
    this.base = new Float32Array(pos.count * 3);
    this.wad = new Float32Array(pos.count * 3);
    this.creases = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i),
        y = pos.getY(i),
        z = pos.getZ(i);
      this.base.set([x, y, z], i * 3);
      const radial = Math.min(
        1,
        Math.hypot(x / 1.6, z / 1.35) / Math.SQRT2,
      );
      const angle = Math.atan2(z / 1.35, x / 1.6);
      const radius = 0.56 * (0.82 + 0.34 * noise(i, 1));
      const theta =
        radial * Math.PI * 0.94 + (noise(i, 2) - 0.5) * 0.24;
      const phi = angle + (noise(i, 3) - 0.5) * 0.24;
      const sin = Math.sin(theta);
      this.wad[i * 3] = radius * sin * Math.cos(phi);
      this.wad[i * 3 + 1] = 0.56 + radius * Math.cos(theta) * 0.9;
      this.wad[i * 3 + 2] = radius * sin * Math.sin(phi);
      const fold =
        0.5 * Math.sin(x * 2.45 + z * 1.15) +
        0.35 * Math.sin(x * 1.05 - z * 3.65 + 1.7) +
        0.9 * (noise(i, 7) - 0.5);
      this.creases[i] = fold;
    }
    this.flex(0, false);
  }
  setCrumpled(on: boolean) {
    if (on) this.everCrumpled = true;
    this.crumpleTarget = on ? 1 : 0;
  }
  setWrinkled(amount: number) {
    if (amount <= 0) return;
    this.everCrumpled = true;
    this.wrinkled = Math.max(this.wrinkled, Math.min(1, amount));
    if (this.wrinkled > 0.995) this.wrinkled = 1;
    this.crumple = this.crumpleTarget = 0;
    this.flex(0, false);
  }
  update(note: Note, render: () => void) {
    const key =
      note.content +
      note.color +
      this.element.querySelector(".paper-number")?.textContent;
    if (this.key === key) return;
    this.key = key;
    // Trigger layout before waiting on unicode-range font subsets.
    this.element.getBoundingClientRect();
    void document.fonts.ready.then(() => {
      if (this.disposed || key !== this.key) return;
      const texture = new THREE.CanvasTexture(paint(this.element, note.color));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
      this.material.map?.dispose();
      this.material.map = texture;
      this.material.needsUpdate = true;
      render();
    });
  }
  flex(dt: number, held: boolean, pressure?: (x: number, z: number) => number) {
    const p = this.object.position;
    const movement = Math.min(0.14, p.distanceTo(this.previous));
    this.previous.copy(p);
    const folding = this.crumple !== this.crumpleTarget;
    const wrinkling = this.everCrumpled && this.wrinkled < 1;
    if (dt && !held && this.bend === 0 && !folding && !wrinkling)
      return false;
    const target = held ? (pressure ? 0.43 : 0.25 + movement) : 0;
    this.speed += (target - this.bend) * 310 * dt;
    this.speed *= Math.exp(-15 * dt);
    this.bend += this.speed * dt;
    if (!held && Math.abs(this.bend) + Math.abs(this.speed) < 0.002)
      this.bend = this.speed = 0;
    if (dt && folding) {
      this.crumple +=
        (this.crumpleTarget - this.crumple) * (1 - Math.exp(-14 * dt));
      if (Math.abs(this.crumpleTarget - this.crumple) < 0.002)
        this.crumple = this.crumpleTarget;
    }
    if (dt && wrinkling) {
      this.wrinkled += (1 - this.wrinkled) * (1 - Math.exp(-7 * dt));
      if (this.wrinkled > 0.995) this.wrinkled = 1;
    }
    const ease = this.crumple * this.crumple * (3 - 2 * this.crumple);
    const pos = this.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = this.base[i * 3],
        z = this.base[i * 3 + 2];
      const d2 = (x - this.grip.x) ** 2 + (z - this.grip.z) ** 2;
      const curl =
        0.021 * Math.pow(Math.abs(x / 1.6), 6) * Math.pow((z + 1.35) / 2.7, 4);
      const weight = Math.exp(-d2 * 0.48);
      const deflection = this.bend * (weight - (pressure ? 0 : 0.84));
      const clearance = pressure?.(x, z) ?? 1;
      const crease =
        (0.5 + 0.5 * this.creases[i]) * 0.032 * this.wrinkled * clearance;
      const flat =
        clearance * (curl + Math.max(-Math.max(0, p.y - 0.012), deflection)) +
        0.009 +
        crease;
      if (ease === 0) {
        pos.setXYZ(i, x, flat, z);
      } else {
        const j = i * 3;
        pos.setXYZ(
          i,
          x + (this.wad[j] - x) * ease,
          flat + (this.wad[j + 1] - flat) * ease,
          z + (this.wad[j + 2] - z) * ease,
        );
      }
    }
    pos.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
    return (
      this.bend !== 0 ||
      this.crumple !== this.crumpleTarget ||
      (this.everCrumpled && this.wrinkled < 1)
    );
  }
  dispose() {
    this.disposed = true;
    this.element.remove();
    this.geometry.dispose();
    this.material.map?.dispose();
    this.material.dispose();
    this.object.customDepthMaterial?.dispose();
  }
}
