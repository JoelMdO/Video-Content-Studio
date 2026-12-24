"use client";
import { useEffect, useState } from "react";
import { api } from "./api";
import { comfyView, type ComfyStatus } from "@/lib/assets/comfyView";

const POLL_STARTING_MS = 3000;
const POLL_IDLE_MS = 15000;

type Props = {
  /** True when sketches can be made: ComfyUI answers and has the model (or images are mocked). */
  onReady: (ready: boolean) => void;
  /** Shots are being generated: stopping ComfyUI now would fail them. */
  locked: boolean;
};

/** Shows whether ComfyUI is running and starts or stops it from the studio, so no script is run by hand. */
export function ComfyPanel({ onReady, locked }: Props) {
  const [status, setStatus] = useState<ComfyStatus | null>(null);
  const [busy, setBusy] = useState<"" | "start" | "stop">("");
  const [error, setError] = useState("");
  const [elapsed, setElapsed] = useState(0);

  // poll often while ComfyUI loads, rarely otherwise (it may be started or stopped outside the studio)
  const starting = !!status?.starting || busy === "start";
  useEffect(() => {
    let live = true;
    const load = () => api<ComfyStatus>("/api/comfy").then((s) => live && setStatus(s), (e) => live && setError((e as Error).message));
    load();
    const t = setInterval(load, starting ? POLL_STARTING_MS : POLL_IDLE_MS);
    return () => { live = false; clearInterval(t); };
  }, [starting]);

  // seconds since the start button was pressed (loading SDXL takes a while)
  useEffect(() => {
    if (!starting) return;
    const from = Date.now();
    const t = setInterval(() => setElapsed(Math.round((Date.now() - from) / 1000)), 1000);
    return () => { clearInterval(t); setElapsed(0); };
  }, [starting]);

  const { view, ready } = comfyView(status, busy === "start");
  useEffect(() => { onReady(ready); }, [ready, onReady]);

  async function act(action: "start" | "stop") {
    setError("");
    setBusy(action);
    try {
      setStatus(await api<ComfyStatus>("/api/comfy", { method: "POST", json: { action } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  const errorBox = error && <div className="rounded-md border border-red-200 bg-red-50 p-2 text-red-800" data-testid="comfy-error">{error}</div>;
  if (!status) return errorBox ? <div className="card !p-3 text-sm">{errorBox}</div> : null;
  if (view === "hidden") return null;

  const modelHint = status.modelFound === false && (
    <div className="text-amber-800" data-testid="comfy-model-missing">
      The model <code>{status.checkpoint}</code> is not in ComfyUI. Put it in <code className="break-all">{status.installDir}/models/checkpoints</code>
      {status.running ? ", then stop and start ComfyUI." : "."}
    </div>
  );

  return (
    <div className="card space-y-2 !p-3 text-sm" data-testid="comfy-panel">
      {view === "running" ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-emerald-700" data-testid="comfy-running">ComfyUI is running{status.modelFound ? ", model ready" : ""}.</span>
          {status.startedByApp && (
            <>
              <button className="btn-secondary" disabled={!!busy || locked} onClick={() => act("stop")}>
                {busy === "stop" ? "Stopping…" : "Stop ComfyUI"}
              </button>
              <span className="text-xs text-stone-500">Stop it when you are done: it holds about 10 GB of memory.</span>
            </>
          )}
        </div>
      ) : view === "starting" ? (
        <div data-testid="comfy-starting">
          Starting ComfyUI… {elapsed}s. The first start can take a minute or two.
        </div>
      ) : view === "remote" ? (
        <div className="text-amber-800">ComfyUI at <code>{status.url}</code> is not answering. Start it on that machine; sketches need it.</div>
      ) : view === "no-install" ? (
        <div className="text-amber-800">
          ComfyUI was not found in <code className="break-all">{status.installDir}</code>. Set <code>COMFYUI_DIR</code> in .env.local to your ComfyUI folder (the one with main.py), then restart the studio.
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <span>Sketches need ComfyUI, which is not running.</span>
          <button className="btn-primary" disabled={!!busy} onClick={() => act("start")} data-testid="comfy-start">Start ComfyUI</button>
          <span className="text-xs text-stone-500">Close apps you do not need first: it uses about 10 GB of memory.</span>
        </div>
      )}
      {status.exited && !status.running && !starting && <div className="text-xs text-stone-600">{status.exited}</div>}
      {status.aiMotion && (
        <div className="text-amber-800" data-testid="comfy-ai-busy">
          ComfyUI is busy with the AI motion of {status.aiMotion.code}{status.aiMotion.total ? ` (step ${status.aiMotion.step} of ${status.aiMotion.total})` : ""}: sketches and depth maps can start when it ends.
        </div>
      )}
      {modelHint}
      {errorBox}
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Joel asked for a button on the Assets stage that starts ComfyUI, so he never runs a script.
//              Review F21/F22: what to show comes from comfyView (tested); an error shows even before a status arrives.
// Impact     : New component; calls GET/POST /api/comfy. Hidden when images are mocked (AI_PROVIDER=mock).
//              007 (2026-12-25): says when an AI motion job holds ComfyUI.
