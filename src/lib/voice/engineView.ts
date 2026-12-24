/** Voice engine status as GET /api/voice-engine returns it, and what the board does with it. No Node imports. */
export type VoiceEngineStatus = {
  mocked: boolean;
  url: string;
  /** VOICE_ENGINE_URL points at this Mac, so the studio may start the engine. */
  local: boolean;
  installDir: string;
  installed: boolean;
  installing: boolean;
  /** Why the last install failed, if it did. */
  installError: string | null;
  /** The engine answers at the URL. */
  running: boolean;
  /** The voice model is loaded and warmed up. */
  ready: boolean;
  /** Why the engine could not load its model, if it could not. */
  error: string | null;
  startedByApp: boolean;
  /** Started from the studio, alive, model not ready yet. */
  starting: boolean;
  exited: string | null;
  logPath: string;
  /** ComfyUI is running too: both do not fit in 16 GB. */
  comfyRunning: boolean;
  comfyStartedByApp: boolean;
};

export type EngineView = "hidden" | "install" | "installing" | "start" | "starting" | "ready" | "remote" | "failed";

/** What the panel shows and whether takes can be generated. Pure, so it is unit tested. */
export function engineView(s: VoiceEngineStatus | null, pressed: "" | "install" | "start" = ""): { view: EngineView; ready: boolean } {
  if (!s) return { view: "hidden", ready: false };
  if (s.mocked) return { view: "hidden", ready: true };
  if (s.ready) return { view: "ready", ready: true };
  if (s.running && s.error) return { view: "failed", ready: false };
  if (s.installing || pressed === "install") return { view: "installing", ready: false };
  if (s.running || s.starting || pressed === "start") return { view: "starting", ready: false };
  if (!s.local) return { view: "remote", ready: false };
  if (!s.installed) return { view: "install", ready: false };
  return { view: "start", ready: false };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R14: install, start and stop the voice engine from the Voiceover board.
// Impact     : New pure module shared by the panel (client) and the launcher (server).
