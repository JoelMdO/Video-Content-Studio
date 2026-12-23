import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DATA_DIR, ensureDir } from "../config";
import { comfyCheckpoint, comfyUrl, imageIsMocked } from "./comfy";
import type { ComfyStatus } from "./comfyView";

/**
 * Starts and stops the local ComfyUI from the studio, so Joel never runs a script.
 * Only a fixed command is run: <install>/.venv/bin/python main.py --listen <loopback> --port <port of COMFYUI_URL>.
 * Nothing from a request reaches the command; the install folder comes from COMFYUI_DIR or the default.
 */

/** The ComfyUI folder (the one holding main.py and .venv). Read when used. */
export const comfyInstallDir = () =>
  path.resolve(/*turbopackIgnore: true*/ process.env.COMFYUI_DIR || path.join(os.homedir(), "ComfyUI-Installs", "Comfy", "ComfyUI"));

const pythonPath = (dir: string) => path.join(dir, ".venv", "bin", "python");
export const comfyPidFile = () => path.join(DATA_DIR, "comfyui.pid");
export const comfyLogPath = () => path.join(DATA_DIR, "logs", "comfyui.log");

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const PROBE_TIMEOUT_MS = 2000;
const STOP_GRACE_MS = 10_000;
const CLAIM_STALE_MS = 30_000;
const MAX_LOG_BYTES = 10 * 1024 * 1024;
/** Only these reach ComfyUI and its custom nodes: no API keys or other studio secrets. */
const CHILD_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "HF_HOME"];

// Survives hot reloads in dev; the pid file survives server restarts.
const state = globalThis as unknown as { __comfyExit?: string | null; __comfyStarting?: Promise<ComfyStatus> | null };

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

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by someone else
  }
};

type PidRecord = { pid: number; startedAt: number; python: string };

/**
 * The pid of a ComfyUI the studio started, if that process is still alive and is the one it spawned:
 * its command line holds "<install python> main.py" and it started no earlier than the recorded start.
 */
function ourPid(): number | null {
  let rec: PidRecord;
  try {
    rec = JSON.parse(fs.readFileSync(comfyPidFile(), "utf8"));
  } catch {
    // empty: a start is claiming the file right now (or crashed while claiming long ago)
    try {
      const st = fs.statSync(comfyPidFile());
      if (st.size === 0 && Date.now() - st.mtimeMs > CLAIM_STALE_MS) fs.rmSync(comfyPidFile(), { force: true });
    } catch { /* no file */ }
    return null;
  }
  const pid = Number(rec.pid);
  if (!Number.isInteger(pid) || pid <= 1 || !alive(pid)) {
    fs.rmSync(comfyPidFile(), { force: true });
    return null;
  }
  let command = "";
  let started = 0;
  try {
    command = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
    started = Date.parse(execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8" }).trim());
  } catch {
    return null; // ps failed for another reason: keep the record, decide next time
  }
  const ours = command.includes(`${rec.python} main.py`) && (!Number.isFinite(started) || started >= rec.startedAt - 2000);
  if (!ours) {
    fs.rmSync(comfyPidFile(), { force: true }); // the pid now belongs to another program
    return null;
  }
  return pid;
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

function childEnv() {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && (CHILD_ENV_KEYS.includes(k) || k.startsWith("PYTORCH_"))) env[k] = v;
  }
  return env as NodeJS.ProcessEnv; // Next types NODE_ENV as required; the child does not need it
}

function openLog() {
  ensureDir(path.dirname(comfyLogPath()));
  try {
    if (fs.statSync(comfyLogPath()).size > MAX_LOG_BYTES) fs.truncateSync(comfyLogPath(), 0);
  } catch { /* no log yet */ }
  const log = fs.openSync(comfyLogPath(), "a");
  fs.writeSync(log, `\n--- started from the studio ${new Date().toISOString()} ---\n`);
  return log;
}

