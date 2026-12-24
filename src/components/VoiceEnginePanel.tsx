"use client";
import { useEffect, useState } from "react";
import { api } from "./api";
import { engineView, type VoiceEngineStatus } from "@/lib/voice/engineView";

const POLL_BUSY_MS = 3000;
const POLL_IDLE_MS = 15000;

type Props = {
  /** True when takes can be made: the engine has loaded the voice model (or voices are mocked). */
  onReady: (ready: boolean) => void;
  /** Takes are being made: stopping the engine now would fail them. */
  locked: boolean;
};

/** R14: installs, starts and stops the local voice engine (Chatterbox) from the studio, so no script is run by hand. */
export function VoiceEnginePanel({ onReady, locked }: Props) {
  const [status, setStatus] = useState<VoiceEngineStatus | null>(null);
  const [busy, setBusy] = useState<"" | "install" | "start" | "stop" | "stop-comfy">("");
  const [error, setError] = useState("");
  const [elapsed, setElapsed] = useState(0);

  const pressed = busy === "install" || busy === "start" ? busy : "";
  const { view, ready } = engineView(status, pressed);
  const waiting = view === "installing" || view === "starting";

  useEffect(() => {
    let live = true;
    const load = () => api<VoiceEngineStatus>("/api/voice-engine").then((s) => live && setStatus(s), (e) => live && setError((e as Error).message));
    load();
    const t = setInterval(load, waiting ? POLL_BUSY_MS : POLL_IDLE_MS);
    return () => { live = false; clearInterval(t); };
  }, [waiting]);

  useEffect(() => {
    if (!waiting) return;
    const from = Date.now();
    const t = setInterval(() => setElapsed(Math.round((Date.now() - from) / 1000)), 1000);
    return () => { clearInterval(t); setElapsed(0); };
  }, [waiting]);

  useEffect(() => { onReady(ready); }, [ready, onReady]);

  async function act(action: "install" | "start" | "stop") {
    setError("");
    setBusy(action);
    try {
      setStatus(await api<VoiceEngineStatus>("/api/voice-engine", { method: "POST", json: { action } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function stopComfy() {
    setError("");
    setBusy("stop-comfy");
    try {
      await api("/api/comfy", { method: "POST", json: { action: "stop" } });
      setStatus(await api<VoiceEngineStatus>("/api/voice-engine"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  const errorBox = error && <div className="rounded-md border border-red-200 bg-red-50 p-2 text-red-800" data-testid="voice-engine-error">{error}</div>;
  if (!status) return errorBox ? <div className="card !p-3 text-sm">{errorBox}</div> : null;
  if (view === "hidden") return null;

  return (
    <div className="card space-y-2 !p-3 text-sm" data-testid="voice-engine-panel">
      {status.comfyRunning && view !== "ready" && (
        <div className="flex flex-wrap items-center gap-3 text-amber-800">
          <span>ComfyUI is running. With 16 GB, stop it before the voice engine: both do not fit in memory.</span>
          {status.comfyStartedByApp && (
            <button className="btn-secondary" disabled={!!busy} onClick={stopComfy}>{busy === "stop-comfy" ? "Stopping…" : "Stop ComfyUI"}</button>
          )}
        </div>
      )}
      {view === "ready" ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-emerald-700" data-testid="voice-engine-ready">The voice engine is ready.</span>
          {status.startedByApp && (
            <>
              <button className="btn-secondary" disabled={!!busy || locked} onClick={() => act("stop")}>{busy === "stop" ? "Stopping…" : "Stop voice engine"}</button>
              <span className="text-xs text-stone-500">Stop it when you are done: it holds about 4 GB of memory.</span>
            </>
          )}
        </div>
      ) : view === "installing" ? (
        <div data-testid="voice-engine-installing">Installing the voice engine… {elapsed}s. This downloads about 1 GB of Python packages once.</div>
      ) : view === "starting" ? (
        <div data-testid="voice-engine-starting">
          Starting the voice engine… {elapsed}s. It loads the voice model (the first time it also downloads about 8 GB).
        </div>
      ) : view === "failed" ? (
        <div className="space-y-2">
          <div className="text-red-800">The voice engine could not load its model: {status.error}</div>
          {status.startedByApp && <button className="btn-secondary" disabled={!!busy} onClick={() => act("stop")}>Stop voice engine</button>}
          <div className="text-xs text-stone-500">Log: <code className="break-all">{status.logPath}</code></div>
        </div>
      ) : view === "remote" ? (
        <div className="text-amber-800">The voice engine at <code>{status.url}</code> is not answering. Start it on that machine; takes need it.</div>
      ) : view === "install" ? (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-3">
            <span>Takes need the voice engine (Chatterbox, free and local), which is not installed.</span>
            <button className="btn-primary" disabled={!!busy} onClick={() => act("install")} data-testid="voice-engine-install">Install voice engine</button>
          </div>
          <div className="text-xs text-stone-500">It goes into <code className="break-all">{status.installDir}</code>.</div>
          {status.installError && <div className="text-red-800">The last install failed: {status.installError}</div>}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <span>Takes need the voice engine, which is not running.</span>
          <button className="btn-primary" disabled={!!busy} onClick={() => act("start")} data-testid="voice-engine-start">Start voice engine</button>
          <span className="text-xs text-stone-500">It uses about 4 GB of memory.</span>
        </div>
      )}
      {status.exited && !status.running && !waiting && <div className="text-xs text-stone-600">{status.exited}</div>}
      {errorBox}
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R14: the voice engine is installed, started and stopped from the Voiceover board.
// Impact     : New component; calls GET/POST /api/voice-engine (and POST /api/comfy to stop ComfyUI). Hidden when voices are mocked.
