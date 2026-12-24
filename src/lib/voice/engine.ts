import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DATA_DIR, ensureDir } from "../config";
import { childEnv, managedProcess } from "../process";
import { comfyStatus } from "../assets/comfyLauncher";
import type { VoiceEngineStatus } from "./engineView";

/**
 * The voice engine (voice-engine/server.py, chatterbox-mlx) is installed, started and stopped from the studio.
 * Fixed commands only: uv creates <dir>/.venv-mlx with Python 3.11 and installs the pinned package; the engine runs as
 * <dir>/.venv-mlx/bin/python <repo>/voice-engine/server.py --port <port of VOICE_ENGINE_URL> --data-dir DATA_DIR.
 */

export const ENGINE_PACKAGES = ["chatterbox-mlx==1.3.3", "setuptools<81"]; // setuptools<81: Perth still imports pkg_resources
const PROBE_TIMEOUT_MS = 2000;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export const voiceEngineUrl = () => (process.env.VOICE_ENGINE_URL || "http://127.0.0.1:8189").replace(/\/+$/, "");
export const voiceEngineDir = () =>
  path.resolve(/*turbopackIgnore: true*/ process.env.VOICE_ENGINE_DIR || path.join(os.homedir(), "Library", "Application Support", "content-studio", "voice-engine"));
const venvDir = () => path.join(voiceEngineDir(), ".venv-mlx");
const pythonPath = () => path.join(venvDir(), "bin", "python");
export const engineScript = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "voice-engine", "server.py");
export const voicePidFile = () => path.join(DATA_DIR, "voice-engine.pid");
export const voiceLogPath = () => path.join(DATA_DIR, "logs", "voice-engine.log");
const installLogPath = () => path.join(DATA_DIR, "logs", "voice-install.log");
export const voiceIsMocked = () => process.env.AI_PROVIDER === "mock";

const proc = managedProcess("Voice engine", { pidFile: voicePidFile, logPath: voiceLogPath });
const install = ((globalThis as Record<string, unknown>).__voiceInstall ??= { running: false, error: null }) as { running: boolean; error: string | null };

function urlParts() {
  let url: URL;
  try {
    url = new URL(voiceEngineUrl());
  } catch {
    throw new Error(`VOICE_ENGINE_URL (${voiceEngineUrl()}) is not a valid address.`);
  }
  return { port: url.port || "80", local: url.protocol === "http:" && LOOPBACK.has(url.hostname) };
}

/** The engine's own Python with chatterbox in its site-packages. */
export function engineInstalled() {
  if (!fs.existsSync(pythonPath())) return false;
  const lib = path.join(venvDir(), "lib");
  try {
    return fs.readdirSync(lib).some((py) => fs.existsSync(path.join(lib, py, "site-packages", "chatterbox")));
  } catch {
    return false;
  }
}

async function health(): Promise<{ ready: boolean; error: string | null } | null> {
  try {
    const res = await fetch(`${voiceEngineUrl()}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), cache: "no-store" });
    if (!res.ok) return null;
    const h = (await res.json()) as { ready?: boolean; error?: string | null };
    return { ready: !!h.ready, error: h.error ?? null };
  } catch {
    return null;
  }
}

export async function voiceEngineStatus(): Promise<VoiceEngineStatus> {
  const base = {
    url: voiceEngineUrl(), installDir: voiceEngineDir(), logPath: voiceLogPath(),
    installed: engineInstalled(), installing: install.running, installError: install.error,
  };
  if (voiceIsMocked()) {
    return { ...base, mocked: true, local: false, running: false, ready: true, error: null, startedByApp: false, starting: false, exited: null, comfyRunning: false, comfyStartedByApp: false };
  }
  const { local } = urlParts();
  const h = await health();
  const pid = local ? proc.ourPid() : null;
  const comfy = await comfyStatus().catch(() => null);
  return {
    ...base, mocked: false, local, running: !!h, ready: !!h?.ready, error: h?.error ?? null,
    startedByApp: pid !== null, starting: pid !== null && !h?.ready && !h?.error,
    exited: pid === null ? proc.exited() : null,
    comfyRunning: !!comfy?.running, comfyStartedByApp: !!comfy?.startedByApp,
  };
}

/** uv from Homebrew, the standalone installer or PATH. */
function findUv() {
  const candidates = ["/opt/homebrew/bin/uv", "/usr/local/bin/uv", path.join(os.homedir(), ".local", "bin", "uv"), path.join(os.homedir(), ".cargo", "bin", "uv")];
  return candidates.find((c) => fs.existsSync(c)) ?? null;
}

function run(cmd: string, args: string[], log: number) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", log, log], env: childEnv() });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} ${args[0]} failed (exit code ${code}). See ${installLogPath()}.`))));
  });
}

