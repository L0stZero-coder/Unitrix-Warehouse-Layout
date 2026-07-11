import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");
const viteBin = path.join(projectRoot, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite");

const processes = [
  {
    name: "api",
    command: process.execPath,
    args: ["server/index.js"],
    env: { PORT: "5177" },
  },
  {
    name: "web",
    command: viteBin,
    args: ["--host", "0.0.0.0", "--port", "5176"],
    env: {},
  },
].map(startProcess);

let shuttingDown = false;

process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);

function startProcess({ name, command, args, env }) {
  const useShell = process.platform === "win32";
  const child = spawn(useShell ? [command, ...args].map(windowsQuote).join(" ") : command, useShell ? [] : args, {
    cwd: projectRoot,
    env: { ...process.env, ...env },
    shell: useShell,
    stdio: ["inherit", "pipe", "pipe"],
    windowsHide: true,
  });

  child.stdout.on("data", (chunk) => writeOutput(name, chunk));
  child.stderr.on("data", (chunk) => writeOutput(name, chunk));
  child.on("exit", (code) => {
    if (!shuttingDown && code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
      stopAll();
    }
  });

  return child;
}

function windowsQuote(value) {
  return `"${String(value).replace(/"/g, '\\"')}"`;
}

function writeOutput(name, chunk) {
  String(chunk)
    .split(/\r?\n/)
    .filter(Boolean)
    .forEach((line) => console.log(`[${name}] ${line}`));
}

function stopAll() {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  processes.forEach((child) => {
    if (!child.killed) {
      child.kill();
    }
  });
}
