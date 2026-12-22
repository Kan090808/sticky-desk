import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_CONTENT_BYTES = 1024 * 1024;
const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LOCATIONS = { desk: true, folder: true, trash: true };
const COLORS = { cream: true, sage: true, rose: true, blue: true };
const THEMES = { oak: true, walnut: true, ivory: true };
const SETTINGS_FIELDS = { theme: true, layout: true };
const DESK_OBJECTS = {
  folder: true,
  trash: true,
  lamp: true,
  stationery: true,
};
const POSITION_FIELDS = { x: true, y: true };
const CREATE_FIELDS = { content: true, color: true, x: true, y: true };
const UPDATE_FIELDS = {
  content: true,
  location: true,
  x: true,
  y: true,
  rotation: true,
  color: true,
};

export class StoreError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "StoreError";
    this.status = status;
  }
}

function validateObject(value, fields) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new StoreError("Payload must be a JSON object.");
  }
  for (const field of Object.keys(value)) {
    if (!Object.hasOwn(fields, field))
      throw new StoreError(`Unknown field: ${field}.`);
  }
}

function validateNote(payload, creating = false) {
  validateObject(payload, creating ? CREATE_FIELDS : UPDATE_FIELDS);
  if (creating && !Object.hasOwn(payload, "content")) {
    throw new StoreError("content is required.");
  }
  if (!creating && Object.keys(payload).length === 0) {
    throw new StoreError("Provide at least one field to update.");
  }
  for (const [field, value] of Object.entries(payload)) {
    if (
      field === "content" &&
      (typeof value !== "string" ||
        Buffer.byteLength(value, "utf8") > MAX_CONTENT_BYTES)
    ) {
      throw new StoreError(
        "content must be text no larger than 1 MiB in UTF-8.",
      );
    }
    if (
      field === "location" &&
      (typeof value !== "string" || !Object.hasOwn(LOCATIONS, value))
    ) {
      throw new StoreError("location must be desk, folder, or trash.");
    }
    if (
      field === "color" &&
      (typeof value !== "string" || !Object.hasOwn(COLORS, value))
    ) {
      throw new StoreError("color must be cream, sage, rose, or blue.");
    }
    if (
      (field === "x" || field === "y") &&
      (typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > 1)
    ) {
      throw new StoreError(`${field} must be a finite number between 0 and 1.`);
    }
    if (
      field === "rotation" &&
      (typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < -180 ||
        value > 180)
    ) {
      throw new StoreError(
        "rotation must be a finite number between -180 and 180 degrees.",
      );
    }
  }
}

function validatePose(pose) {
  validateObject(pose, { position: true, rotation: true, fallen: true });
  const { position, rotation, fallen } = pose;
  if (
    !Array.isArray(position) ||
    position.length !== 3 ||
    !position.every(Number.isFinite) ||
    !Array.isArray(rotation) ||
    rotation.length !== 4 ||
    !rotation.every(Number.isFinite) ||
    Math.abs(Math.hypot(...rotation) - 1) > 0.001 ||
    typeof fallen !== "boolean"
  ) {
    throw new StoreError(
      "A pose needs a finite position, unit quaternion and boolean fallen flag.",
    );
  }
}

// Keep the CLI's normalized coordinates in sync with the world-space paper bounds.
function normalized(value, halfExtent) {
  return Math.min(1, Math.max(0, (value + halfExtent) / (2 * halfExtent)));
}

function validateSettings(payload) {
  validateObject(payload, SETTINGS_FIELDS);
  if (Object.keys(payload).length === 0) {
    throw new StoreError("Provide at least one field to update.");
  }
  if (
    Object.hasOwn(payload, "theme") &&
    (typeof payload.theme !== "string" || !Object.hasOwn(THEMES, payload.theme))
  ) {
    throw new StoreError("theme must be oak, walnut, or ivory.");
  }
  if (Object.hasOwn(payload, "layout")) {
    validateObject(payload.layout, DESK_OBJECTS);
    if (Object.keys(payload.layout).length === 0) {
      throw new StoreError("Provide at least one desk object to update.");
    }
    for (const position of Object.values(payload.layout)) {
      validateObject(position, POSITION_FIELDS);
      for (const axis of ["x", "y"]) {
        if (
          !Object.hasOwn(position, axis) ||
          typeof position[axis] !== "number" ||
          !Number.isFinite(position[axis]) ||
          position[axis] < 0 ||
          position[axis] > 1
        ) {
          throw new StoreError(
            `${axis} must be a finite number between 0 and 1.`,
          );
        }
      }
    }
  }
}

