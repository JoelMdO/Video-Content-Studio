"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { ComfyPanel } from "./ComfyPanel";
import { GenerateAllBar, type BulkTexts } from "./GenerateAllBar";
import { useGenerateAll } from "./useGenerateAll";
import { MoveFrame } from "@/remotion/MoveFrame";
import { MOTION_INTENSITIES, MOTION_LABELS, MOTION_PRESETS, isAiMotion, moveAt, needsDepth, type MotionIntensity, type MotionPreset } from "@/remotion/motion";
import { CONFIRM_REPLACE, VOICE_BUSY } from "@/lib/animate/messages";
import { FPS } from "@/remotion/templates";
import type { Animate, AnimateShot, StepKey } from "@/lib/pipeline";

type StepsMap = Partial<Record<StepKey, { step: StepKey; version: number; status: "draft" | "approved"; data: unknown; source: string; model: string | null; createdAt: number; stale: boolean }>>;
type EntryState = { frames: number; slotFrames: number; clipFresh: boolean; hasDepth: boolean; stillChanged: boolean };
type AiJob = { code: string; startedAt: number; step: number; total: number; phase: "generating" | "building" };
type View = { steps: StepsMap; approved: boolean; states: Record<string, EntryState>; blockers: string[]; media: Record<string, { kind: string }>; aiJob: AiJob | null; aiStatus?: { missing: string[] } };
type Patch = { preset?: MotionPreset; intensity?: MotionIntensity; focus?: { x: number; y: number }; motionPrompt?: string };
type Props = { projectId: string; data?: Animate; approved: boolean; stale?: boolean; onSteps: (s: StepsMap) => void };

const RENDER_ALL_TEXTS: BulkTexts = {
  testId: "render-all",
  verb: "Rendering",
  button: (n) => `Render all (${n} clips)`,
  empty: "Every move has an up-to-date clip",
  hint: "Renders each shot that has a move but no up-to-date clip, one at a time. Depth moves make their depth map first.",
  doneNoun: "rendered",
  stoppedHelp: "Check the error above; depth moves need ComfyUI running with the depth model.",
};

