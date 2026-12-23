"use client";
import { MAX_FAILS_IN_A_ROW, type GenerateAllState } from "./useGenerateAll";

type Props = {
  todo: string[];
  state: GenerateAllState;
  disabled: boolean;
  /** Why the button is disabled, shown beside it (e.g. ComfyUI is not running). */
  hint?: string;
  onStart: (codes: string[]) => void;
  onStop: () => void;
  onDismiss: () => void;
};

/** "Generate all" button, progress while it runs, and a summary of the shots that failed. */
export function GenerateAllBar({ todo, state, disabled, hint, onStart, onStop, onDismiss }: Props) {
  const finished = !state.running && state.total > 0;
  return (
    <div className="card !p-3 text-sm" data-testid="generate-all">
      <div className="flex flex-wrap items-center gap-3">
        {state.running ? (
          <>
            <span data-testid="generate-all-progress">
              Generating {Math.min(state.done + 1, state.total)} of {state.total}
              {state.current && <> · <span className="font-mono">{state.current}</span></>}
            </span>
            <button className="btn-secondary" onClick={onStop} disabled={state.stopping}>
              {state.stopping ? "Stopping…" : "Stop"}
            </button>
          </>
        ) : (
          <>
            <button className="btn-primary" disabled={disabled || todo.length === 0} onClick={() => onStart(todo)}>
              {todo.length === 0 ? "Every shot has a brief and sketch" : `Generate all (${todo.length} shots)`}
            </button>
            <span className="text-xs text-stone-500">{hint || "Writes the brief and sketch of each shot that still needs one, one shot at a time."}</span>
          </>
        )}
      </div>
      {finished && (
        <div className="mt-2 border-t border-stone-200 pt-2 text-xs" data-testid="generate-all-summary">
          <div className={state.failed.length ? "text-amber-800" : "text-emerald-700"}>
            {state.stoppedEarly
              ? `Stopped after ${MAX_FAILS_IN_A_ROW} failures in a row (${state.done} of ${state.total} tried). Check that ComfyUI and the model are running, then try again.`
              : `Done: ${state.done - state.failed.length} of ${state.done} shots generated${state.done < state.total ? ` (stopped at ${state.done} of ${state.total})` : ""}.`}
          </div>
          {state.failed.length > 0 && (
            <ul className="ml-4 mt-1 list-disc text-stone-700">
              {state.failed.map((f) => <li key={f.code}><span className="font-mono">{f.code}</span>: {f.error}</li>)}
            </ul>
          )}
          <button className="btn-ghost mt-1" onClick={onDismiss}>Dismiss</button>
        </div>
      )}
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Progress and summary for "Generate all" on the Assets board; a hint when it cannot run yet; Stop is immediate.
// Impact     : Presentational component; no server change.
