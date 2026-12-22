"use client";
import { useCallback, useRef, useState } from "react";
import type { AssetShot } from "@/lib/pipeline";

/** Stop the run after this many failures in a row: a stopped ComfyUI or model would fail every shot. */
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

/** Shots that still need a brief or a sketch. Shots with a final file or rendered clip are finished and skipped. */
export function shotsToGenerate(shots: AssetShot[]): string[] {
  return shots
    .filter((s) => !s.finalId && !s.renderId)
    .filter((s) => !s.brief.trim() || (s.assetType !== "animated-template" && !s.sketchId))
    .map((s) => s.code);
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
      failed.push({ code, error: (e as Error).message });
      inARow++;
    }
    done++;
    hooks.onDone?.(done, [...failed]);
    if (inARow >= MAX_FAILS_IN_A_ROW) return { done, failed, stoppedEarly: true };
  }
  return { done, failed, stoppedEarly: false };
}

/** Runs the existing per-shot "generate" action over every shot that needs it, with progress and a Stop. */
export function useGenerateAll(generate: (code: string) => Promise<unknown>, onShot: (code: string) => void) {
  const [state, setState] = useState<GenerateAllState>(IDLE);
  const stopRef = useRef(false);

  const start = useCallback(async (codes: string[]) => {
    if (codes.length === 0) return;
    stopRef.current = false;
    setState({ ...IDLE, running: true, total: codes.length });
    console.log("[generateAll] start shots=%d", codes.length);
    const result = await runGenerateAll(codes, {
      generate,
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
    setState((s) => ({ ...s, stopping: true }));
  }, []);

  const dismiss = useCallback(() => setState(IDLE), []);

  return { state, start, stop, dismiss };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : "Generate all" for the Assets board: drafts the brief and sketch of every shot that needs one, in order.
// Impact     : New client hook and loop (runGenerateAll); calls the existing "generate" action of POST /api/projects/[id]/assets. No server change.