/** 006 Animate: one card per still shot with its move, a preview in the browser, and the rendered clip. */
export function AnimateBoard({ projectId, data, approved, stale, onSteps }: Props) {
  const [view, setView] = useState<Omit<View, "steps"> | null>(null);
  const [busy, setBusy] = useState(""); // "start" | "<action>:<code>"
  const [error, setError] = useState("");
  const [comfyReady, setComfyReady] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [aiMissing, setAiMissing] = useState<string[] | null>(null); // 007 R7: null until checked
  const aiAbort = useRef<AbortController | null>(null);
  const onStepsRef = useRef(onSteps);
  useEffect(() => { onStepsRef.current = onSteps; });

  const apply = useCallback((d: View) => {
    const { steps, aiStatus, ...rest } = d;
    setView(rest);
    if (aiStatus) setAiMissing(aiStatus.missing);
    onStepsRef.current(steps);
  }, []);
  const url = `/api/projects/${projectId}/animate`;
  const post = useCallback(async (json: unknown, signal?: AbortSignal) => apply(await api<View>(url, { method: "POST", json, signal })), [url, apply]);
  const refresh = useCallback(() => api<View>(url).then(apply), [url, apply]);

  const started = !!data;
  const version = JSON.stringify(data ?? null);
  useEffect(() => {
    if (started) refresh().catch((e) => setError((e as Error).message));
  }, [started, version, refresh]);

  // 007 R7: once ComfyUI runs and a shot uses AI motion, ask what AI motion still needs
  const anyAi = !!data?.shots.some((e) => isAiMotion(e.preset));
  const checkAi = useCallback(() => post({ action: "ai-status" }).catch((err) => setError((err as Error).message)), [post]);
  const onComfyReady = useCallback((ready: boolean) => {
    setComfyReady(ready);
    if (ready && anyAi) checkAi();
  }, [anyAi, checkAi]);

  // 007 R9: while AI motion runs, the board reads its progress
  const generating = busy.startsWith("generate:");
  useEffect(() => {
    if (!generating) return;
    const t = setInterval(() => { api<View>(url).then((d) => setView((v) => (v ? { ...v, aiJob: d.aiJob } : v))).catch(() => {}); }, 2000);
    return () => clearInterval(t);
  }, [generating, url]);

  useEffect(() => {
    if (!busy.startsWith("render:") && !busy.startsWith("depth:") && !busy.startsWith("generate:")) return;
    const from = Date.now();
    const t = setInterval(() => setElapsed(Math.round((Date.now() - from) / 1000)), 1000);
    return () => { clearInterval(t); setElapsed(0); };
  }, [busy]);

  async function run(key: string, json: unknown, signal?: AbortSignal) {
    setError("");
    setBusy(key);
    try {
      await post(json, signal);
    } catch (e) {
      setError((e as Error).message);
      await refresh().catch(() => {});
    } finally {
      setBusy((b) => (b === key ? "" : b));
    }
  }

  /** R3, R4: saves a change of move; a depth move without a depth map gets one right away (when ComfyUI is ready). */
  async function change(e: AnimateShot, patch: Patch) {
    await run(`save:${e.code}`, { action: "save", edits: [{ code: e.code, ...patch }] });
    const preset = patch.preset ?? e.preset;
    if (patch.preset && isAiMotion(preset) && comfyReady) await checkAi();
    if (patch.preset && needsDepth(preset) && !view?.states[e.code]?.hasDepth && comfyReady) {
      await run(`depth:${e.code}`, { action: "depth", code: e.code });
    }
  }

  /** 007 R2, R3: drafts the motion prompt; asks before replacing Joel's own words. */
  async function draft(e: AnimateShot) {
    setError("");
    setBusy(`draft:${e.code}`);
    try {
      try {
        await post({ action: "draft-motion", code: e.code });
      } catch (err) {
        if ((err as Error).message !== CONFIRM_REPLACE) throw err;
        if (!window.confirm("Replace your own motion prompt with a new AI draft?")) return;
        await post({ action: "draft-motion", code: e.code, replace: true });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy((b) => (b === `draft:${e.code}` ? "" : b));
    }
  }

  /** 007 R4, R10: generates the AI motion; Stop drops the request, which cancels the job in ComfyUI. */
  async function generate(e: AnimateShot) {
    const ctl = new AbortController();
    aiAbort.current = ctl;
    await run(`generate:${e.code}`, { action: "generate-motion", code: e.code }, ctl.signal);
    aiAbort.current = null;
  }

  async function stopVoice() {
    setError("");
    try {
      await api("/api/voice-engine", { method: "POST", json: { action: "stop" } });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const renderOne = useCallback(async (code: string, signal: AbortSignal) => {
    try {
      await post({ action: "render", code }, signal);
    } catch (err) {
      await refresh().catch(() => {});
      throw err;
    }
  }, [post, refresh]);
  const markShot = useCallback((code: string) => setBusy(code ? `render:${code}` : ""), []);
  const all = useGenerateAll(renderOne, markShot, "renderAll");

  if (!data) {
    return (
      <div className="card space-y-3 text-sm text-stone-600">
        <p>Give still shots a camera move (push in, pan, parallax and more). Every shot starts with no move, so it keeps its still.</p>
        {error && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-red-800">{error}</div>}
        <button className="btn-primary" disabled={!!busy} onClick={() => run("start", { action: "start" })}>
          {busy === "start" ? "Starting…" : "Start Animate"}
        </button>
      </div>
    );
  }

  const locked = approved || !!busy;
  const states = view?.states ?? {};
  const todo = data.shots.filter((e) => e.preset !== "none" && !isAiMotion(e.preset) && states[e.code] && !states[e.code].clipFresh && !states[e.code].stillChanged).map((e) => e.code);
  const outdated = stale || data.shots.some((e) => states[e.code]?.stillChanged);
  const media = (id: string) => `/api/projects/${projectId}/media/${id}`;

  return (
    <div className="space-y-4">
      {outdated && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="animate-rebuild">
          The visual assets or the voiceover changed after these moves were set up. Rebuild to pick up the new stills and lengths; moves of unchanged shots are kept.
          <button className="btn-secondary" disabled={locked} onClick={() => run("start", { action: "start" })}>Rebuild from assets</button>
        </div>
      )}
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="animate-error">
          {error}
          {error === VOICE_BUSY && <button className="btn-secondary ml-3" onClick={stopVoice} data-testid="stop-voice">Stop voice engine</button>}
        </div>
      )}
      {anyAi && aiMissing && aiMissing.length > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" data-testid="ai-missing">
          AI motion needs, in ComfyUI: {aiMissing.join("; ")}. Camera moves still work.
          <button className="btn-ghost ml-2" onClick={checkAi}>Check again</button>
        </div>
      )}
      {!approved && view?.blockers.length ? <div className="text-xs text-amber-800" data-testid="animate-blockers">Before approval: {view.blockers.join("; ")}.</div> : null}
      {data.moving.length > 0 && (
        <div className="text-xs text-stone-600" data-testid="animate-moving">Already moving (video or template clip): {data.moving.join(", ")}.</div>
      )}

      <ComfyPanel onReady={onComfyReady} locked={busy.startsWith("depth:") || busy.startsWith("render:") || generating} />
      <GenerateAllBar todo={todo} state={all.state} disabled={locked} onStart={(codes) => { setError(""); all.start(codes); }} onStop={all.stop} onDismiss={all.dismiss} texts={RENDER_ALL_TEXTS} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data.shots.map((e) => (
          <MoveCard
            key={e.code} entry={e} state={states[e.code]} still={media(e.stillId)} mask={e.depthId ? media(e.depthId) : undefined}
            clip={e.clipId ? media(e.clipId) : undefined} preview={e.previewId ? media(e.previewId) : undefined}
            busy={busy} elapsed={elapsed} locked={locked || all.state.running} comfyReady={comfyReady}
            aiReady={aiMissing !== null && aiMissing.length === 0} aiJob={view?.aiJob ?? null}
            onChange={(patch) => change(e, patch)}
            onDraft={() => draft(e)}
            onSeed={() => run(`seed:${e.code}`, { action: "seed", code: e.code })}
            onGenerate={() => generate(e)}
            onStop={() => aiAbort.current?.abort()}
            onDepth={() => run(`depth:${e.code}`, { action: "depth", code: e.code })}
            onRender={() => run(`render:${e.code}`, { action: "render", code: e.code })}
          />
        ))}
      </div>
    </div>
  );
}