async function doStart(): Promise<ComfyStatus> {
  const { host, port, local } = urlParts();
  if (!local) throw new Error(`COMFYUI_URL (${comfyUrl()}) is not on this Mac, so the studio cannot start ComfyUI. Start it there.`);
  const now = await comfyStatus();
  if (now.running || now.startedByApp) return now;
  if (!now.installFound) {
    throw new Error(`ComfyUI was not found in ${now.installDir} (it needs main.py and .venv/bin/python). Set COMFYUI_DIR in .env.local to your ComfyUI folder.`);
  }
  // claim the pid file first: a start from another server process sees it and does not spawn a second ComfyUI
  let claim: number;
  try {
    claim = fs.openSync(comfyPidFile(), "wx");
  } catch {
    return comfyStatus();
  }
  try {
    const python = pythonPath(now.installDir);
    const log = openLog();
    const listen = host === "localhost" ? "127.0.0.1" : host.replace(/^\[|\]$/g, "");
    const startedAt = Date.now();
    const child = spawn(python, ["main.py", "--listen", listen, "--port", port], {
      cwd: now.installDir, detached: true, stdio: ["ignore", log, log], env: childEnv(),
    });
    fs.closeSync(log);
    state.__comfyExit = null;
    child.on("error", (e) => {
      state.__comfyExit = `ComfyUI could not start: ${e.message}`;
      console.error("[comfyLauncher] start failed: %s", e.message);
    });
    child.on("exit", (code, signal) => {
      state.__comfyExit = signal === "SIGTERM" || signal === "SIGKILL" ? "ComfyUI was stopped." : `ComfyUI stopped (exit code ${code}). See ${comfyLogPath()}.`;
      console.log("[comfyLauncher] exited code=%s signal=%s", code, signal);
    });
    child.unref();
    if (!child.pid) throw new Error("ComfyUI could not start: no process was created.");
    fs.writeSync(claim, JSON.stringify({ pid: child.pid, startedAt, python } satisfies PidRecord));
    console.log("[comfyLauncher] started pid=%d port=%s", child.pid, port);
    return { ...now, startedByApp: true, starting: true, exited: null };
  } catch (e) {
    fs.rmSync(comfyPidFile(), { force: true });
    throw e;
  } finally {
    fs.closeSync(claim);
  }
}

/** Starts ComfyUI in the background (it keeps running if the studio restarts). Returns at once; poll comfyStatus. */
export async function startComfy(): Promise<ComfyStatus> {
  if (imageIsMocked()) throw new Error("AI_PROVIDER=mock: sketches use a placeholder image, ComfyUI is not needed.");
  // two presses at once share one start
  if (!state.__comfyStarting) state.__comfyStarting = doStart().finally(() => { state.__comfyStarting = null; });
  return state.__comfyStarting;
}

/** Stops only a ComfyUI the studio started (frees its memory); waits until it has exited. */
export async function stopComfy(): Promise<ComfyStatus> {
  const pid = ourPid();
  if (pid === null) throw new Error("This ComfyUI was not started from the studio: stop it where it was started.");
  const signalGroup = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig); // the detached spawn made it a process group leader
    } catch {
      try { process.kill(pid, sig); } catch { /* already gone */ }
    }
  };
  signalGroup("SIGTERM");
  const until = Date.now() + STOP_GRACE_MS;
  while (alive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
  if (alive(pid)) {
    console.log("[comfyLauncher] pid=%d ignored SIGTERM, sending SIGKILL", pid);
    signalGroup("SIGKILL");
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!alive(pid)) fs.rmSync(comfyPidFile(), { force: true });
  state.__comfyExit = "ComfyUI was stopped.";
  console.log("[comfyLauncher] stopped pid=%d", pid);
  return comfyStatus();
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Joel asked for a button that starts ComfyUI on the Assets stage, so he never runs a script.
//              Review F22-F26, F34: valid-URL error, single start (shared promise + pid file claim), pid check by
//              install python and start time, Stop waits for exit (SIGKILL after 10 s), minimal child env, log capped at 10 MB.
// Impact     : Spawns a fixed command (install .venv python + main.py on the loopback port of COMFYUI_URL), detached,
//              logging to DATA_DIR/logs/comfyui.log; pid kept in DATA_DIR/comfyui.pid. Stops only the process it started.
