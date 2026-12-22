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

export class Paper {
  readonly geometry = new THREE.PlaneGeometry(3.2, 2.7, 24, 20).rotateX(
    -Math.PI / 2,
  );
  readonly material = new THREE.MeshStandardMaterial({
    side: THREE.DoubleSide,
    roughness: 0.93,
  });
  readonly object = new THREE.Mesh(this.geometry, this.material);
  readonly grip = new THREE.Vector3();
  private key = "";
  private bend = 0;
  private speed = 0;
  private previous = new THREE.Vector3();
  private disposed = false;
  constructor(readonly element: HTMLElement) {
    this.object.castShadow = this.object.receiveShadow = true;
    this.object.customDepthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      side: THREE.DoubleSide,
    });
    this.material.shadowSide = THREE.DoubleSide;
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
    if (dt && !held && this.bend === 0) return false;
    const target = held ? (pressure ? 0.43 : 0.25 + movement) : 0;
    this.speed += (target - this.bend) * 310 * dt;
    this.speed *= Math.exp(-15 * dt);
    this.bend += this.speed * dt;
    if (!held && Math.abs(this.bend) + Math.abs(this.speed) < 0.002)
      this.bend = this.speed = 0;
    const pos = this.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i),
        z = pos.getZ(i);
      const d2 = (x - this.grip.x) ** 2 + (z - this.grip.z) ** 2;
      const curl =
        0.021 * Math.pow(Math.abs(x / 1.6), 6) * Math.pow((z + 1.35) / 2.7, 4);
      const weight = Math.exp(-d2 * 0.48);
      const deflection = this.bend * (weight - (pressure ? 0 : 0.84));
      const clearance = pressure?.(x, z) ?? 1;
      pos.setY(
        i,
        clearance * (curl + Math.max(-Math.max(0, p.y - 0.012), deflection)) +
          0.009,
      );
    }
    pos.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
    return this.bend !== 0;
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
