import { spawn } from "node:child_process";

const children = [];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  process.exitCode = code;
}
for (const [command, args] of [
  [process.execPath, ["--watch", "server/index.mjs"]],
  [process.execPath, ["node_modules/vite/bin/vite.js"]],
]) {
  const child = spawn(command, args, { stdio: "inherit", env: process.env });
  children.push(child);
  child.on("error", (error) => {
    console.error(error.message);
    stop(1);
  });
  child.on("exit", (code, signal) => {
    if (!stopping) stop(signal ? 1 : (code ?? 1));
  });
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
