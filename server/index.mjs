import express from "express";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createStore, StoreError } from "./store.mjs";

const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LOOPBACK_HOSTS = { localhost: true, "127.0.0.1": true, "[::1]": true };
const WRITE_METHODS = { POST: true, PATCH: true, PUT: true, DELETE: true };

function allowedOrigin(origin, host) {
  try {
    const url = new URL(origin);
    if (url.origin !== origin || !["http:", "https:"].includes(url.protocol))
      return false;
    if (!Object.hasOwn(LOOPBACK_HOSTS, url.hostname)) return false;
    return (
      url.host === host || (url.protocol === "http:" && url.port === "5173")
    );
  } catch {
    return false;
  }
}

export function createApp({
  store = createStore(),
  distDir = join(PROJECT_ROOT, "dist"),
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.locals.store = store;

  app.use((req, res, next) => {
    const host = req.headers.host;
    try {
      // Restrict the complete authority, not only URL's normalized hostname.
      // This excludes paths, credentials, alternate numeric IP forms, and encoded hosts.
      const authority =
        typeof host === "string"
          ? /^(\[[^\]]+\]|[a-z\d.-]+)(?::(\d{1,5}))?$/i.exec(host)
          : null;
      if (!authority) throw new Error("Invalid Host header.");
      const hostname = authority[1].toLowerCase();
      const parsed = new URL(`http://${host}`);
      if (
        !Object.hasOwn(LOOPBACK_HOSTS, hostname) ||
        parsed.hostname !== hostname
      ) {
        throw new Error("Non-loopback Host header.");
      }
    } catch {
      return res
        .status(403)
        .json({ error: "A valid loopback Host header is required." });
    }
    next();
  });

  app.use("/api", (req, res, next) => {
    const origin = req.get("origin");
    const permitted = origin && allowedOrigin(origin, req.get("host"));
    if (permitted) {
      res.set("Access-Control-Allow-Origin", origin);
      res.vary("Origin");
      res.set("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
      res.set("Access-Control-Allow-Headers", "Content-Type");
    }
    if (req.method === "OPTIONS") {
      if (!permitted)
        return res
          .status(400)
          .json({ error: "Cross-origin requests are not permitted." });
      return res.sendStatus(204);
    }
    if (Object.hasOwn(WRITE_METHODS, req.method)) {
      if (origin && !permitted) {
        return res
          .status(400)
          .json({ error: "Cross-origin writes are not permitted." });
      }
      if (!req.is("application/json")) {
        return res
          .status(400)
          .json({ error: "Writes require Content-Type: application/json." });
      }
    }
    next();
  });
  // A 1 MiB note may need up to 6 MiB when represented using JSON escape sequences.
  app.use("/api", express.json({ limit: "8mb" }));

  app.get("/api/board", (_req, res) => {
    res.set("Cache-Control", "no-store").json(store.getBoard());
  });
  app.post("/api/notes", (req, res) => {
    res.status(201).json(store.createNote(req.body));
  });
  app.patch("/api/notes/:id", (req, res) => {
    res.json(store.updateNote(req.params.id, req.body));
  });
  app.patch("/api/settings", (req, res) => {
    res.json(store.updateSettings(req.body));
  });
  app.patch("/api/poses", (req, res) => {
    res.json(store.updatePoses(req.body));
  });
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API route not found." });
  });

  if (existsSync(join(distDir, "index.html"))) {
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.method !== "GET" || !req.accepts("html")) return next();
      res.sendFile(resolve(distDir, "index.html"));
    });
  }
  app.use((_req, res) => res.status(404).json({ error: "Route not found." }));
  app.use((error, _req, res, _next) => {
    const malformedBody =
      error.type === "entity.parse.failed" ||
      error.type === "entity.too.large" ||
      error.type === "encoding.unsupported" ||
      error.type === "charset.unsupported";
    const status =
      error instanceof StoreError ? error.status : malformedBody ? 400 : 500;
    if (status === 500) console.error(error);
    const message =
      error instanceof StoreError
        ? error.message
        : malformedBody
          ? "Invalid JSON body, unsupported encoding, or payload too large."
          : "Unable to complete the request.";
    res.status(status).json({ error: message });
  });
  return app;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const port = Number(process.env.PORT ?? 4317);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("PORT must be an integer between 1 and 65535.");
    process.exitCode = 1;
  } else {
    const app = createApp();
    const server = app.listen(port, "127.0.0.1", () => {
      console.log(`Personal board: http://127.0.0.1:${port}`);
    });
    server.on("error", (error) => {
      console.error(`Unable to start personal board: ${error.message}`);
      app.locals.store.close();
      process.exitCode = 1;
    });
    const stop = () => {
      server.close(() => app.locals.store.close());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }
}
