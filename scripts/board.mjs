#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createStore, MAX_CONTENT_BYTES } from "../server/store.mjs";

const HELP = `Personal board — local read/add interface

Usage:
  node scripts/board.mjs list [--location desk|folder|trash|all] [--search text]
  node scripts/board.mjs add --content text [--color cream|sage|rose|blue]
  node scripts/board.mjs add --stdin [--color cream|sage|rose|blue]
  node scripts/board.mjs --help

List and add return JSON on stdout. Errors go to stderr with a nonzero exit.
Only list and add are supported: existing notes cannot be edited, moved, or deleted.
Content is Markdown text; no title is required. --stdin preserves text and newlines.
The UTF-8 content limit is 1 MiB. New notes are placed on the desk.
The shared SQLite database is in BOARD_DATA_DIR or the project's data directory.
The web server does not need to be running. Expired trash is pruned on every access.
Trash retains notes for exactly 30 elapsed days; coordinates are not work statuses.
`;

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_CONTENT_BYTES)
      throw new Error("stdin content exceeds the 1 MiB UTF-8 limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    process.stdout.write(HELP);
    return;
  }
  const command = args.shift();
  if (command !== "list" && command !== "add") {
    throw new Error(
      "Only list and add commands are supported. Use --help for usage.",
    );
  }
  const options =
    command === "list"
      ? {
          location: { type: "string" },
          search: { type: "string" },
          help: { type: "boolean", short: "h" },
        }
      : {
          content: { type: "string" },
          stdin: { type: "boolean" },
          color: { type: "string" },
          help: { type: "boolean", short: "h" },
        };
  const { values } = parseArgs({
    args,
    options,
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  let payload;
  if (command === "add") {
    const hasContent = Object.hasOwn(values, "content");
    if (hasContent === Boolean(values.stdin)) {
      throw new Error("add requires exactly one of --content text or --stdin.");
    }
    payload = { content: values.stdin ? await readStdin() : values.content };
    if (Object.hasOwn(values, "color")) payload.color = values.color;
  }
  const store = createStore();
  try {
    const result =
      command === "list"
        ? store.listNotes({
            location: values.location ?? "all",
            search: values.search ?? "",
          })
        : store.createNote(payload);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    store.close();
  }
}

main().catch((error) => {
  process.stderr.write(`board: ${error.message}\n`);
  process.exitCode = 1;
});
