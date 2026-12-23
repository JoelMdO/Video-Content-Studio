"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AssetShot } from "@/lib/pipeline";

/** Stop the run after this many failures in a row: a stopped model would fail every shot. */
export const MAX_FAILS_IN_A_ROW = 2;

export type GenerateAllState = {
  running: boolean;
  done: number;
  total: number;
  current: string;
  failed: { code: string; error: string }[];
  stoppedEarly: boolean;
  stopping: boolean;
};

const IDLE: GenerateAllState = { running: false, done: 0, total: 0, current: "", failed: [], stoppedEarly: false, stopping: false };

/** Shots that still need a brief or a sketch prompt. Shots with a final file or rendered clip are finished and skipped. */
export function shotsToGenerate(shots: AssetShot[]): string[] {
  return shots
    .filter((s) => !s.finalId && !s.renderId)
    .filter((s) => !s.brief.trim() || (s.assetType !== "animated-template" && !s.sketchPrompt.trim()))
    .map((s) => s.code);
}

/** The action Generate all uses for a shot: one that already has a brief only gets its sketch prompt, so the brief is kept. */
export function generateActionFor(shot: Pick<AssetShot, "brief" | "assetType"> | undefined): "prompt" | "generate" {
  return shot?.brief.trim() && shot.assetType !== "animated-template" ? "prompt" : "generate";
}

type RunHooks = {
  generate: (code: string) => Promise<unknown>;
  shouldStop: () => boolean;
  onStart?: (code: string) => void;
  onDone?: (done: number, failed: GenerateAllState["failed"]) => void;
};

/** One shot at a time, in order, so the local model and ComfyUI are never asked for two shots at once. */
export async function runGenerateAll(codes: string[], hooks: RunHooks) {
  const failed: GenerateAllState["failed"] = [];
  let inARow = 0;
  let done = 0;
  for (const code of codes) {
    if (hooks.shouldStop()) break;
    hooks.onStart?.(code);
    try {
      await hooks.generate(code);
      inARow = 0;
    } catch (e) {
      if (hooks.shouldStop()) break; // Stop cancelled this shot: not a failure
      failed.push({ code, error: (e as Error).message });
      inARow++;
    }
    done++;
    hooks.onDone?.(done, [...failed]);
    if (inARow >= MAX_FAILS_IN_A_ROW) return { done, failed, stoppedEarly: true };
  }
  return { done, failed, stoppedEarly: false };
}

/**
 * Runs the existing per-shot "generate" action over every shot that needs it, with progress and a Stop.
 * Stop aborts the shot in progress: the server sees the dropped request and cancels its ComfyUI job.
 */
export function useGenerateAll(generate: (code: string, signal: AbortSignal) => Promise<unknown>, onShot: (code: string) => void) {
  const [state, setState] = useState<GenerateAllState>(IDLE);
  const stopRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  // leaving the Assets step unmounts the board: stop the run and cancel the shot in progress
  useEffect(() => () => {
    stopRef.current = true;
    abortRef.current?.abort();
  }, []);

  const start = useCallback(async (codes: string[]) => {
    if (codes.length === 0) return;
    stopRef.current = false;
    setState({ ...IDLE, running: true, total: codes.length });
    console.log("[generateAll] start shots=%d", codes.length);
    const result = await runGenerateAll(codes, {
      generate: (code) => {
        abortRef.current = new AbortController();
        return generate(code, abortRef.current.signal);
      },
      shouldStop: () => stopRef.current,
      onStart: (code) => { onShot(code); setState((s) => ({ ...s, current: code })); },
      onDone: (done, failed) => setState((s) => ({ ...s, done, failed })),
    });
    console.log("[generateAll] end done=%d failed=%d stoppedEarly=%s", result.done, result.failed.length, result.stoppedEarly);
    onShot("");
    setState((s) => ({ ...s, running: false, current: "", stoppedEarly: result.stoppedEarly, stopping: false }));
  }, [generate, onShot]);

  const stop = useCallback(() => {
    stopRef.current = true;
    abortRef.current?.abort();
    console.log("[generateAll] stop requested");
    setState((s) => ({ ...s, stopping: true }));
  }, []);

  const dismiss = useCallback(() => setState(IDLE), []);

  return { state, start, stop, dismiss };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : "Generate all" for the Assets board: drafts the brief and sketch of every shot that needs one, in order.
//              Stop now aborts the shot in progress (its ComfyUI job is cancelled server-side) and is not counted as a failure.
//              Review F20: unmounting (leaving the step) stops the run the same way.
//              Joel: a shot needs generating when it has no brief or (not a template) no sketch prompt; drawing is separate.
//              Review F36: generateActionFor picks "prompt" for a shot that already has a brief.
// Impact     : Client hook and loop (runGenerateAll); calls the "generate" action of POST /api/projects/[id]/assets with an AbortSignal.
