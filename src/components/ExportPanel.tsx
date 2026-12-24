"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "./api";
import type { Exports, StepKey } from "@/lib/pipeline";

type StepsMap = Partial<Record<StepKey, { step: StepKey; version: number; status: "draft" | "approved"; data: unknown; source: string; model: string | null; createdAt: number; stale: boolean }>>;
type Linked = { source: { id: string; title: string } | null; spanish: { id: string; title: string } | null };
type Props = { projectId: string; data?: Exports; onSteps: (s: StepsMap) => void; language: string; linked: Linked; translateBlocker: string };

/** R10: exports the DaVinci Resolve package and shows the newest one in Finder. */
export function ExportPanel({ projectId, data, onSteps, language, linked, translateBlocker }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<"" | "export" | "reveal" | "translate">("");
  const [error, setError] = useState("");
  const [started, setStarted] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const last = data?.exports.at(-1);
  const canTranslate = language === "en" && !linked.source;

  useEffect(() => {
    if (busy !== "translate") return;
    const t = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(t);
  }, [busy, started]);

  /** 004 R2, R3: makes the Spanish version (or opens the one there is) and goes to it. */
  async function makeSpanish() {
    setError("");
    setBusy("translate");
    setStarted(Date.now());
    setElapsed(0);
    try {
      const d = await api<{ projectId: string }>(`/api/projects/${projectId}/translate`, { method: "POST", json: { language: "es" } });
      router.push(`/projects/${d.projectId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy("");
    }
  }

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
      {canTranslate && (
        <div className="card space-y-2 text-sm" data-testid="spanish-version">
          <div className="font-medium">Spanish version</div>
          {linked.spanish ? (
            <a className="btn-secondary inline-block" href={`/projects/${linked.spanish.id}`} data-testid="spanish-version-open">Open the Spanish version: {linked.spanish.title}</a>
          ) : (
            <>
              <p className="text-stone-600">
                Translates the approved script into Mexican Spanish as a new project. You check and approve the translation; then the
                storyboard and every visual are reused, so no image is made again. Its voiceover uses your Spanish voice reference.
              </p>
              {translateBlocker && <div className="text-amber-800" data-testid="spanish-version-blocked">{translateBlocker}</div>}
              <button className="btn-secondary" disabled={!!busy || !!translateBlocker} onClick={makeSpanish} data-testid="spanish-version-make">
                {busy === "translate" ? `Translating… ${elapsed}s` : "Make Spanish version"}
              </button>
              {busy === "translate" && <div className="text-xs text-stone-500">One call per section: a local model can take a few minutes.</div>}
            </>
          )}
        </div>
      )}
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
//              Review F68: the button is disabled, with the reason, while the script or assets are not approved (R1).
//              004 R2, R3: a "Make Spanish version" card above the export (English projects only), or a link to the one made.
