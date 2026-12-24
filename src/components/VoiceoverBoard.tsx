"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { StepKey, Voiceover, VoiceSection } from "@/lib/pipeline";
import { runGenerateAll } from "./useGenerateAll";
import { VoiceEnginePanel } from "./VoiceEnginePanel";

type StepsMap = Partial<Record<StepKey, { step: StepKey; version: number; status: "draft" | "approved"; data: unknown; source: string; model: string | null; createdAt: number; stale: boolean }>>;
type Props = { projectId: string; data?: Voiceover; approved: boolean; stale?: boolean; onSteps: (s: StepsMap) => void };

const LANG = { en: "English", es: "Spanish" } as const;
const secs = (n?: number) => (n === undefined ? "" : `${n.toFixed(1)} s`);

/** Sections whose voiceover still needs takes. */
export function sectionsToGenerate(vo: Voiceover) {
  return vo.sections.filter((s) => !s.uploadId && s.sentences.some((x) => !x.takeId)).map((s) => s.index);
}

/** R3-R6: one card per script section, with its sentences, their takes, the section mix and Joel's own recording. */
export function VoiceoverBoard({ projectId, data, approved, stale, onSteps }: Props) {
  const [busy, setBusy] = useState(""); // "start", "<action>:<section>[:<sentence>]"
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [reference, setReference] = useState<{ wanted: "en" | "es"; using: "en" | "es" | null; fallback: boolean } | null>(null);
  const [all, setAll] = useState<{ running: boolean; done: number; total: number; failed: string[]; stopping: boolean } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stopRef = useRef(false);
  const onStepsRef = useRef(onSteps);
  useEffect(() => { onStepsRef.current = onSteps; });
  useEffect(() => () => { stopRef.current = true; abortRef.current?.abort(); }, []); // leaving the step cancels the take in progress

  useEffect(() => {
    api<{ reference: NonNullable<typeof reference> }>(`/api/projects/${projectId}/voiceover`).then((d) => setReference(d.reference), () => {});
  }, [projectId]);

  const post = useCallback(async (json: unknown, signal?: AbortSignal) => {
    const d = await api<{ steps: StepsMap; reference?: NonNullable<typeof reference> }>(`/api/projects/${projectId}/voiceover`, { method: "POST", json, signal });
    onStepsRef.current(d.steps);
    if (d.reference) setReference(d.reference);
  }, [projectId]);

  /** After a failure some takes may have been saved: reload the real state. */
  const refresh = useCallback(async () => {
    const d = await api<{ steps: StepsMap }>(`/api/projects/${projectId}`).catch(() => null);
    if (d) onStepsRef.current(d.steps);
  }, [projectId]);

  async function run(key: string, json: unknown) {
    setError("");
    setBusy(key);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      await post(json, ctrl.signal);
    } catch (e) {
      setError(ctrl.signal.aborted ? "Cancelled." : (e as Error).message);
      await refresh();
    } finally {
      abortRef.current = null;
      setBusy("");
    }
  }

  async function upload(section: number, file: File) {
    setError("");
    setBusy(`upload:${section}`);
    try {
      const res = await fetch(`/api/projects/${projectId}/voiceover/upload?section=${section}&name=${encodeURIComponent(file.name)}`, {
        method: "POST", body: file, headers: { "Content-Type": file.type || "application/octet-stream" },
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `Upload failed (${res.status})`);
      onStepsRef.current(d.steps);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function generateAll(indexes: number[]) {
    setError("");
    stopRef.current = false;
    setAll({ running: true, done: 0, total: indexes.length, failed: [], stopping: false });
    const result = await runGenerateAll(indexes.map(String), {
      generate: (code) => {
        abortRef.current = new AbortController();
        return post({ action: "generate", section: Number(code) }, abortRef.current.signal).catch(async (e) => { await refresh(); throw e; });
      },
      shouldStop: () => stopRef.current,
      onStart: (code) => setBusy(`generate:${code}`),
      onDone: (done, failed) => setAll((s) => s && { ...s, done, failed: failed.map((f) => `Section ${Number(f.code) + 1}: ${f.error}`) }),
    });
    setBusy("");
    abortRef.current = null;
    setAll((s) => s && { ...s, running: false, stopping: false, failed: result.stoppedEarly ? [...s.failed, "Stopped after 2 failures in a row: check the voice engine."] : s.failed });
  }

  function stopAll() {
    stopRef.current = true;
    abortRef.current?.abort();
    setAll((s) => s && { ...s, stopping: true });
  }

  const locked = !!busy || approved;
  const engine = <VoiceEnginePanel onReady={setReady} locked={!!busy} />;

  if (!data) {
    return (
      <div className="space-y-3">
        {engine}
        <div className="card space-y-3 text-sm">
          <p>The voiceover speaks the approved script in your cloned voice, one take per sentence. You can re-take any sentence, or upload your own recording for a section.</p>
          <button className="btn-primary" disabled={!!busy} onClick={() => run("start", { action: "start" })} data-testid="voiceover-start">Start voiceover</button>
          {error && <div className="rounded-md border border-red-200 bg-red-50 p-2 text-red-800">{error}</div>}
        </div>
      </div>
    );
  }

  const todo = sectionsToGenerate(data);
  const total = data.sections.reduce((t, s) => t + (s.durationSec ?? 0), 0);
  const silent = data.sections.filter((s) => !s.audioId).length;

  return (
    <div className="space-y-4">
      {engine}
      {reference && !reference.using && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          No voice reference yet. Upload a 15 to 30 second recording of yourself in <a className="underline" href="/settings">Settings</a> before making takes.
        </div>
      )}
      {reference && (
        <div className="card flex flex-wrap items-center gap-3 !p-3 text-sm" data-testid="voiceover-reference">
          <label className="flex items-center gap-2">
            <span>Voice reference</span>
            <select className="field !w-auto" value={reference.wanted} disabled={locked}
              onChange={(e) => run("reference", { action: "reference", lang: e.target.value })} data-testid="voiceover-reference-lang">
              <option value="es">Spanish</option>
              <option value="en">English</option>
            </select>
          </label>
          {reference.fallback && reference.using && (
            <span className="text-amber-800" data-testid="voiceover-reference-fallback">
              No {LANG[reference.wanted]} reference saved: takes use your {LANG[reference.using]} one, so the accent may be {LANG[reference.using]}. Add one in <a className="underline" href="/settings">Settings</a>.
            </span>
          )}
          <span className="text-xs text-stone-500">Takes already made keep their voice; redo them to use the new reference.</span>
        </div>
      )}
      {stale && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          The script or assets changed after this voiceover was made. Rebuild it from the script to pick up new sentences; unchanged takes are kept.
        </div>
      )}
      <div className="card flex flex-wrap items-center gap-3 !p-3 text-sm" data-testid="voiceover-summary">
        <span>{data.sections.length} sections · {total > 0 ? `${(total / 60).toFixed(1)} min of audio` : "no audio yet"}{silent > 0 && ` · ${silent} without audio`}</span>
        {all?.running ? (
          <>
            <span data-testid="voiceover-progress">Speaking section {Math.min(all.done + 1, all.total)} of {all.total}</span>
            <button className="btn-secondary" onClick={stopAll} disabled={all.stopping}>{all.stopping ? "Stopping…" : "Stop"}</button>
          </>
        ) : (
          !approved && (
            <>
              <button className="btn-primary" disabled={locked || !ready || todo.length === 0} onClick={() => generateAll(todo)} data-testid="voiceover-generate-all">
                {todo.length === 0 ? "Every section has its takes" : `Generate all (${todo.length} sections)`}
              </button>
              <button className="btn-ghost" disabled={locked} onClick={() => confirm("Rebuild the sentences from the approved script? Takes of unchanged sentences are kept.") && run("start", { action: "start" })}>
                Rebuild from script
              </button>
            </>
          )
        )}
      </div>
      {all && !all.running && (
        <div className="card !p-3 text-xs" data-testid="voiceover-all-summary">
          <div className={all.failed.length ? "text-amber-800" : "text-emerald-700"}>Done: {all.done - all.failed.length} of {all.total} sections spoken.</div>
          {all.failed.length > 0 && <ul className="ml-4 mt-1 list-disc text-stone-700">{all.failed.map((f) => <li key={f}>{f}</li>)}</ul>}
          <button className="btn-ghost mt-1" onClick={() => setAll(null)}>Dismiss</button>
        </div>
      )}
      {error && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="voiceover-error">{error}</div>}
      {data.sections.map((s) => (
        <SectionCard key={s.index} projectId={projectId} section={s} busy={busy} locked={locked} ready={ready}
          onGenerate={(redo) => run(`generate:${s.index}`, { action: "generate", section: s.index, redo })}
          onRetake={(k) => run(`retake:${s.index}:${k}`, { action: "retake", section: s.index, sentence: k })}
          onUpload={(f) => upload(s.index, f)}
          onClearUpload={() => run(`clear:${s.index}`, { action: "clear-upload", section: s.index })}
          onCancel={() => abortRef.current?.abort()} />
      ))}
    </div>
  );
}