type CardProps = {
  entry: AnimateShot; state?: EntryState; still: string; mask?: string; clip?: string; preview?: string; busy: string; elapsed: number; locked: boolean; comfyReady: boolean;
  aiReady: boolean; aiJob: AiJob | null;
  onChange: (patch: Patch) => void;
  onDraft: () => void;
  onSeed: () => void;
  onGenerate: () => void;
  onStop: () => void;
  onDepth: () => void;
  onRender: () => void;
};

function MoveCard({ entry: e, state, still, mask, clip, preview: previewSrc, busy, elapsed, locked, comfyReady, aiReady, aiJob, onChange, onDraft, onSeed, onGenerate, onStop, onDepth, onRender }: CardProps) {
  const [t, setT] = useState<number | null>(null); // preview time 0..1 while previewing
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const depthMove = needsDepth(e.preset);
  const ai = isAiMotion(e.preset);
  // what Joel is typing, until it is saved; a new saved prompt (an AI draft) replaces it
  const [edit, setEdit] = useState<{ base: string; text: string } | null>(null);
  const prompt = edit && edit.base === e.motionPrompt ? edit.text : e.motionPrompt;
  const seconds = (state?.slotFrames ?? FPS) / FPS; // the move plays over the slot; the clip's extra second only holds the end

  /** R6: plays the move over the still in the browser, at the clip's length, with the same maths as the render. */
  function preview() {
    cancelAnimationFrame(raf.current);
    const from = performance.now();
    const tick = (now: number) => {
      const p = (now - from) / 1000 / seconds;
      if (p >= 1) { setT(null); return; }
      setT(p);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  }

  const status = e.preset === "none" ? "Keeps the still"
    : state?.stillChanged ? "Still changed: rebuild"
    : state?.clipFresh ? "Clip ready"
    : e.clipId ? "Clip out of date"
    : ai ? "Not generated"
    : "Not rendered";
  const working = busy.endsWith(`:${e.code}`);

  return (
    <div className="card space-y-2 !p-3" data-testid={`move-${e.code}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-sm font-semibold">{e.code}</span>
        <span className={`rounded px-1.5 py-0.5 text-xs ${state?.clipFresh && e.preset !== "none" ? "bg-emerald-100 text-emerald-900" : "bg-stone-100 text-stone-600"}`} data-testid={`move-status-${e.code}`}>{status}</span>
      </div>
      <div
        className={`relative aspect-video overflow-hidden rounded bg-stone-900 ${locked || ai ? "" : "cursor-crosshair"}`}
        title={ai ? undefined : "Click to set the focus point of the move"}
        data-testid={`move-frame-${e.code}`}
        onClick={(ev) => {
          if (locked || ai) return;
          const r = ev.currentTarget.getBoundingClientRect();
          const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;
          onChange({ focus: { x: round((ev.clientX - r.left) / r.width), y: round((ev.clientY - r.top) / r.height) } });
        }}
      >
        {ai && previewSrc && state?.clipFresh ? (
          <video className="h-full w-full object-cover" src={previewSrc} controls muted playsInline data-testid={`move-video-${e.code}`} />
        ) : <MoveFrame src={still} maskSrc={depthMove && state?.hasDepth ? mask : undefined} move={moveAt(e.preset, e.intensity, e.focus, t ?? 0)} />}
        {t === null && !ai && (
          <span className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-amber-500 shadow"
            style={{ left: `${e.focus.x * 100}%`, top: `${e.focus.y * 100}%` }} data-testid={`move-focus-${e.code}`} />
        )}
        {t !== null && <span className="absolute bottom-1 right-2 text-xs text-white/80" data-testid={`move-previewing-${e.code}`}>Preview {(t * seconds).toFixed(1)} s</span>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs">
          <span className="label">Move</span>
          <select className="field text-xs" aria-label={`Move ${e.code}`} value={e.preset} disabled={locked} onChange={(ev) => onChange({ preset: ev.target.value as MotionPreset })}>
            {MOTION_PRESETS.map((p) => <option key={p} value={p}>{MOTION_LABELS[p]}</option>)}
          </select>
        </label>
        <label className="text-xs">
          <span className="label">Intensity</span>
          <select className="field text-xs" aria-label={`Intensity ${e.code}`} value={e.intensity} disabled={locked || e.preset === "none" || ai} onChange={(ev) => onChange({ intensity: ev.target.value as MotionIntensity })}>
            {MOTION_INTENSITIES.map((i) => <option key={i} value={i}>{i[0].toUpperCase() + i.slice(1)}</option>)}
          </select>
        </label>
      </div>
      {depthMove && (
        <div className="text-xs text-stone-600" data-testid={`move-depth-${e.code}`}>
          {busy === `depth:${e.code}` ? `Making the depth map… ${elapsed}s`
            : state?.hasDepth ? "Depth map ready."
            : <>No depth map yet. <button className="btn-ghost" disabled={locked || !comfyReady} onClick={onDepth}>Make depth map</button>{!comfyReady && " Start ComfyUI above first."}</>}
        </div>
      )}
      {ai && (
        <div className="space-y-2" data-testid={`move-ai-${e.code}`}>
          <label className="block text-xs">
            <span className="label">Motion prompt (English: what moves, then the camera)</span>
            <textarea
              className="field text-xs" rows={3} maxLength={600} value={prompt} disabled={locked} aria-label={`Motion prompt ${e.code}`}
              placeholder="the pilot turns his head slowly, clouds drift, slow push in"
              onChange={(ev) => setEdit({ base: e.motionPrompt, text: ev.target.value })}
              onBlur={() => { if (prompt !== e.motionPrompt) onChange({ motionPrompt: prompt }); }}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button className="btn-ghost" disabled={locked} onClick={onDraft}>{busy === `draft:${e.code}` ? "Drafting…" : "Draft motion prompt"}</button>
            <button className="btn-ghost" disabled={locked} onClick={onSeed} title="Another take: the next Generate motion gives a different result">New seed</button>
            <span className="text-stone-500" data-testid={`move-seed-${e.code}`}>{e.seed !== undefined ? `Seed ${e.seed}` : "Seed picked on first generate"}</span>
          </div>
          <p className="text-xs text-stone-500">AI motion changes the picture: check faces, hands and on-screen text in the result. It can take many minutes on this Mac.</p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {ai ? (
          busy === `generate:${e.code}` ? (
            <>
              <span className="text-xs text-stone-700" data-testid={`move-progress-${e.code}`}>
                {aiJob?.phase === "building" ? "Building the clip…" : aiJob?.total ? `Generating… step ${aiJob.step} of ${aiJob.total}` : "Generating…"} {elapsed}s
              </span>
              <button className="btn-secondary" onClick={onStop}>Stop</button>
            </>
          ) : (
            <button className="btn-primary" disabled={locked || !!state?.stillChanged || !e.motionPrompt.trim() || prompt !== e.motionPrompt || !comfyReady || !aiReady}
              title={!comfyReady ? "Start ComfyUI above first" : !aiReady ? "AI motion is not ready in ComfyUI (see above)" : undefined} onClick={onGenerate}>
              {e.clipId ? "Generate again" : "Generate motion"}
            </button>
          )
        ) : (
        <>
        <button className="btn-secondary" disabled={e.preset === "none" || t !== null || (depthMove && !state?.hasDepth)} onClick={preview}>Preview ({seconds.toFixed(1)} s)</button>
        <button className="btn-primary" disabled={locked || e.preset === "none" || !!state?.stillChanged} onClick={onRender}>
          {busy === `render:${e.code}` ? `Rendering… ${elapsed}s` : e.clipId ? "Render again" : "Render clip"}
        </button>
        </>
        )}
        {clip && state?.clipFresh && e.preset !== "none" && <a className="text-xs underline" href={clip} target="_blank" rel="noreferrer">Open clip</a>}
      </div>
      {working && busy.startsWith("save:") && <div className="text-xs text-stone-500">Saving…</div>}
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 006 Animate R3-R7: move, intensity and focus point per still shot, a depth map for depth moves, a browser
//              preview with the render's own maths (MoveFrame + moveAt), Render clip and Render all with Stop.
//              Review F89: the preview plays over the slot's length, like the move in the clip.
// Impact     : New component, shown by Workspace for the "animate" step; calls /api/projects/[id]/animate only.
//              007 (2026-12-24): AI motion on a card: motion prompt (Draft asks before replacing Joel's words), New seed,
//              Generate motion with progress and Stop, the H.264 preview player, what ComfyUI still needs, and a Stop voice
//              engine offer (that one also calls /api/voice-engine). Render all leaves AI motion shots out.