/** Installs the engine in the background (a few minutes; about 1.3 GB). Returns at once; poll voiceEngineStatus. */
export async function installVoiceEngine(): Promise<VoiceEngineStatus> {
  if (voiceIsMocked()) throw new Error("AI_PROVIDER=mock: the voiceover uses silent placeholder takes, no engine is needed.");
  if (install.running || engineInstalled()) return voiceEngineStatus();
  const uv = findUv();
  if (!uv) throw new Error("The installer needs uv, which was not found. Install it once from https://docs.astral.sh/uv/ (or with Homebrew), then press Install again.");
  ensureDir(voiceEngineDir());
  ensureDir(path.dirname(installLogPath()));
  const log = fs.openSync(installLogPath(), "a");
  fs.writeSync(log, `\n--- install from the studio ${new Date().toISOString()} ---\n`);
  install.running = true;
  install.error = null;
  console.log("[voiceEngine] install started");
  (async () => {
    try {
      await run(uv, ["venv", "--python", "3.11", "--allow-existing", venvDir()], log);
      await run(uv, ["pip", "install", "--python", pythonPath(), ...ENGINE_PACKAGES], log);
      console.log("[voiceEngine] install done");
    } catch (e) {
      install.error = (e as Error).message;
      console.error("[voiceEngine] install failed: %s", install.error);
    } finally {
      install.running = false;
      fs.closeSync(log);
    }
  })();
  return voiceEngineStatus();
}

async function doStart(): Promise<VoiceEngineStatus> {
  const { port, local } = urlParts();
  if (!local) throw new Error(`VOICE_ENGINE_URL (${voiceEngineUrl()}) is not on this Mac, so the studio cannot start the voice engine.`);
  const now = await voiceEngineStatus();
  if (now.running || now.startedByApp) return now;
  if (!now.installed) throw new Error("The voice engine is not installed yet: press Install voice engine first.");
  const spawned = proc.spawnOnce({
    python: pythonPath(), script: engineScript(), args: ["--port", port, "--data-dir", DATA_DIR], cwd: voiceEngineDir(),
    env: { PYTORCH_ENABLE_MPS_FALLBACK: "1", HF_HUB_DISABLE_TELEMETRY: "1" },
  });
  if (!spawned) return voiceEngineStatus();
  return { ...now, startedByApp: true, starting: true, exited: null };
}

/** Starts the engine in the background; the model takes about a minute to load and warm up. */
export async function startVoiceEngine(): Promise<VoiceEngineStatus> {
  if (voiceIsMocked()) throw new Error("AI_PROVIDER=mock: the voiceover uses silent placeholder takes, no engine is needed.");
  return proc.single(doStart);
}

/** Stops only an engine the studio started (frees about 3.5 GB). */
export async function stopVoiceEngine(): Promise<VoiceEngineStatus> {
  await proc.stop();
  return voiceEngineStatus();
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R14: Joel installs, starts and stops the voice engine from the studio, never from a terminal.
// Impact     : New module. Fixed commands (uv venv/pip with pinned packages; engine python + repo script on the loopback port);
//              same process rules as ComfyUI (../process). New optional env vars VOICE_ENGINE_URL and VOICE_ENGINE_DIR.
