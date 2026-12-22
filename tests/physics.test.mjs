import test from "node:test";
import assert from "node:assert/strict";
import { Object3D, Quaternion, Vector3 } from "three";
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

test("dragging an overlapping sheet rises above the others without friction", async (t) => {
  const { physics, add, settle } = await scene(t);
  const bottom = add("bottom", "paper", 0, 0.05, 0);
  const top = add("top", "paper", 0, 0.09, 0);
  settle();
  assert.equal(physics.isPinned("bottom"), false);
  physics.drag("bottom", 4, 0, 0.42);
  for (let i = 0; i < 12; i++) physics.step(1 / 60);
  assert.ok(bottom.position.y > top.position.y);
  assert.ok(bottom.position.x > 1);
  physics.release("bottom");
  settle();
  assert.ok(Math.abs(bottom.position.x - 4) < 0.05);
  assert.ok(bottom.position.y > 0 && bottom.position.y < 0.02);
});

for (const lift of [0.42, 2]) {
  test(`a sheet dropped onto a growing stack stays on top (lift ${lift})`, async (t) => {
    const { physics, add, settle } = await scene(t);
    const stack = [];
    for (let n = 0; n < 8; n++) {
      const sheet = add(`s${n}`, "paper", 6, 0.03, (n % 3 - 1) * 1.2);
      settle();
      for (let j = 0; j < 6; j++) {
        physics.drag(`s${n}`, 6 * (1 - (j + 1) / 6), 0, lift);
        physics.step(1 / 60);
      }
      physics.release(`s${n}`);
      settle();
      for (const other of stack)
        assert.ok(
          sheet.position.y > other.position.y + 0.015,
          `sheet ${n} landed at ${sheet.position.y}, under ${other.position.y}`,
        );
      assert.ok(sheet.position.y > 0.005);
      stack.push(sheet);
    }
  });
}

test("rotating a sheet or desk object keeps its new orientation after settling", async (t) => {
  const { physics, add, settle } = await scene(t);
  const sheet = add("sheet", "paper", 8, 0.05, 4);
  const bin = add("trash", "trash", 0, 0.05, 0);
  settle();
  const quarter = new Quaternion().setFromAxisAngle(
    new Vector3(0, 1, 0),
    Math.PI / 2,
  );
  physics.setQuaternion("sheet", quarter);
  physics.setQuaternion("trash", quarter);
  assert.ok(Math.abs(sheet.rotation.y - Math.PI / 2) < 1e-4);
  assert.ok(Math.abs(bin.rotation.y - Math.PI / 2) < 1e-4);
  settle();
  assert.ok(Math.abs(sheet.rotation.y - Math.PI / 2) < 0.02);
  assert.ok(Math.abs(bin.rotation.y - Math.PI / 2) < 0.02);
  assert.ok(sheet.position.x <= 11.01);
});

test("repeated drags and drops never let a sheet sink through the desk", async (t) => {
  const { physics, add, settle } = await scene(t);
  const sheets = Array.from({ length: 6 }, (_, i) =>
    add(`p${i}`, "paper", (i - 2) * 0.4, 0.05 + i * 0.03, 0),
  );
  settle();
  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let round = 0; round < 20; round++) {
    const index = Math.floor(random() * sheets.length);
    const tx = (random() * 2 - 1) * 9,
      tz = (random() * 2 - 1) * 5;
    const lift = random() < 0.2 ? 2 : 0.42;
    const cancel = !(random() < 0.85);
    for (let j = 0; j < 10; j++) {
      physics.drag(
        `p${index}`,
        tx + Math.cos(j) * 0.2,
        tz + Math.sin(j) * 0.2,
        lift,
      );
      physics.step(1 / 60);
    }
    if (cancel) physics.cancel();
    else physics.release(`p${index}`);
    settle();
    for (const sheet of sheets)
      assert.ok(
        sheet.position.y > 0.005 && sheet.position.y < 2,
        `sheet sank or flew at round ${round}: ${sheet.position.y}`,
      );
  }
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

for (const lift of [0.42, 2]) {
  test(`a sheet may overhang up to half past the desk edge when dropped (lift ${lift})`, async (t) => {
    const { physics, add, settle } = await scene(t);
    const sheet = add("sheet", "paper", 7, 0.05, 0);
    settle();
    physics.drag("sheet", 40, 40, lift);
    for (let i = 0; i < 30; i++) physics.step(1 / 60);
    assert.ok(sheet.position.x > 10.8 && sheet.position.x <= 11.01);
    assert.ok(sheet.position.z > 6.3 && sheet.position.z <= 6.51);
    physics.release("sheet");
    settle();
    assert.ok(sheet.visible && sheet.position.y > 0);
    assert.ok(sheet.position.x > 10.8 && sheet.position.x <= 11.01);
    assert.ok(sheet.position.z > 6.3 && sheet.position.z <= 6.51);
  });
}

test("a desk object may also rest with half its footprint outside the view", async (t) => {
  const { physics, add, settle } = await scene(t);
  const bin = add("trash", "trash", 4, 0.05, 0);
  settle();
  physics.drag("trash", -40, -1, 0);
  for (let i = 0; i < 30; i++) physics.step(1 / 60);
  physics.release("trash");
  settle();
  assert.ok(bin.position.x < -10.8 && bin.position.x >= -11.01);
  assert.ok(bin.position.z > -6.5 && bin.position.z < -0.5);
});

test("legacy dropped and offscreen objects are usable immediately", async (t) => {
  const { physics, add, settle } = await scene(t);
  const bin = add("trash", "trash", 15, -4, 0, { fallen: true, tilt: Math.PI });
  const sheet = add("sheet", "paper", -17, 0.05, 0);
  assert.ok(bin.visible && !physics.isTipped("trash"));
  assert.ok(bin.position.x <= 11.01 && bin.position.y >= 0);
  assert.ok(sheet.position.x >= -11.01);
  settle();
  assert.ok(bin.position.y > -0.01 && sheet.position.y > 0);
});

test("resizing moves the walls and constrains old and new gestures", async (t) => {
  const { physics, add, settle } = await scene(t);
  const sheet = add("sheet", "paper", 9, 0.05, -4);
  const lamp = add("lamp", "lamp", -8, 0.05, 3);
  settle();
  physics.resize(12, 8);
  assert.ok(sheet.position.x <= 6.01 && sheet.position.z >= -4.01);
  assert.ok(lamp.position.x >= -6.01 && lamp.position.z <= 4.01);
  settle();
  physics.resize(22, 13);
  physics.drag("sheet", 8, 0, 0.4);
  physics.release("sheet");
  settle();
  assert.ok(sheet.position.x > 7.8);
});
