import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DATA_DIR } from "../config";
import { managedProcess } from "../process";
import { comfyCheckpoint, comfyUrl, imageIsMocked } from "./comfy";
import type { ComfyStatus } from "./comfyView";

/**
 * Starts and stops the local ComfyUI from the studio, so Joel never runs a script.
 * Only a fixed command is run: <install>/.venv/bin/python main.py --listen <loopback> --port <port of COMFYUI_URL>.
 * Nothing from a request reaches the command; the install folder comes from COMFYUI_DIR or the default.
 * Process rules (one start, own pid only, minimal env, capped log) live in ../process.
 */

/** The ComfyUI folder (the one holding main.py and .venv). Read when used. */
export const comfyInstallDir = () =>
  path.resolve(/*turbopackIgnore: true*/ process.env.COMFYUI_DIR || path.join(os.homedir(), "ComfyUI-Installs", "Comfy", "ComfyUI"));

const pythonPath = (dir: string) => path.join(dir, ".venv", "bin", "python");
export const comfyPidFile = () => path.join(DATA_DIR, "comfyui.pid");
export const comfyLogPath = () => path.join(DATA_DIR, "logs", "comfyui.log");
const proc = managedProcess("ComfyUI", { pidFile: comfyPidFile, logPath: comfyLogPath });

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const PROBE_TIMEOUT_MS = 2000;

export type { ComfyStatus } from "./comfyView";

async function probe(url: string, pathname: string) {
  try {
    const res = await fetch(`${url}${pathname}`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), cache: "no-store" });
    return res.ok ? res : null;
  } catch {
    return null;
  }
}

function urlParts() {
  let url: URL;
  try {
    url = new URL(comfyUrl());
  } catch {
    throw new Error(`COMFYUI_URL (${comfyUrl()}) is not a valid address.`);
  }
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return { host: url.hostname, port, local: url.protocol === "http:" && LOOPBACK.has(url.hostname) };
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
  const pid = local ? proc.ourPid() : null;
  return {
    ...base, mocked: false, local, running,
    modelFound: await modelInstalled(running, dir, checkpoint),
    startedByApp: pid !== null,
    starting: pid !== null && !running,
    exited: pid === null ? proc.exited() : null,
  };
}

async function doStart(): Promise<ComfyStatus> {
  const { host, port, local } = urlParts();
  if (!local) throw new Error(`COMFYUI_URL (${comfyUrl()}) is not on this Mac, so the studio cannot start ComfyUI. Start it there.`);
  const now = await comfyStatus();
  if (now.running || now.startedByApp) return now;
  if (!now.installFound) {
    throw new Error(`ComfyUI was not found in ${now.installDir} (it needs main.py and .venv/bin/python). Set COMFYUI_DIR in .env.local to your ComfyUI folder.`);
  }
  const listen = host === "localhost" ? "127.0.0.1" : host.replace(/^\[|\]$/g, "");
  const spawned = proc.spawnOnce({ python: pythonPath(now.installDir), script: "main.py", args: ["--listen", listen, "--port", port], cwd: now.installDir });
  if (!spawned) return comfyStatus(); // another start holds the pid file
  return { ...now, startedByApp: true, starting: true, exited: null };
}

/** Starts ComfyUI in the background (it keeps running if the studio restarts). Returns at once; poll comfyStatus. */
export async function startComfy(): Promise<ComfyStatus> {
  if (imageIsMocked()) throw new Error("AI_PROVIDER=mock: sketches use a placeholder image, ComfyUI is not needed.");
  return proc.single(doStart);
}

/** Stops only a ComfyUI the studio started (frees its memory); waits until it has exited. */
export async function stopComfy(): Promise<ComfyStatus> {
  await proc.stop();
  return comfyStatus();
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Joel asked for a button that starts ComfyUI on the Assets stage, so he never runs a script.
//              Review F22-F26, F34: valid-URL error, single start (shared promise + pid file claim), pid check by
//              install python and start time, Stop waits for exit (SIGKILL after 10 s), minimal child env, log capped at 10 MB.
//              Phase 4a: the process rules moved to ../process (shared with the voice engine); behaviour unchanged.
// Impact     : Spawns a fixed command (install .venv python + main.py on the loopback port of COMFYUI_URL), detached,
//              logging to DATA_DIR/logs/comfyui.log; pid kept in DATA_DIR/comfyui.pid. Stops only the process it started.
