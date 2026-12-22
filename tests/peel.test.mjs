import test from "node:test";
import assert from "node:assert/strict";
import { Object3D, Vector3 } from "three";
import { Peel } from "../src/peel.ts";

function grab(t) {
  const pad = new Object3D();
  pad.position.set(-7, 0, 4);
  pad.rotation.y = 0.1;
  const origin = pad.localToWorld(new Vector3(-0.218, 0.331, -0.028));
  const peel = new Peel(pad, origin);
  t.after(() => peel.dispose());
  return { peel, origin };
}

test("a tap or a partially lifted corner does not produce a note", (t) => {
  const { peel, origin } = grab(t);
  assert.equal(peel.drop(), null);
  peel.move(origin.clone().add(new Vector3(0.4, 0, 0)));
  assert.equal(peel.drop(), null);
  const pos = peel.sheet.geometry.attributes.position;
  assert.ok(pos.getY(pos.count - 1) > pos.getY(0));
});
test("a detached sheet follows its grip and can only land on the table", (t) => {
  const { peel } = grab(t);
  peel.move(new Vector3(0, 0, 0));
  assert.deepEqual(peel.drop(), { x: 0.5, y: 0.5 });
  peel.move(new Vector3(12, 0, 0));
  assert.equal(peel.drop(), null);
  peel.move(new Vector3(-4.7, 0, 2.575));
  assert.deepEqual(peel.drop(), { x: 0.25, y: 0.75 });
});
test("a torn sheet also crumples over trash and keeps creases after unfolding", (t) => {
  const { peel } = grab(t);
  peel.move(new Vector3(0, 0, 0));
  const pos = peel.sheet.geometry.attributes.position;
  const span = () => {
    let minX = Infinity,
      maxX = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      minX = Math.min(minX, pos.getX(i));
      maxX = Math.max(maxX, pos.getX(i));
    }
    return maxX - minX;
  };
  const flatSpan = span();
  peel.setCrumpled(true);
  for (let i = 0; i < 90; i++) peel.update(1 / 60);
  assert.ok(span() < flatSpan * 0.6);
  peel.setCrumpled(false);
  for (let i = 0; i < 240; i++) peel.update(1 / 60);
  assert.ok(peel.wrinkledAmount() > 0.9);
  let lowest = Infinity;
  for (let i = 0; i < pos.count; i++) lowest = Math.min(lowest, pos.getY(i));
  assert.ok(lowest >= 0);
  assert.equal(peel.update(1 / 60), false);
});
