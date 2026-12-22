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
