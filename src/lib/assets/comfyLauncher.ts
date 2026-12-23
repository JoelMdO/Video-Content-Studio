import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DATA_DIR, ensureDir } from "../config";
import { comfyCheckpoint, comfyUrl, imageIsMocked } from "./comfy";

/**
 * Starts and stops the local ComfyUI from the studio, so Joel never runs a script.
 * Only a fixed command is run: <install>/.venv/bin/python main.py --listen <loopback> --port <port of COMFYUI_URL>.
 * Nothing from a request reaches the command; the install folder comes from COMFYUI_DIR or the default.
 */

/** The ComfyUI folder (the one holding main.py and .venv). Read when used. */
export const comfyInstallDir = () =>
  path.resolve(/*turbopackIgnore: true*/ process.env.COMFYUI_DIR || path.join(os.homedir(), "ComfyUI-Installs", "Comfy", "ComfyUI"));

const pythonPath = (dir: string) => path.join(dir, ".venv", "bin", "python");
const pidFile = () => path.join(DATA_DIR, "comfyui.pid");
export const comfyLogPath = () => path.join(DATA_DIR, "logs", "comfyui.log");

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const PROBE_TIMEOUT_MS = 2000;

// Survives hot reloads in dev; the pid file survives server restarts.
const state = globalThis as unknown as { __comfyExit?: string | null };

export type ComfyStatus = {
  mocked: boolean;
  url: string;
  /** COMFYUI_URL points at this Mac, so the studio may start ComfyUI. */
  local: boolean;
  /** ComfyUI answers at the URL. */
  running: boolean;
  installDir: string;
  installFound: boolean;
  checkpoint: string;
  /** Whether ComfyUI (or its checkpoints folder) has the model; null when it could not be checked. */
  modelFound: boolean | null;
  /** A ComfyUI started from the studio is alive (so the studio may stop it). */
  startedByApp: boolean;
  /** Started from the studio, alive, not answering yet (loading). */
  starting: boolean;
  /** Why the last ComfyUI started from the studio ended, if it did. */
  exited: string | null;
  logPath: string;
};

async function probe(url: string, pathname: string) {
  try {
    const res = await fetch(`${url}${pathname}`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), cache: "no-store" });
    return res.ok ? res : null;
  } catch {
    return null;
  }
}

function urlParts() {
  const url = new URL(comfyUrl());
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return { host: url.hostname, port, local: url.protocol === "http:" && LOOPBACK.has(url.hostname) };
}

/** The pid of a ComfyUI started from the studio, if that process is still alive and is ComfyUI. */
function ourPid(): number | null {
  let pid: number;
  try {
    pid = Number(JSON.parse(fs.readFileSync(pidFile(), "utf8")).pid);
  } catch {
    return null;
  }
  if (!Number.isInteger(pid) || pid <= 1) return null;
  try {
    process.kill(pid, 0);
    // a reused pid belongs to another program: only a main.py process counts
    const command = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
    if (command.includes("main.py")) return pid;
  } catch {
    // not alive
  }
  fs.rmSync(pidFile(), { force: true });
  return null;
}

async function modelInstalled(running: boolean, dir: string, checkpoint: string): Promise<boolean | null> {
  if (running) {
    const res = await probe(comfyUrl(), "/object_info/CheckpointLoaderSimple");
    if (!res) return null;
    try {
      const info = (await res.json()) as { CheckpointLoaderSimple?: { input?: { required?: { ckpt_name?: [string[]] } } } };
      const names = info.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
      return Array.isArray(names) ? names.includes(checkpoint) : null;
    } catch {
      return null;
    }
  }
  return fs.existsSync(path.join(dir, "models", "checkpoints", checkpoint));
}