type CardProps = {
  projectId: string; section: VoiceSection; busy: string; locked: boolean; ready: boolean;
  onGenerate: (redo: boolean) => void; onRetake: (sentence: number) => void; onUpload: (f: File) => void; onClearUpload: () => void; onCancel: () => void;
};

function SectionCard({ projectId, section: s, busy, locked, ready, onGenerate, onRetake, onUpload, onClearUpload, onCancel }: CardProps) {
  const media = (id: string) => `/api/projects/${projectId}/media/${id}`;
  const missing = s.sentences.filter((x) => !x.takeId).length;
  const working = busy === `generate:${s.index}` || busy.startsWith(`retake:${s.index}:`) || busy === `upload:${s.index}` || busy === `clear:${s.index}`;
  return (
    <div className="card space-y-3" data-testid={`vo-section-${s.index}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="font-medium">{s.index + 1}. {s.title}</div>
          <div className="text-xs text-stone-500">
            {s.uploadId ? "Your recording" : `${s.sentences.length - missing} of ${s.sentences.length} sentences spoken`}
            {s.durationSec !== undefined && ` · ${secs(s.durationSec)}`}
          </div>
        </div>
        {s.audioId ? (
          <audio controls preload="none" src={media(s.audioId)} className="h-8" data-testid={`vo-section-audio-${s.index}`} />
        ) : (
          <span className="text-xs text-amber-700">No audio yet</span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {!s.uploadId && (
          <button className={missing ? "btn-primary" : "btn-secondary"} disabled={locked || !ready} onClick={() => (missing ? onGenerate(false) : confirm("Speak every sentence of this section again?") && onGenerate(true))}
            data-testid={`vo-generate-${s.index}`}>
            {busy === `generate:${s.index}` ? "Speaking…" : missing ? `Generate takes (${missing})` : "Redo all takes"}
          </button>
        )}
        {working && busy !== `upload:${s.index}` && <button className="btn-ghost" onClick={onCancel}>Cancel</button>}
        <label className={`btn-secondary inline-block ${locked ? "pointer-events-none opacity-50" : "cursor-pointer"}`}>
          {busy === `upload:${s.index}` ? "Uploading…" : s.uploadId ? "Replace recording" : "Upload recording"}
          <input type="file" accept=".wav,.mp3,.m4a,.aac,.flac,audio/*" className="hidden" disabled={locked}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onUpload(f); }} data-testid={`vo-upload-${s.index}`} />
        </label>
        {s.uploadId && <button className="btn-ghost" disabled={locked} onClick={onClearUpload}>Use the generated takes</button>}
      </div>
      <ol className={`space-y-1 text-sm ${s.uploadId ? "opacity-50" : ""}`}>
        {s.sentences.map((x, k) => (
          <li key={k} className="flex flex-wrap items-center gap-2 border-t border-stone-100 pt-1">
            <span className="min-w-0 flex-1">{x.text}</span>
            {x.takeId && <audio controls preload="none" src={media(x.takeId)} className="h-7 w-52" />}
            {x.takeId && <span className="w-12 text-right text-xs text-stone-500">{secs(x.durationSec)}</span>}
            {!s.uploadId && x.takeId && (
              <button className="btn-ghost text-xs" disabled={locked || !ready} onClick={() => onRetake(k)} data-testid={`vo-retake-${s.index}-${k}`}>
                {busy === `retake:${s.index}:${k}` ? "Speaking…" : "Re-take"}
              </button>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R3-R6: the Voiceover board (takes, re-takes, uploads, playback, generate all with Stop).
// Impact     : New component; calls POST /api/projects/[id]/voiceover and its upload route.
//              004 R7: a Voice reference picker (Spanish / English) with a note when the chosen language has no reference.
