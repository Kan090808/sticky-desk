import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createStore,
  StoreError,
  TRASH_RETENTION_MS,
  MAX_CONTENT_BYTES,
} from "./store.mjs";

function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), "personal-board-store-"));
  let time = Date.parse("2026-01-01T00:00:00.000Z");
  const connections = [];
  const open = () => {
    const store = createStore({ dataDir, now: () => time, pruneIntervalMs: 0 });
    connections.push(store);
    return store;
  };
  t.after(() => {
    for (const store of connections) store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return {
    dataDir,
    open,
    advance: (milliseconds) => {
      time += milliseconds;
    },
  };
}

const invalid = (action) =>
  assert.throws(
    action,
    (error) => error instanceof StoreError && error.status === 400,
  );
const missing = (action) =>
  assert.throws(
    action,
    (error) => error instanceof StoreError && error.status === 404,
  );

test("notes, edits, placement, and selected material survive closing and reopening the disk store", (t) => {
  const { open, advance } = fixture(t);
  const original = open();
  assert.deepEqual(original.listNotes(), []);
  const note = original.createNote({
    content: "繁體中文 note\n\n- [ ] resume work",
    color: "sage",
    x: 0,
    y: 1,
  });
  advance(1234);
  const saved = original.updateNote(note.id, {
    content: "**Edited**\n第二行",
    location: "folder",
    rotation: 12,
  });
  original.updateSettings({ theme: "walnut" });
  original.close();

  const reopened = open();
  assert.deepEqual(reopened.getNote(note.id), saved);
  const board = reopened.getBoard();
  assert.deepEqual(board.notes, [saved]);
  assert.equal(board.settings.theme, "walnut");
  assert.equal(saved.createdAt, note.createdAt);
  assert.notEqual(saved.updatedAt, note.updatedAt);
  assert.equal(saved.trashedAt, null);
});

test("all desk object positions survive closing and repeated reopening without default reseeding", (t) => {
  const { open } = fixture(t);
  const original = open();
  const layout = {
    folder: { x: 0.72, y: 0.81 },
    trash: { x: 0, y: 0.19 },
    lamp: { x: 0.26, y: 1 },
    stationery: { x: 0.84, y: 0 },
  };
  assert.deepEqual(original.updateSettings({ layout }).layout, layout);
  original.close();

  const reopened = open();
  assert.deepEqual(reopened.getSettings().layout, layout);
  reopened.updateSettings({ theme: "ivory" });
  reopened.close();
  const reopenedAgain = open();
  assert.deepEqual(reopenedAgain.getBoard().settings, {
    theme: "ivory",
    layout,
  });
});

test("a legacy database retains its note and theme while receiving default desk positions", (t) => {
  const { dataDir, open } = fixture(t);
  const legacy = new DatabaseSync(join(dataDir, "board.sqlite"));
  try {
    legacy.exec(`
      CREATE TABLE notes (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        location TEXT NOT NULL CHECK (location IN ('desk', 'folder', 'trash')),
        x REAL NOT NULL CHECK (x >= 0 AND x <= 1),
        y REAL NOT NULL CHECK (y >= 0 AND y <= 1),
        rotation REAL NOT NULL CHECK (rotation >= -180 AND rotation <= 180),
        color TEXT NOT NULL CHECK (color IN ('cream', 'sage', 'rose', 'blue')),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        trashedAt TEXT,
        CHECK ((location = 'trash' AND trashedAt IS NOT NULL) OR (location != 'trash' AND trashedAt IS NULL))
      );
      CREATE INDEX notes_trash_expiry ON notes (trashedAt) WHERE location = 'trash';
      CREATE TABLE settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        theme TEXT NOT NULL CHECK (theme IN ('oak', 'walnut', 'ivory'))
      );
      INSERT INTO settings (id, theme) VALUES (1, 'walnut');
    `);
    legacy
      .prepare(
        `INSERT INTO notes
      (id, content, location, x, y, rotation, color, createdAt, updatedAt, trashedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "legacy-note",
        "保留既有記錄",
        "folder",
        0.31,
        0.62,
        -7,
        "sage",
        "2025-12-01T00:00:00.000Z",
        "2025-12-02T00:00:00.000Z",
        null,
      );
  } finally {
    legacy.close();
  }

  const migrated = open();
  assert.deepEqual(migrated.getBoard(), {
    notes: [
      {
        id: "legacy-note",
        content: "保留既有記錄",
        location: "folder",
        x: 0.31,
        y: 0.62,
        rotation: -7,
        color: "sage",
        createdAt: "2025-12-01T00:00:00.000Z",
        updatedAt: "2025-12-02T00:00:00.000Z",
        trashedAt: null,
      },
    ],
    settings: {
      theme: "walnut",
      layout: {
        folder: { x: 0, y: 0 },
        trash: { x: 1, y: 1 },
        lamp: { x: 1, y: 0 },
        stationery: { x: 0, y: 1 },
      },
    },
  });
});

test("upgrading the three-object CHECK constraint preserves all saved data and seeds stationery only once", (t) => {
  const { dataDir, open } = fixture(t);
  const original = open();
  const layout = {
    folder: { x: 0.72, y: 0.81 },
    trash: { x: 0, y: 0.19 },
    lamp: { x: 0.26, y: 1 },
  };
  original.updateSettings({ theme: "walnut", layout });
  for (const location of ["desk", "folder", "trash"]) {
    const note = original.createNote({
      content: `保留 ${location}`,
      color: "sage",
      x: 0.31,
      y: 0.62,
    });
    original.updateNote(note.id, { location, rotation: -7 });
  }
  const expected = original.getBoard();
  original.close();

  const legacy = new DatabaseSync(join(dataDir, "board.sqlite"));
  try {
    legacy.exec(`
      DROP TABLE desk_objects;
      CREATE TABLE desk_objects (
        name TEXT PRIMARY KEY CHECK (name IN ('folder', 'trash', 'lamp')),
        x REAL NOT NULL CHECK (x >= 0 AND x <= 1),
        y REAL NOT NULL CHECK (y >= 0 AND y <= 1)
      );
    `);
    const insert = legacy.prepare(
      "INSERT INTO desk_objects (name, x, y) VALUES (?, ?, ?)",
    );
    for (const [name, { x, y }] of Object.entries(layout)) {
      insert.run(name, x, y);
    }
  } finally {
    legacy.close();
  }

  const migrated = open();
  assert.deepEqual(migrated.getBoard(), expected);
  expected.settings.layout.stationery = { x: 0.91, y: 0.23 };
  migrated.updateSettings({
    layout: { stationery: expected.settings.layout.stationery },
  });
  migrated.close();

  for (let reopen = 0; reopen < 2; reopen++) {
    const restored = open();
    assert.deepEqual(restored.getBoard(), expected);
    restored.close();
  }
});

test("independent clients update only supplied desk objects and theme", (t) => {
  const { open } = fixture(t);
  const first = open();
  const second = open();
  const third = open();
  const folder = { x: 0.2, y: 0.4 };
  const trash = { x: 0.6, y: 0.8 };
  const lamp = { x: 0.3, y: 0.7 };
  const stationery = { x: 0.9, y: 0.1 };

  first.updateSettings({ layout: { folder } });
  second.updateSettings({ theme: "walnut" });
  const afterTrash = third.updateSettings({ layout: { trash } });
  assert.equal(afterTrash.theme, "walnut");
  assert.deepEqual(afterTrash.layout.folder, folder);
  assert.deepEqual(afterTrash.layout.trash, trash);
  third.updateSettings({ layout: { stationery } });
  const expected = {
    theme: "ivory",
    layout: { folder, trash, lamp, stationery },
  };
  assert.deepEqual(
    second.updateSettings({ theme: "ivory", layout: { lamp } }),
    expected,
  );
  assert.deepEqual(first.getSettings(), expected);
  assert.deepEqual(third.getBoard().settings, expected);
});

test("invalid mixed settings updates reject the entire patch without changing saved state", (t) => {
  const { open } = fixture(t);
  const store = open();
  const saved = store.updateSettings({
    theme: "walnut",
    layout: {
      folder: { x: 0.2, y: 0.3 },
      trash: { x: 0.4, y: 0.5 },
      lamp: { x: 0.6, y: 0.7 },
      stationery: { x: 0.8, y: 0.9 },
    },
  });
  for (const layout of [
    null,
    [],
    "layout",
    {},
    { book: { x: 0.1, y: 0.2 } },
    { toString: { x: 0.1, y: 0.2 } },
    { folder: null },
    { folder: [] },
    { folder: {} },
    { folder: { x: 0.1 } },
    { folder: { y: 0.2 } },
    { folder: { x: 0.1, y: 0.2, z: 0 } },
    { folder: { x: "0.1", y: 0.2 } },
    { folder: { x: null, y: 0.2 } },
    { folder: { x: NaN, y: 0.2 } },
    { folder: { x: 0.1, y: Infinity } },
    { folder: { x: -0.01, y: 0.2 } },
    { folder: { x: 0.1, y: 1.01 } },
    { folder: { x: 0.9, y: 0.8 }, lamp: { x: 0.1, y: -1 } },
    { folder: { x: 0.9, y: 0.8 }, stationery: { x: 0.1, y: Infinity } },
    { folder: { x: 0.9, y: 0.8 }, stationery: { x: -0.01, y: 0.2 } },
    { folder: { x: 0.9, y: 0.8 }, stationery: { x: 0.1, y: 1.01 } },
    { folder: { x: 0.9, y: 0.8 }, stationery: { x: 0.1 } },
    { folder: { x: 0.9, y: 0.8 }, stationery: { x: 0.1, y: 0.2, z: 0 } },
    { stationery: { x: 0.9, y: 0.8 }, lamp: { x: 0.1, y: -1 } },
  ]) {
    invalid(() => store.updateSettings({ theme: "ivory", layout }));
    assert.deepEqual(store.getSettings(), saved);
  }
  for (const patch of [
    null,
    [],
    "settings",
    {},
    { theme: undefined },
    { theme: null },
    { theme: 1 },
    { theme: "unknown", layout: { folder: { x: 0.9, y: 0.8 } } },
    { theme: "ivory", layout: { folder: { x: 0.9, y: 0.8 } }, extra: true },
  ]) {
    invalid(() => store.updateSettings(patch));
    assert.deepEqual(store.getSettings(), saved);
  }
  store.close();
  assert.deepEqual(open().getSettings(), saved);
});

test("delayed position patches and content edits preserve each other across independent connections", (t) => {
  const { open, advance } = fixture(t);
  const editor = open();
  const dragger = open();
  const note = editor.createNote({ content: "before" });
  advance(1);
  editor.updateNote(note.id, {
    content: "edited while another client was dragging",
  });
  advance(1);
  const moved = dragger.updateNote(note.id, { x: 0.91, y: 0.08, rotation: -4 });
  assert.equal(moved.content, "edited while another client was dragging");
  advance(1);
  const edited = editor.updateNote(note.id, { content: "second edit" });
  assert.deepEqual([edited.x, edited.y, edited.rotation], [0.91, 0.08, -4]);
  assert.equal(edited.content, "second edit");
  assert.equal(edited.createdAt, note.createdAt);
});

test("trash-to-trash changes do not renew retention and expiry occurs at the exact elapsed boundary", (t) => {
  const { open, advance } = fixture(t);
  const store = open();
  const note = store.createNote({ content: "discarded" });
  const trashed = store.updateNote(note.id, { location: "trash" });
  advance(TRASH_RETENTION_MS / 2);
  const modified = store.updateNote(note.id, {
    location: "trash",
    content: "still discarded",
  });
  assert.equal(modified.trashedAt, trashed.trashedAt);
  advance(TRASH_RETENTION_MS / 2 - 1);
  assert.equal(store.getNote(note.id).content, "still discarded");
  advance(1);
  assert.deepEqual(store.listNotes({ location: "trash" }), []);
  missing(() => store.getNote(note.id));
  missing(() => store.updateNote(note.id, { location: "desk" }));
});

test("restoring clears the retention clock and a later trash transition starts a fresh 30 days", (t) => {
  const { open, advance } = fixture(t);
  const store = open();
  const note = store.createNote({ content: "keep for reference" });
  const firstTrash = store.updateNote(note.id, { location: "trash" });
  advance(TRASH_RETENTION_MS - 1);
  const restored = store.updateNote(note.id, { location: "folder" });
  assert.equal(restored.trashedAt, null);
  advance(TRASH_RETENTION_MS + 1);
  assert.equal(store.getNote(note.id).location, "folder");
  const secondTrash = store.updateNote(note.id, { location: "trash" });
  assert.notEqual(secondTrash.trashedAt, firstTrash.trashedAt);
  advance(TRASH_RETENTION_MS - 1);
  assert.equal(store.getNote(note.id).location, "trash");
  advance(1);
  missing(() => store.getNote(note.id));
});

test("startup removes trash that expired while stopped without affecting retained folder and desk notes", (t) => {
  const { open, advance } = fixture(t);
  const original = open();
  const expired = original.createNote({ content: "expired while offline" });
  original.updateNote(expired.id, { location: "trash" });
  const folder = original.createNote({ content: "reference" });
  original.updateNote(folder.id, { location: "folder" });
  const desk = original.createNote({ content: "continue here" });
  original.close();
  advance(TRASH_RETENTION_MS);
  const reopened = open();
  missing(() => reopened.getNote(expired.id));
  assert.deepEqual(
    new Set(reopened.listNotes().map((note) => note.id)),
    new Set([folder.id, desk.id]),
  );
  assert.equal(reopened.pruneExpired(), 0);
});

test("literal content search and location filters find only requested retained notes", (t) => {
  const { open } = fixture(t);
  const store = open();
  const folder = store.createNote({ content: "中文 work 100%_ready" });
  store.updateNote(folder.id, { location: "folder" });
  const desk = store.createNote({ content: "WORK 100 percent ready" });
  const trash = store.createNote({ content: "中文 work discarded" });
  store.updateNote(trash.id, { location: "trash" });
  assert.deepEqual(
    store.listNotes({ search: "%_" }).map((note) => note.id),
    [folder.id],
  );
  assert.deepEqual(
    store
      .listNotes({ location: "folder", search: "WORK" })
      .map((note) => note.id),
    [folder.id],
  );
  assert.deepEqual(
    store
      .listNotes({ location: "trash", search: "中文" })
      .map((note) => note.id),
    [trash.id],
  );
  assert.deepEqual(
    new Set(store.listNotes({ search: "work" }).map((note) => note.id)),
    new Set([folder.id, desk.id, trash.id]),
  );
});

test("invalid payloads are rejected without corrupting an existing note or settings", (t) => {
  const { open } = fixture(t);
  const store = open();
  const note = store.createNote({ content: "valid" });
  const settings = store.getSettings();
  for (const payload of [
    null,
    [],
    "text",
    {},
    { content: 12 },
    { content: null },
    { content: "x", title: "not a field" },
    { content: "x", location: "trash" },
  ]) {
    invalid(() => store.createNote(payload));
  }
  for (const patch of [
    {},
    { content: null },
    { x: -0.001 },
    { x: 1.001 },
    { x: "0.5" },
    { y: NaN },
    { y: null },
    { rotation: Infinity },
    { rotation: 181 },
    { location: "done" },
    { color: "purple" },
    { trashedAt: "2026-01-01T00:00:00.000Z" },
    { id: "replacement" },
  ]) {
    invalid(() => store.updateNote(note.id, patch));
  }
  invalid(() => store.updateSettings({ theme: "unknown" }));
  invalid(() => store.updateSettings({ theme: "ivory", extra: true }));
  invalid(() => store.listNotes({ location: "unknown" }));
  invalid(() => store.listNotes({ search: 123 }));
  missing(() => store.updateNote("missing", { content: "x" }));
  assert.deepEqual(store.getNote(note.id), note);
  assert.deepEqual(store.getSettings(), settings);
});

test("content accepts empty text and the exact UTF-8 size limit, rejecting larger multibyte text", (t) => {
  const { open } = fixture(t);
  const store = open();
  assert.equal(store.createNote({ content: "" }).content, "");
  const limitText =
    "紙".repeat(Math.floor(MAX_CONTENT_BYTES / 3)) +
    "a".repeat(MAX_CONTENT_BYTES % 3);
  const note = store.createNote({ content: limitText });
  assert.equal(note.content, limitText);
  invalid(() => store.createNote({ content: `${limitText}a` }));
  invalid(() => store.updateNote(note.id, { content: `${limitText}紙` }));
  assert.equal(store.getNote(note.id).content, limitText);
});

const upright = {
  position: [4.7, 0.2, 0],
  rotation: [0, 0, 0, 1],
  fallen: false,
};
const fallen = {
  position: [-12, -4, 9],
  rotation: [0.6, 0, 0, 0.8],
  fallen: true,
};

test("3D placements survive reopening and synchronize only desk note coordinates", (t) => {
  const { open, advance } = fixture(t);
  const original = open();
  const note = original.createNote({ content: "paper" });
  advance(1);
  const patch = { lamp: upright, trash: fallen, [note.id]: upright };
  assert.deepEqual(original.updatePoses(patch), patch);
  original.close();

  const store = open();
  assert.deepEqual(store.getBoard().settings.poses, patch);
  const moved = store.getNote(note.id);
  assert.ok(Math.abs(moved.x - 0.75) < 1e-9);
  assert.equal(moved.y, 0.5);
  assert.equal(moved.updatedAt, note.updatedAt);
  const edited = store.updateNote(note.id, { content: "modified" });
  store.updateSettings({ theme: "walnut" });
  assert.deepEqual(store.getSettings().poses, patch);
  store.updatePoses({ [note.id]: fallen });
  assert.deepEqual(store.getNote(note.id), {
    ...edited,
    x: 0,
    y: 1,
  });
  store.updateSettings({ layout: { lamp: { x: 1, y: 1 } } });
  store.updateNote(note.id, { x: 0.25 });
  assert.deepEqual(store.getSettings().poses, { trash: fallen });
});

test("rotating a desk note updates its angle and the pose yaw without losing its position", (t) => {
  const { open } = fixture(t);
  const store = open();
  const note = store.createNote({ content: "turn" });
  const pose = {
    position: [3.1, 0.026, -2.4],
    rotation: [0, 0, 0, 1],
    fallen: false,
  };
  store.updatePoses({ [note.id]: pose });
  const turned = store.updateNote(note.id, { rotation: 90 });
  assert.equal(turned.rotation, 90);
  const saved = store.getSettings().poses[note.id];
  assert.deepEqual(saved.position, pose.position);
  assert.ok(Math.abs(saved.rotation[1] - Math.sin(Math.PI / 4)) < 1e-9);
  assert.ok(Math.abs(saved.rotation[3] - Math.cos(Math.PI / 4)) < 1e-9);
  store.updateNote(note.id, { x: 0.25 });
  assert.equal(store.getSettings().poses, undefined);
});

test("stale pose batches skip stored and missing papers without changing retention", (t) => {
  const { open, advance } = fixture(t);
  const store = open();
  const id = store.createNote({ content: "paper" }).id;
  for (const location of ["folder", "trash"]) {
    store.updatePoses({ [id]: fallen });
    const stored = store.updateNote(id, { location });
    advance(1000);
    assert.deepEqual(
      store.updatePoses({ [id]: upright, missing: fallen, trash: upright }),
      { trash: upright },
    );
    assert.deepEqual(store.getNote(id), stored);
    assert.deepEqual(store.getSettings().poses, { trash: upright });
    store.updateNote(id, { location: "desk" });
    assert.deepEqual(store.getSettings().poses, { trash: upright });
  }
});

test("invalid pose batches leave both world poses and normalized coordinates intact", (t) => {
  const store = fixture(t).open();
  const id = store.createNote({ content: "paper" }).id;
  store.updatePoses({ lamp: upright });
  const saved = store.getBoard();
  for (const pose of [
    null,
    {},
    [],
    { ...upright, fallen: 1 },
    { ...upright, velocity: [0, 0, 0] },
    { ...upright, rotation: [0, 0, 0] },
    { ...upright, rotation: [0, 0, 0, 0] },
    { ...upright, rotation: [Number.NaN, 0, 0, 1] },
    { ...upright, position: [0, Infinity, 1] },
    { ...upright, position: [0, 1] },
  ]) {
    invalid(() => store.updatePoses({ [id]: fallen, lamp: pose }));
    assert.deepEqual(store.getBoard(), saved);
  }
  for (const payload of [null, "x", [], {}])
    invalid(() => store.updatePoses(payload));
});

test("HTTP pose patch accepts JSON on loopback and is visible on next board read", async (t) => {
  const { createApp } = await import("./index.mjs");
  const store = fixture(t).open();
  const server = createApp({ store }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) =>
    server.once("listening", resolve).once("error", reject),
  );
  try {
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const patch = async (body) =>
      fetch(base + "/poses", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const saved = { lamp: upright, trash: fallen };
    assert.deepEqual(await (await patch(saved)).json(), saved);
    assert.equal((await patch({ lamp: null })).status, 400);
    assert.deepEqual(
      (await (await fetch(base + "/board")).json()).settings.poses,
      saved,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