export async function comfyStatus(): Promise<ComfyStatus> {
  const dir = comfyInstallDir();
  const checkpoint = comfyCheckpoint();
  const base = {
    url: comfyUrl(), installDir: dir, checkpoint, logPath: comfyLogPath(),
    installFound: fs.existsSync(path.join(dir, "main.py")) && fs.existsSync(pythonPath(dir)),
  };
  if (imageIsMocked()) {
    return { ...base, mocked: true, local: false, running: false, modelFound: null, startedByApp: false, starting: false, exited: null };
  }
  const { local } = urlParts();
  const running = !!(await probe(base.url, "/system_stats"));
  const pid = local ? ourPid() : null;
  return {
    ...base, mocked: false, local, running,
    modelFound: await modelInstalled(running, dir, checkpoint),
    startedByApp: pid !== null,
    starting: pid !== null && !running,
    exited: pid === null ? (state.__comfyExit ?? null) : null,
  };
}

/** Starts ComfyUI in the background (it keeps running if the studio restarts). Returns at once; poll comfyStatus. */
export async function startComfy(): Promise<ComfyStatus> {
  if (imageIsMocked()) throw new Error("AI_PROVIDER=mock: sketches use a placeholder image, ComfyUI is not needed.");
  const { host, port, local } = urlParts();
  if (!local) throw new Error(`COMFYUI_URL (${comfyUrl()}) is not on this Mac, so the studio cannot start ComfyUI. Start it there.`);
  const now = await comfyStatus();
  if (now.running || now.startedByApp) return now;
  if (!now.installFound) {
    throw new Error(`ComfyUI was not found in ${now.installDir} (it needs main.py and .venv/bin/python). Set COMFYUI_DIR in .env.local to your ComfyUI folder.`);
  }

  ensureDir(path.dirname(comfyLogPath()));
  const log = fs.openSync(comfyLogPath(), "a");
  fs.writeSync(log, `\n--- started from the studio ${new Date().toISOString()} ---\n`);
  const listen = host === "localhost" ? "127.0.0.1" : host.replace(/^\[|\]$/g, "");
  const child = spawn(pythonPath(now.installDir), ["main.py", "--listen", listen, "--port", port], {
    cwd: now.installDir, detached: true, stdio: ["ignore", log, log],
  });
  fs.closeSync(log);
  state.__comfyExit = null;
  child.on("error", (e) => {
    state.__comfyExit = `ComfyUI could not start: ${e.message}`;
    console.error("[comfyLauncher] start failed: %s", e.message);
  });
  child.on("exit", (code, signal) => {
    state.__comfyExit = signal === "SIGTERM" ? "ComfyUI was stopped." : `ComfyUI stopped (${signal ?? `exit code ${code}`}). See ${comfyLogPath()}.`;
    console.log("[comfyLauncher] exited code=%s signal=%s", code, signal);
  });
  child.unref();
  if (!child.pid) throw new Error("ComfyUI could not start: no process was created.");
  fs.writeFileSync(pidFile(), JSON.stringify({ pid: child.pid, startedAt: Date.now() }));
  console.log("[comfyLauncher] started pid=%d port=%s", child.pid, port);
  return { ...now, startedByApp: true, starting: true, exited: null };
}

/** Stops only a ComfyUI the studio started (frees its memory). */
export async function stopComfy(): Promise<ComfyStatus> {
  const pid = ourPid();
  if (pid === null) throw new Error("This ComfyUI was not started from the studio: stop it where it was started.");
  process.kill(pid, "SIGTERM");
  fs.rmSync(pidFile(), { force: true });
  state.__comfyExit = "ComfyUI was stopped.";
  console.log("[comfyLauncher] stopped pid=%d", pid);
  return comfyStatus();
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Joel asked for a button that starts ComfyUI on the Assets stage, so he never runs a script.
// Impact     : New module. Spawns a fixed command (install .venv python + main.py on the loopback port of COMFYUI_URL), detached,
//              logging to DATA_DIR/logs/comfyui.log; pid kept in DATA_DIR/comfyui.pid. Stops only the process it started.
