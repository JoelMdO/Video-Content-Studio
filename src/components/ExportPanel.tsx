"use client";
import { useState } from "react";
import { api } from "./api";
import type { Exports, StepKey } from "@/lib/pipeline";

type StepsMap = Partial<Record<StepKey, { step: StepKey; version: number; status: "draft" | "approved"; data: unknown; source: string; model: string | null; createdAt: number; stale: boolean }>>;
type Props = { projectId: string; data?: Exports; onSteps: (s: StepsMap) => void };

/** R10: exports the DaVinci Resolve package and shows the newest one in Finder. */
export function ExportPanel({ projectId, data, onSteps }: Props) {
  const [busy, setBusy] = useState<"" | "export" | "reveal">("");
  const [error, setError] = useState("");
  const last = data?.exports.at(-1);

  async function act(action: "export" | "reveal") {
    setError("");
    setBusy(action);
    try {
      const d = await api<{ steps?: StepsMap }>(`/api/projects/${projectId}/export`, { method: "POST", json: { action } });
      if (d.steps) onSteps(d.steps);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3 text-sm">
        <p>
          The package is a folder with every shot named by its code, one voiceover file per section, the captions (SRT) and a
          timeline (FCPXML) at 1920x1080, 30 fps. In DaVinci Resolve choose File &gt; Import &gt; Timeline and pick <code>timeline.fcpxml</code>.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-primary" disabled={!!busy} onClick={() => act("export")} data-testid="export-run">
            {busy === "export" ? "Exporting…" : last ? "Export again" : "Export package"}
          </button>
          {last && <button className="btn-secondary" disabled={!!busy} onClick={() => act("reveal")}>Show in Finder</button>}
        </div>
        {error && <div className="rounded-md border border-red-200 bg-red-50 p-2 text-red-800">{error}</div>}
      </div>
      {last && (
        <div className="card space-y-2 text-sm" data-testid="export-last">
          <div>Last package, {new Date(last.at).toLocaleString()}:</div>
          <code className="block break-all text-xs" data-testid="export-folder">{last.folder}</code>
          {last.report.length ? (
            <div className="text-amber-800">
              To check in Resolve:
              <ul className="ml-4 list-disc text-stone-700">{last.report.map((r) => <li key={r}>{r}</li>)}</ul>
            </div>
          ) : (
            <div className="text-emerald-700">Every shot fills its slot.</div>
          )}
        </div>
      )}
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R10, R13: the DaVinci package step.
// Impact     : New component; calls POST /api/projects/[id]/export.