export function createStore({
  dataDir = process.env.BOARD_DATA_DIR || join(PROJECT_ROOT, "data"),
  now = Date.now,
  pruneIntervalMs = 60_000,
} = {}) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "board.sqlite"));
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS notes (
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
    CREATE INDEX IF NOT EXISTS notes_trash_expiry ON notes (trashedAt) WHERE location = 'trash';
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      theme TEXT NOT NULL CHECK (theme IN ('oak', 'walnut', 'ivory'))
    );
    INSERT OR IGNORE INTO settings (id, theme) VALUES (1, 'oak');
    CREATE TABLE IF NOT EXISTS desk_poses (
      id TEXT PRIMARY KEY,
      pose TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS desk_objects (
      name TEXT PRIMARY KEY CHECK (name IN ('folder', 'trash', 'lamp', 'stationery')),
      x REAL NOT NULL CHECK (x >= 0 AND x <= 1),
      y REAL NOT NULL CHECK (y >= 0 AND y <= 1)
    );
  `);
  transaction(() => {
    const { sql } = db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'desk_objects'",
      )
      .get();
    if (!sql.includes("'stationery'")) {
      // SQLite cannot alter a CHECK constraint; rebuild atomically without reseeding positions.
      db.exec(`
        ALTER TABLE desk_objects RENAME TO desk_objects_legacy;
        CREATE TABLE desk_objects (
          name TEXT PRIMARY KEY CHECK (name IN ('folder', 'trash', 'lamp', 'stationery')),
          x REAL NOT NULL CHECK (x >= 0 AND x <= 1),
          y REAL NOT NULL CHECK (y >= 0 AND y <= 1)
        );
        INSERT INTO desk_objects (name, x, y)
          SELECT name, x, y FROM desk_objects_legacy;
        DROP TABLE desk_objects_legacy;
      `);
    }
    db.exec(`
      INSERT OR IGNORE INTO desk_objects (name, x, y) VALUES
        ('folder', 0, 0), ('trash', 1, 1), ('lamp', 1, 0), ('stationery', 0, 1);
    `);
  });

  const prune = db.prepare(
    "DELETE FROM notes WHERE location = 'trash' AND trashedAt <= ?",
  );
  const get = db.prepare("SELECT * FROM notes WHERE id = ?");
  const count = db.prepare("SELECT COUNT(*) AS total FROM notes");
  const insert = db.prepare(`INSERT INTO notes
    (id, content, location, x, y, rotation, color, createdAt, updatedAt, trashedAt)
    VALUES (?, ?, 'desk', ?, ?, ?, ?, ?, ?, NULL)`);
  const readSettings = db.prepare("SELECT theme FROM settings WHERE id = 1");
  const setTheme = db.prepare("UPDATE settings SET theme = ? WHERE id = 1");
  const readLayout = db.prepare("SELECT name, x, y FROM desk_objects");
  const readPoses = db.prepare("SELECT id, pose FROM desk_poses");
  const removePose = db.prepare("DELETE FROM desk_poses WHERE id = ?");
  const readPose = db.prepare("SELECT pose FROM desk_poses WHERE id = ?");
  const savePose = db.prepare(
    "INSERT INTO desk_poses (id, pose) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET pose = excluded.pose",
  );
  const placePaper = db.prepare(
    "UPDATE notes SET x = ?, y = ? WHERE id = ? AND location = 'desk'",
  );
  const setPosition = db.prepare(
    "UPDATE desk_objects SET x = ?, y = ? WHERE name = ?",
  );
  let closed = false;
  let timer;

  function pruneExpired() {
    return Number(
      prune.run(new Date(now() - TRASH_RETENTION_MS).toISOString()).changes,
    );
  }

  function transaction(action) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function requireNote(id) {
    if (typeof id !== "string" || id.length === 0)
      throw new StoreError("A note id is required.");
    const note = get.get(id);
    if (!note)
      throw new StoreError(
        "Note not found or its trash retention period has expired.",
        404,
      );
    return { ...note };
  }

  function readCompleteSettings() {
    const layout = {};
    for (const { name, x, y } of readLayout.all()) {
      layout[name] = { x, y };
    }
    const settings = { ...readSettings.get(), layout };
    const poses = readPoses.all();
    if (poses.length) {
      settings.poses = Object.fromEntries(
        poses.map(({ id, pose }) => [id, JSON.parse(pose)]),
      );
    }
    return settings;
  }

  const store = {
    pruneExpired,
    listNotes({ location = "all", search = "" } = {}) {
      if (
        location !== "all" &&
        (typeof location !== "string" || !Object.hasOwn(LOCATIONS, location))
      ) {
        throw new StoreError("location must be desk, folder, trash, or all.");
      }
      if (typeof search !== "string")
        throw new StoreError("search must be text.");
      pruneExpired();
      // instr treats user search as literal text, not SQL LIKE wildcard syntax.
      return db
        .prepare(
          `SELECT * FROM notes
        WHERE (? = 'all' OR location = ?) AND instr(lower(content), lower(?)) > 0
        ORDER BY createdAt, id`,
        )
        .all(location, location, search)
        .map((note) => ({ ...note }));
    },
    getNote(id) {
      pruneExpired();
      return requireNote(id);
    },
    createNote(payload) {
      validateNote(payload, true);
      return transaction(() => {
        pruneExpired();
        const index = Number(count.get().total);
        const timestamp = new Date(now()).toISOString();
        const id = randomUUID();
        const x = payload.x ?? 0.24 + ((index * 0.173) % 0.48);
        const y = payload.y ?? 0.23 + ((index * 0.137) % 0.48);
        const rotation = ((index * 7) % 13) - 6;
        insert.run(
          id,
          payload.content,
          x,
          y,
          rotation,
          payload.color ?? "cream",
          timestamp,
          timestamp,
        );
        return requireNote(id);
      });
    },
    updateNote(id, patch) {
      validateNote(patch);
      return transaction(() => {
        pruneExpired();
        const current = requireNote(id);
        const timestamp = new Date(now()).toISOString();
        const fields = Object.keys(patch);
        const values = Object.values(patch);
        const clearsPose = fields.some((key) =>
          ["location", "x", "y"].includes(key),
        );
        if (clearsPose) {
          removePose.run(id);
        }
        if (
          Object.hasOwn(patch, "location") &&
          patch.location !== current.location
        ) {
          fields.push("trashedAt");
          values.push(patch.location === "trash" ? timestamp : null);
        }
        fields.push("updatedAt");
        values.push(timestamp);
        // Only write supplied fields: a delayed position patch cannot clobber a content edit.
        db.prepare(
          `UPDATE notes SET ${fields.map((field) => `${field} = ?`).join(", ")} WHERE id = ?`,
        ).run(...values, id);
        // A paper's yaw lives on the note; keep an existing settled pose's
        // yaw in step without discarding its world position or stack height.
        if (!clearsPose && Object.hasOwn(patch, "rotation")) {
          const saved = readPose.get(id);
          if (saved) {
            const pose = JSON.parse(saved.pose);
            const half = (patch.rotation * Math.PI) / 360;
            pose.rotation = [0, Math.sin(half), 0, Math.cos(half)];
            savePose.run(id, JSON.stringify(pose));
          }
        }
        return requireNote(id);
      });
    },
    getSettings() {
      pruneExpired();
      return readCompleteSettings();
    },
    updateSettings(payload) {
      validateSettings(payload);
      return transaction(() => {
        pruneExpired();
        if (Object.hasOwn(payload, "theme")) setTheme.run(payload.theme);
        if (Object.hasOwn(payload, "layout")) {
          for (const [name, { x, y }] of Object.entries(payload.layout)) {
            setPosition.run(x, y, name);
            removePose.run(name);
          }
        }
        return readCompleteSettings();
      });
    },
    updatePoses(payload) {
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new StoreError("Expected an object mapping desk IDs to poses.");
      }
      const entries = Object.entries(payload);
      if (!entries.length) throw new StoreError("Provide at least one pose.");
      for (const [, pose] of entries) validatePose(pose);
      return transaction(() => {
        pruneExpired();
        const applied = [];
        for (const [id, pose] of entries) {
          if (!Object.hasOwn(DESK_OBJECTS, id)) {
            const [x, , z] = pose.position;
            // A paper may have been filed or discarded while the simulation settled.
            const result = placePaper.run(
              normalized(x, 9.4),
              normalized(z, 5.15),
              id,
            );
            if (!result.changes) continue;
          }
          savePose.run(id, JSON.stringify(pose));
          applied.push([id, pose]);
        }
        return Object.fromEntries(applied);
      });
    },
    getBoard() {
      return { notes: store.listNotes(), settings: store.getSettings() };
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      db.close();
    },
  };

  pruneExpired();
  if (pruneIntervalMs > 0) {
    timer = setInterval(() => {
      try {
        pruneExpired();
      } catch (error) {
        console.error("Unable to prune expired notes:", error.message);
      }
    }, pruneIntervalMs);
    timer.unref();
  }
  return store;
}
