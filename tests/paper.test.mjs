import test from "node:test";
import assert from "node:assert/strict";
import { Paper } from "../src/paper.ts";

function spans(paper) {
  const pos = paper.geometry.attributes.position;
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    minX = Math.min(minX, pos.getX(i));
    maxX = Math.max(maxX, pos.getX(i));
    minZ = Math.min(minZ, pos.getZ(i));
    maxZ = Math.max(maxZ, pos.getZ(i));
  }
  return [maxX - minX, maxZ - minZ];
}

test("a note crumples over trash, unfolds away, and keeps its creases", () => {
  const paper = new Paper({ remove() {} });
  paper.flex(0, false);
  const pos = paper.geometry.attributes.position;
  const before = Float32Array.from(
    { length: pos.count },
    (_, i) => pos.getY(i),
  );
  assert.ok(spans(paper)[0] > 3.1);

  paper.setCrumpled(true);
  for (let i = 0; i < 90; i++) paper.flex(1 / 60, true);
  assert.ok(spans(paper)[0] < 1.8);
  assert.ok(spans(paper)[1] < 1.8);

  paper.setCrumpled(false);
  for (let i = 0; i < 240; i++) paper.flex(1 / 60, false);
  assert.ok(spans(paper)[0] > 3.1);
  assert.ok(spans(paper)[1] > 2.6);

  let wrinkle = 0,
    lowest = Infinity;
  for (let i = 0; i < pos.count; i++) {
    wrinkle = Math.max(wrinkle, Math.abs(pos.getY(i) - before[i]));
    lowest = Math.min(lowest, pos.getY(i));
  }
  assert.ok(wrinkle > 0.01);
  assert.ok(lowest > 0.004);
  assert.equal(paper.flex(1 / 60, false), false);
});
