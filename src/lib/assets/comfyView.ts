/** ComfyUI status as GET /api/comfy returns it, and what the board does with it. No Node imports: used by client components. */

export type ComfyStatus = {
  mocked: boolean;
  /** 007: the AI motion job holding ComfyUI, if any (sketches and depth maps wait for it). */
  aiMotion?: { code: string; step: number; total: number } | null;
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

/** What the ComfyUI panel shows, and whether "Generate all" may run. Pure, so it is unit tested. */
export type ComfyView = "hidden" | "running" | "starting" | "remote" | "no-install" | "start";
export function comfyView(status: ComfyStatus | null, startPressed = false): { view: ComfyView; ready: boolean } {
  if (!status) return { view: "hidden", ready: false };
  if (status.mocked) return { view: "hidden", ready: true };
  if (status.running) return { view: "running", ready: status.modelFound !== false };
  if (status.starting || startPressed) return { view: "starting", ready: false };
  if (!status.local) return { view: "remote", ready: false };
  if (!status.installFound) return { view: "no-install", ready: false };
  return { view: "start", ready: false };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Review F21: the panel's choice of what to show and whether Generate all may run is a pure, tested function.
// Impact     : New module shared by ComfyPanel (client) and comfyLauncher (server).
//              007 (2026-12-25): ComfyStatus.aiMotion (the AI motion job holding ComfyUI).
