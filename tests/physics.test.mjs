import test from "node:test";
import assert from "node:assert/strict";
import { Object3D } from "three";
import { DeskPhysics } from "../src/physics.ts";

// A headless scene uses the real solver, with no renderer or board data.
async function scene(t, width = 22, depth = 13) {
  const physics = await DeskPhysics.create(width, depth);
  t.after(() => physics.dispose());
  function add(id, kind, x, y, z, { tilt = 0, fallen = false } = {}) {
    const obj = new Object3D();
    obj.position.set(x, y, z);
    obj.rotation.x = tilt;
    physics.add(id, kind, obj, 1, fallen);
    return obj;
  }
  function settle() {
    for (let frame = 0; frame < 360; frame++) if (!physics.step(1 / 60)) return;
    assert.fail("Simulation never reached a stable state");
  }
  return { physics, add, settle };
}

test("only overlapping sheets gain height and settle in stack order", async (t) => {
  const { add, settle } = await scene(t);
  const sheets = Array.from({ length: 12 }, (_, i) =>
    add(String(i), "paper", 0, 0.05 + 0.04 * i, 0),
  );
  const other = add("separate", "paper", 6, 0.4, 0);
  settle();
  assert.ok(other.position.y > 0 && other.position.y < 0.02);
  assert.ok(Math.abs(sheets[0].position.y - other.position.y) < 0.005);
  for (let i = 1; i < sheets.length; i++) {
    const spacing = sheets[i].position.y - sheets[i - 1].position.y;
    assert.ok(spacing > 0.02 && spacing < 0.03);
  }
});

test("a pinned sheet slides out before rising, then lands on release", async (t) => {
  const { physics, add, settle } = await scene(t);
  const sheet = add("sheet", "paper", 0, 0.06, 0);
  add("lamp", "lamp", 0, 0.13, 0);
  settle();
  assert.ok(physics.isPinned("sheet"));
  const pressure = physics.pressure("sheet");
  assert.equal(pressure(0, 0), 0);
  assert.equal(pressure(1.58, 1.32), 1);
  physics.drag("sheet", -5, 0, 0.4);
  physics.step(0.08);
  assert.ok(sheet.position.y < 0.05);
  for (let i = 0; i < 120; i++) physics.step(1 / 60);
  assert.ok(!physics.isPinned("sheet"));
  assert.ok(sheet.position.x < -4.8 && sheet.position.y > 0.35);
  physics.release("sheet");
  settle();
  assert.ok(sheet.position.y > 0 && sheet.position.y < 0.02);
});

test("a heavy object pushes a bin and cancellation restores both", async (t) => {
  const { physics, add, settle } = await scene(t);
  const lamp = add("lamp", "lamp", 0, 0.05, 0);
  const bin = add("trash", "trash", 4, 0.05, 0);
  settle();
  const initial = [lamp.position.clone(), bin.position.clone()];
  physics.drag("lamp", 6, 0);
  for (let i = 0; i < 24; i++) physics.step(1 / 60);
  assert.ok(bin.position.x > 5);
  physics.cancel();
  assert.ok(lamp.position.distanceTo(initial[0]) < 0.001);
  assert.ok(bin.position.distanceTo(initial[1]) < 0.001);
});

test("a tipped bin stays down until explicitly righted", async (t) => {
  const { physics, add, settle } = await scene(t);
  add("trash", "trash", 0, 1, 0, { tilt: Math.PI / 2 });
  settle();
  assert.ok(physics.isTipped("trash"));
  physics.upright("trash");
  settle();
  assert.ok(!physics.isTipped("trash"));
});

test("a quick drag against a corner stops the whole sheet at the desk edge", async (t) => {
  const { physics, add, settle } = await scene(t);
  const sheet = add("sheet", "paper", 7, 0.05, 0);
  settle();
  physics.drag("sheet", 40, 40, 0.4);
  physics.release("sheet");
  settle();
  assert.ok(sheet.visible && sheet.position.y > 0);
  assert.ok(sheet.position.x > 9 && sheet.position.x <= 9.41);
  assert.ok(sheet.position.z > 5 && sheet.position.z <= 5.16);
});

test("legacy dropped and offscreen objects are usable immediately", async (t) => {
  const { physics, add, settle } = await scene(t);
  const bin = add("trash", "trash", 15, -4, 0, { fallen: true, tilt: Math.PI });
  const sheet = add("sheet", "paper", -17, 0.05, 0);
  assert.ok(bin.visible && !physics.isTipped("trash"));
  assert.ok(bin.position.x <= 10 && bin.position.y >= 0);
  assert.ok(sheet.position.x >= -9.41);
  settle();
  assert.ok(bin.position.y > -0.01 && sheet.position.y > 0);
});

test("resizing moves the walls and constrains old and new gestures", async (t) => {
  const { physics, add, settle } = await scene(t);
  const sheet = add("sheet", "paper", 9, 0.05, -4);
  const lamp = add("lamp", "lamp", -8, 0.05, 3);
  settle();
  physics.resize(12, 8);
  assert.ok(sheet.position.x <= 4.41 && sheet.position.z >= -2.66);
  assert.ok(lamp.position.x >= -4.4 && lamp.position.z <= 2.83);
  settle();
  physics.resize(22, 13);
  physics.drag("sheet", 8, 0, 0.4);
  physics.release("sheet");
  settle();
  assert.ok(sheet.position.x > 7.8);
});
