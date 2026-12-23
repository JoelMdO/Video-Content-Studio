import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ensureDir } from "./config";

/**
 * A local helper program the studio starts and stops itself (ComfyUI, the voice engine), so Joel never runs a script.
 * Rules for every such program:
 * - a fixed command: an install's own Python and a fixed script; nothing from a request reaches it;
 * - detached, with a minimal environment (no API keys) and a log capped at 10 MB;
 * - one start at a time (shared promise in this process + a pid file claimed with "wx" across processes);
 * - only the process it started is stopped: the pid file records python, script and start time, and the live
 *   process must match them (a reused pid is never killed); Stop waits for the exit and sends SIGKILL after 10 s.
 */

const STOP_GRACE_MS = 10_000;
const CLAIM_STALE_MS = 30_000;
const MAX_LOG_BYTES = 10 * 1024 * 1024;
const CHILD_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "HF_HOME"];

type PidRecord = { pid: number; startedAt: number; python: string; script?: string };

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by someone else
  }
};

/** The environment a helper gets: only harmless basics, PYTORCH_* switches and the extras given. */
export function childEnv(extra: Record<string, string> = {}) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && (CHILD_ENV_KEYS.includes(k) || k.startsWith("PYTORCH_"))) env[k] = v;
  }
  return { ...env, ...extra } as NodeJS.ProcessEnv; // Next types NODE_ENV as required; the child does not need it
}

export type ManagedProcess = ReturnType<typeof managedProcess>;

/** `name` labels logs and messages; `pidFile` and `logPath` are read when used (tests change DATA_DIR). */
export function managedProcess(name: string, files: { pidFile: () => string; logPath: () => string }) {
  // Survives hot reloads in dev; the pid file survives server restarts.
  const key = `__managed_${name.replace(/\W/g, "_")}`;
  const state = ((globalThis as Record<string, unknown>)[key] ??= { exited: null, starting: null }) as {
    exited: string | null; starting: Promise<unknown> | null;
  };

  /** The pid of the program the studio started, if it is still alive and still that program. */
  function ourPid(): number | null {
    const file = files.pidFile();
    let rec: PidRecord;
    try {
      rec = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      // empty: a start is claiming the file right now (or crashed while claiming long ago)
      try {
        const st = fs.statSync(file);
        if (st.size === 0 && Date.now() - st.mtimeMs > CLAIM_STALE_MS) fs.rmSync(file, { force: true });
      } catch { /* no file */ }
      return null;
    }
    const pid = Number(rec.pid);
    if (!Number.isInteger(pid) || pid <= 1 || !alive(pid)) {
      fs.rmSync(file, { force: true });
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
    const ours = command.includes(`${rec.python} ${rec.script ?? "main.py"}`) && (!Number.isFinite(started) || started >= rec.startedAt - 2000);
    if (!ours) {
      fs.rmSync(file, { force: true }); // the pid now belongs to another program
      return null;
    }
    return pid;
  }

  function openLog() {
    const logPath = files.logPath();
    ensureDir(path.dirname(logPath));
    try {
      if (fs.statSync(logPath).size > MAX_LOG_BYTES) fs.truncateSync(logPath, 0);
    } catch { /* no log yet */ }
    const log = fs.openSync(logPath, "a");
    fs.writeSync(log, `\n--- started from the studio ${new Date().toISOString()} ---\n`);
    return log;
  }

  /**
   * Spawns `python script ...args` in `cwd`, detached. Returns false when another start already holds the
   * pid file (nothing is spawned). Throws when the process cannot be created.
   */
  function spawnOnce(cmd: { python: string; script: string; args: string[]; cwd: string; env?: Record<string, string> }) {
    let claim: number;
    try {
      claim = fs.openSync(files.pidFile(), "wx");
    } catch {
      return false;
    }
    try {
      const log = openLog();
      const startedAt = Date.now();
      const child = spawn(cmd.python, [cmd.script, ...cmd.args], { cwd: cmd.cwd, detached: true, stdio: ["ignore", log, log], env: childEnv(cmd.env ?? {}) });
      fs.closeSync(log);
      state.exited = null;
      child.on("error", (e) => {
        state.exited = `${name} could not start: ${e.message}`;
        console.error("[%s] start failed: %s", name, e.message);
      });
      child.on("exit", (code, signal) => {
        state.exited = signal === "SIGTERM" || signal === "SIGKILL" ? `${name} was stopped.` : `${name} stopped (exit code ${code}). See ${files.logPath()}.`;
        console.log("[%s] exited code=%s signal=%s", name, code, signal);
      });
      child.unref();
      if (!child.pid) throw new Error(`${name} could not start: no process was created.`);
      fs.writeSync(claim, JSON.stringify({ pid: child.pid, startedAt, python: cmd.python, script: cmd.script } satisfies PidRecord));
      console.log("[%s] started pid=%d", name, child.pid);
      return true;
    } catch (e) {
      fs.rmSync(files.pidFile(), { force: true });
      throw e;
    } finally {
      fs.closeSync(claim);
    }
  }

  /** Two presses at once share one start. */
  function single<T>(start: () => Promise<T>): Promise<T> {
    if (!state.starting) state.starting = start().finally(() => { state.starting = null; });
    return state.starting as Promise<T>;
  }

  /** Stops only the program the studio started; waits until it has exited (SIGKILL after 10 s). */
  async function stop() {
    const pid = ourPid();
    if (pid === null) throw new Error(`This ${name} was not started from the studio: stop it where it was started.`);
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
      console.log("[%s] pid=%d ignored SIGTERM, sending SIGKILL", name, pid);
      signalGroup("SIGKILL");
      await new Promise((r) => setTimeout(r, 300));
    }
    if (!alive(pid)) fs.rmSync(files.pidFile(), { force: true });
    state.exited = `${name} was stopped.`;
    console.log("[%s] stopped pid=%d", name, pid);
  }

  return { ourPid, spawnOnce, single, stop, exited: () => state.exited, setExited: (m: string | null) => { state.exited = m; } };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a: the voice engine needs the same safe start/stop as ComfyUI; the logic moved here from comfyLauncher.
// Impact     : New shared module (behaviour of the ComfyUI launcher unchanged; old pid files without "script" mean main.py).
