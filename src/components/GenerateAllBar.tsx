"use client";
import type { ReactNode } from "react";
import { MAX_FAILS_IN_A_ROW, type GenerateAllState } from "./useGenerateAll";

/** What the bar says; Generate all and Draw remaining sketches share the bar. */
export type BulkTexts = {
  testId: string;
  verb: string; // "Generating" / "Drawing"
  button: (n: number) => string;
  empty: string;
  hint: ReactNode;
  doneNoun: string; // "generated" / "drawn"
  stoppedHelp: string;
};

export const GENERATE_ALL_TEXTS: BulkTexts = {
  testId: "generate-all",
  verb: "Generating",
  button: (n) => `Generate all (${n} shots)`,
  empty: "Every shot has a brief and sketch prompt",
  hint: "Drafts the brief and sketch prompt of each shot that still needs one, one shot at a time. Then review each prompt and draw its sketch.",
  doneNoun: "generated",
  stoppedHelp: "Check that the brief model is running (Settings), then try again.",
};

type Props = {
  todo: string[];
  state: GenerateAllState;
  disabled: boolean;
  onStart: (codes: string[]) => void;
  onStop: () => void;
  onDismiss: () => void;
  onPointerDown?: () => void;
  texts?: BulkTexts;
};

/** A bulk button (Generate all, Draw remaining sketches), progress while it runs, and a summary of the shots that failed. */
export function GenerateAllBar({ todo, state, disabled, onStart, onStop, onDismiss, onPointerDown, texts = GENERATE_ALL_TEXTS }: Props) {
  const finished = !state.running && state.total > 0;
  return (
    <div className="card !p-3 text-sm" data-testid={texts.testId}>
      <div className="flex flex-wrap items-center gap-3">
        {state.running ? (
          <>
            <span data-testid={`${texts.testId}-progress`}>
              {texts.verb} {Math.min(state.done + 1, state.total)} of {state.total}
              {state.current && <> · <span className="font-mono">{state.current}</span></>}
            </span>
            <button className="btn-secondary" onClick={onStop} disabled={state.stopping}>
              {state.stopping ? "Stopping…" : "Stop"}
            </button>
          </>
        ) : (
          <>
            <button className="btn-primary" disabled={disabled || todo.length === 0} onPointerDown={onPointerDown} onClick={() => onStart(todo)}>
              {todo.length === 0 ? texts.empty : texts.button(todo.length)}
            </button>
            <span className="text-xs text-stone-500">{texts.hint}</span>
          </>
        )}
      </div>
      {finished && (
        <div className="mt-2 border-t border-stone-200 pt-2 text-xs" data-testid={`${texts.testId}-summary`}>
          <div className={state.failed.length ? "text-amber-800" : "text-emerald-700"}>
            {state.stoppedEarly
              ? `Stopped after ${MAX_FAILS_IN_A_ROW} failures in a row (${state.done} of ${state.total} tried). ${texts.stoppedHelp}`
              : `Done: ${state.done - state.failed.length} of ${state.done} shots ${texts.doneNoun}${state.done < state.total ? ` (stopped at ${state.done} of ${state.total})` : ""}.`}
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
// Date       : 2026-12-24
// Reason     : Progress and summary for "Generate all" on the Assets board; Stop is immediate; it drafts briefs and sketch prompts.
//              005: the texts are a prop (BulkTexts) so Draw remaining sketches uses the same bar; optional onPointerDown lets the
//              board keep a prompt box's blur-save from swallowing the click.
// Impact     : Presentational component; no server change. Generate all keeps its texts and test ids (GENERATE_ALL_TEXTS default).
