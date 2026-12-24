"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { TEMPLATES, TEMPLATE_NAMES, defaultFields, type TemplateName } from "@/remotion/templates";
import { ASSET_TYPE_LABELS, type Assets, type AssetShot, type StepKey } from "@/lib/pipeline";
import { generateActionFor, shotsMissingPrompt, shotsToDraw, shotsToGenerate, useGenerateAll } from "./useGenerateAll";
import { GenerateAllBar, type BulkTexts } from "./GenerateAllBar";
import { ComfyPanel } from "./ComfyPanel";
import { ImageViewer } from "./ImageViewer";

type StepsMap = Partial<Record<StepKey, { step: StepKey; version: number; status: "draft" | "approved"; data: unknown; source: string; model: string | null; createdAt: number; stale: boolean }>>;
type View = { steps: StepsMap; checklist: string[]; dropPath: string; unmatched: { name: string; reason: string }[]; waiting: string[]; approved: boolean; media: Record<string, { kind: "image" | "video"; source?: string }>; visuals: Record<string, { source: "final" | "render"; mediaId: string } | null> };

type Props = { projectId: string; data?: Assets; stale?: boolean; onSteps: (s: StepsMap) => void };

const SCAN_EVERY_MS = 5000;

const drawTexts = (skipped: string[], comfyReady: boolean): BulkTexts => ({
  testId: "draw-all",
  verb: "Drawing",
  button: (n) => `Draw remaining sketches (${n})`,
  empty: "No sketch left to draw",
  hint: (
    <>
      {comfyReady ? "Draws each shot that has a sketch prompt but no sketch yet, one at a time. Shots with a sketch or a final are left alone." : "Start ComfyUI above to draw."}
      {skipped.length > 0 && <span data-testid="draw-all-skipped"> No sketch prompt yet, skipped: {skipped.join(", ")}.</span>}
    </>
  ),
  doneNoun: "drawn",
  stoppedHelp: "Check that ComfyUI is running (Stop and Start it above), then try again.",
});

/** One grid per section, one card per shot, with the checklist of shots that still have no final visual. */
export function AssetsBoard({ projectId, data, stale, onSteps }: Props) {
  const [view, setView] = useState<Omit<View, "steps"> | null>(null);
  const [busy, setBusy] = useState<string>(""); // "start" or "<action>:<code>"
  const [error, setError] = useState("");
  const [briefs, setBriefs] = useState<Record<string, string>>({});
  const [prompts, setPrompts] = useState<Record<string, string>>({}); // unsaved sketch prompt edits
  const [viewing, setViewing] = useState<{ src: string; alt: string } | null>(null);
  const drawAbort = useRef<AbortController | null>(null);
  const drawPending = useRef(""); // shot whose Draw button was pressed: its prompt box must not save on blur
  const bulkPending = useRef(false); // Draw remaining sketches was pressed: it saves open edits itself, so boxes must not save on blur
  const shotsRef = useRef(data?.shots);
  useEffect(() => { shotsRef.current = data?.shots; });
  const closeViewer = useCallback(() => setViewing(null), []);
  const [templates, setTemplates] = useState<Record<string, { name: string; fields: Record<string, string> }>>({});
  const [elapsed, setElapsed] = useState(0);
  const [comfyReady, setComfyReady] = useState(false);
  const [sketchResult, setSketchResult] = useState<{ done: string[]; skipped: string[]; failed: { code: string; reason: string }[] } | null>(null);
  const onStepsRef = useRef(onSteps);
  useEffect(() => { onStepsRef.current = onSteps; });

  const apply = useCallback((d: View) => {
    const { steps, ...rest } = d;
    setView(rest);
    onStepsRef.current(steps);
  }, []);

  const post = useCallback(async (json: unknown) => {
    const d = await api<View>(`/api/projects/${projectId}/assets`, { method: "POST", json });
    apply(d);
    return d;
  }, [projectId, apply]);

  const started = !!data;
  // Look at the drop folder when the board opens and every few seconds while it stays open.
  useEffect(() => {
    if (!started) return;
    let live = true;
    const scan = () => post({ action: "scan" }).catch((e) => live && setError((e as Error).message));
    scan();
    const t = setInterval(scan, SCAN_EVERY_MS);
    return () => { live = false; clearInterval(t); };
  }, [started, post]);

  // seconds since a render or a sketch started (both take a while)
  useEffect(() => {
    if (!busy.startsWith("render:") && !busy.startsWith("sketch:")) return;
    const from = Date.now();
    const t = setInterval(() => setElapsed(Math.round((Date.now() - from) / 1000)), 1000);
    return () => { clearInterval(t); setElapsed(0); };
  }, [busy]);

  async function run(key: string, json: unknown) {
    setError("");
    setBusy(key);
    try {
      await post(json);
    } catch (e) {
      setError((e as Error).message);
      await post({ action: "scan" }).catch(() => {}); // an earlier brief or sketch may have been saved: show the real state
    } finally {
      setBusy("");
    }
  }

  /** 008 R1, R2: the shot's sketch becomes its final; asks first when it would replace a final or rendered clip. */
  async function applySketch(code: string, hasFinal: boolean) {
    if (hasFinal && !window.confirm(`Replace the final of ${code} with its sketch?`)) return;
    await run(`sketch-final:${code}`, { action: "sketch-final", code, replace: hasFinal });
  }

  /** 008 R3, R4: every shot with a sketch and no final gets its sketch; the shots without a sketch are named. */
  async function applyAllSketches() {
    setError("");
    setSketchResult(null);
    setBusy("sketch-finals");
    try {
      const d = (await post({ action: "sketch-finals" })) as View & { sketchFinals?: { done: string[]; skipped: string[]; failed: { code: string; reason: string }[] } };
      if (d.sketchFinals) setSketchResult(d.sketchFinals);
    } catch (e) {
      setError((e as Error).message);
      await post({ action: "scan" }).catch(() => {});
    } finally {
      setBusy("");
    }
  }

  /** Saves an unsaved prompt edit first, then draws the sketch from the shot's prompt. Cancel aborts it (and its ComfyUI job). */
  async function drawSketch(code: string) {
    setError("");
    setBusy(`sketch:${code}`);
    const ctrl = new AbortController();
    drawAbort.current = ctrl;
    try {
      const edited = prompts[code];
      if (edited !== undefined) {
        await post({ action: "save", edits: [{ code, sketchPrompt: edited }] });
        setPrompts((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== code)));
      }
      apply(await api<View>(`/api/projects/${projectId}/assets`, { method: "POST", json: { action: "sketch", code }, signal: ctrl.signal }));
    } catch (e) {
      setError(ctrl.signal.aborted ? `Sketch of ${code} cancelled.` : (e as Error).message);
      await post({ action: "scan" }).catch(() => {});
    } finally {
      drawAbort.current = null;
      drawPending.current = "";
      setBusy("");
    }
  }
  useEffect(() => () => drawAbort.current?.abort(), []); // leaving the step cancels a sketch in progress

  const generateOne = useCallback(async (code: string, signal: AbortSignal) => {
    // a shot that already has a brief only gets its sketch prompt: Joel's brief is kept
    const action = generateActionFor(shotsRef.current?.find((x) => x.code === code));
    try {
      const d = await api<View>(`/api/projects/${projectId}/assets`, { method: "POST", json: { action, code }, signal });
      apply(d);
    } catch (e) {
      await post({ action: "scan" }).catch(() => {}); // show the real state after a failed shot
      throw e;
    }
  }, [projectId, apply, post]);
  const markShot = useCallback((code: string) => setBusy(code ? `generate:${code}` : ""), []);
  const all = useGenerateAll(generateOne, markShot);

  const drawOne = useCallback(async (code: string, signal: AbortSignal) => {
    // the list was made at start: a shot that got a sketch, final or clip since then (drop folder) is left alone
    const now = shotsRef.current?.find((s) => s.code === code);
    if (now && (now.sketchId || now.finalId || now.renderId)) return;
    try {
      apply(await api<View>(`/api/projects/${projectId}/assets`, { method: "POST", json: { action: "sketch", code }, signal }));
    } catch (e) {
      await post({ action: "scan" }).catch(() => {}); // show the real state after a failed or stopped shot
      throw e;
    }
  }, [projectId, apply, post]);
  const markDraw = useCallback((code: string) => setBusy(code ? `sketch:${code}` : ""), []);
  const draw = useGenerateAll(drawOne, markDraw, "drawAll");
  const bulkRunning = all.state.running || draw.state.running;
  const drawDisabled = !!busy || !!view?.approved || !comfyReady;

  /** Saves every open brief and prompt edit in one request; returns the saved shots, or null when the save failed. */
  async function saveOpenEdits(): Promise<AssetShot[] | null> {
    const shots = data?.shots ?? [];
    const edits = shots.flatMap((s) => {
      const e: { code: string; brief?: string; sketchPrompt?: string } = { code: s.code };
      if (briefs[s.code] !== undefined && briefs[s.code] !== s.brief) e.brief = briefs[s.code];
      if (prompts[s.code] !== undefined && prompts[s.code] !== s.sketchPrompt) e.sketchPrompt = prompts[s.code];
      return e.brief !== undefined || e.sketchPrompt !== undefined ? [e] : [];
    });
    if (!edits.length) return shots;
    setBusy("save:all");
    // drop only what was saved and not typed over while the save ran
    const keep = <T extends Record<string, string>>(open: T, field: "brief" | "sketchPrompt") => Object.fromEntries(
      Object.entries(open).filter(([k, v]) => edits.find((e) => e.code === k)?.[field] !== v)) as T;
    try {
      const d = await post({ action: "save", edits });
      setBriefs((b) => keep(b, "brief"));
      setPrompts((p) => keep(p, "sketchPrompt"));
      return (d.steps.assets?.data as Assets | undefined)?.shots ?? shots;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy((b) => (b === "save:all" ? "" : b)); // never clear another action's busy
    }
  }

  /** Saves open edits, then draws every shot that still needs a sketch, from the saved shots. */
  async function drawRemaining() {
    bulkPending.current = false;
    setError("");
    const shots = await saveOpenEdits();
    if (shots) draw.start(shotsToDraw(shots));
  }

  /** Draw remaining sketches pressed: boxes skip their blur-save. If the press ends without a click, save the edits here. */
  function bulkPressed() {
    if (drawDisabled) return; // pointer events reach a disabled button: do nothing then
    bulkPending.current = true;
    const end = () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setTimeout(() => {
        if (!bulkPending.current) return; // the click ran drawRemaining
        bulkPending.current = false;
        saveOpenEdits();
      }, 0);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  async function upload(code: string, file: File) {
    setError("");
    setBusy(`upload:${code}`);
    try {
      // the raw file is the body, so the server can stream it to disk
      const res = await fetch(`/api/projects/${projectId}/media?ref=${encodeURIComponent(code)}&name=${encodeURIComponent(file.name)}`, {
        method: "POST", headers: { "Content-Type": file.type }, body: file,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Upload failed (${res.status})`);
      apply(body as View);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  if (!data) {
    return (
      <div className="card space-y-3 text-sm text-stone-600">
        <p>Create one asset slot for every shot of the approved storyboard. Each shot gets a code like S01-01.</p>
        {error && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-red-800">{error}</div>}
        <button className="btn-primary" disabled={!!busy} onClick={() => run("start", { action: "start" })}>
          {busy === "start" ? "Starting…" : "Start visual assets"}
        </button>
      </div>
    );
  }

  const missing = view?.checklist ?? data.shots.filter((s) => !s.finalId && !s.renderId).map((s) => s.code);
  const sections = new Map<number, AssetShot[]>();
  for (const s of data.shots) sections.set(s.sectionIndex, [...(sections.get(s.sectionIndex) ?? []), s]);

  const mediaUrl = (id: string) => `/api/projects/${projectId}/media/${id}`;

  return (
    <div className="space-y-4">
      <div className="card !p-3 text-sm" data-testid="checklist">
        {missing.length === 0 ? (
          <span className="text-emerald-700">All {data.shots.length} shots have a final visual.</span>
        ) : (
          <>
            <div className="font-medium"><span data-testid="checklist-count">{missing.length}</span> of {data.shots.length} shots still need a final file or clip</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {missing.map((c) => <span key={c} className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-xs text-amber-900">{c}</span>)}
            </div>
            {(() => {
              const withSketch = data.shots.filter((s) => missing.includes(s.code) && s.sketchId && s.assetType !== "animated-template").length;
              return (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button className="btn-secondary" disabled={!!busy || !!view?.approved || withSketch === 0} onClick={applyAllSketches} data-testid="sketch-finals">
                    {busy === "sketch-finals" ? "Saving sketches as finals…" : `Use sketches for all missing finals (${withSketch})`}
                  </button>
                  <span className="text-xs text-stone-500">Keeps the pencil look; a real final uploaded or dropped later replaces it.</span>
                </div>
              );
            })()}
          </>
        )}
        {sketchResult && (
          <div className="mt-2 text-xs text-stone-700" data-testid="sketch-finals-result">
            Used the sketch as final for {sketchResult.done.length} shot{sketchResult.done.length === 1 ? "" : "s"}.
            {sketchResult.skipped.length > 0 && <> No sketch yet, skipped: {sketchResult.skipped.join(", ")}.</>}
            {sketchResult.failed.length > 0 && <span className="text-red-700"> Could not use: {sketchResult.failed.map((f) => `${f.code} (${f.reason})`).join("; ")}.</span>}
          </div>
        )}
        {view && (
          <div className="mt-3 border-t border-stone-200 pt-2 text-xs text-stone-600">
            <div>Drop folder: <code data-testid="drop-path" className="break-all">{view.dropPath}</code>. Name files like <code>S01-02-title.png</code>; they are picked up within a few seconds.</div>
            {view.waiting.length > 0 && (
              <div className="mt-1 text-amber-800" data-testid="waiting">
                {view.approved
                  ? <>Assets approved: reopen to link new files. Waiting: {view.waiting.join(", ")}</>
                  : <>Still being copied: {view.waiting.join(", ")}</>}
              </div>
            )}
            {view.unmatched.length > 0 && (
              <div className="mt-1" data-testid="unmatched">
                Not matched, left in the folder:
                <ul className="ml-4 list-disc">{view.unmatched.map((u) => <li key={u.name}><code>{u.name}</code>: {u.reason}</li>)}</ul>
              </div>
            )}
          </div>
        )}
      </div>
      {stale && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="rebuild">
          The storyboard changed after these slots were made. Rebuild them to add, remove or update shots; work on unchanged shots is kept.
          <button className="btn-secondary" disabled={!!busy} onClick={() => run("start", { action: "start" })}>
            {busy === "start" ? "Rebuilding…" : "Rebuild slots from storyboard"}
          </button>
        </div>
      )}
      {error && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}

      <ComfyPanel onReady={setComfyReady} locked={busy.startsWith("sketch:")} />
      <GenerateAllBar
        todo={shotsToGenerate(data.shots)}
        state={all.state}
        disabled={!!busy || !!view?.approved}
        onStart={(codes) => { setError(""); all.start(codes); }}
        onStop={all.stop}
        onDismiss={all.dismiss}
      />
      <GenerateAllBar
        todo={shotsToDraw(data.shots.map((s) => (prompts[s.code] !== undefined ? { ...s, sketchPrompt: prompts[s.code] } : s)))}
        state={draw.state}
        disabled={drawDisabled}
        onPointerDown={bulkPressed}
        onStart={() => { drawRemaining(); }}
        onStop={draw.stop}
        onDismiss={draw.dismiss}
        texts={drawTexts(shotsMissingPrompt(data.shots.map((s) => (prompts[s.code] !== undefined ? { ...s, sketchPrompt: prompts[s.code] } : s))), comfyReady)}
      />

      {[...sections.entries()].map(([i, shots]) => (
        <section key={i} aria-label={`Section ${i + 1}: ${shots[0].sectionTitle}`}>
          <h2 className="mb-2 text-sm font-semibold">{i + 1}. {shots[0].sectionTitle}</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shots.map((shot) => {
              const done = !!(shot.finalId || shot.renderId);
              const visual = view?.visuals[shot.code] ?? (shot.renderId || shot.finalId ? { source: shot.renderId ? "render" as const : "final" as const, mediaId: (shot.renderId || shot.finalId)! } : null);
              const shownId = visual?.mediaId || shot.sketchId;
              const kind = shownId ? view?.media[shownId]?.kind : undefined;
              const isTemplate = shot.assetType === "animated-template";
              const text = briefs[shot.code] ?? shot.brief;
              const tpl = templates[shot.code] ?? shot.template ?? { name: "title-card", fields: defaultFields("title-card", shot) };
              const setTpl = (t: { name: string; fields: Record<string, string> }) => setTemplates({ ...templates, [shot.code]: t });
              const working = busy.endsWith(`:${shot.code}`);
              // 008 CA1: once the sketch is the final, the card's sketch tools are locked (Back to sketch unlocks; Upload final still replaces it)
              const sketchFinal = visual?.source === "final" && view?.media[visual.mediaId]?.source === "sketch";
              return (
                <div key={shot.code} className="card space-y-2 !p-3" data-testid={`slot-${shot.code}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm font-semibold">{shot.code}</span>
                    <span className={`rounded px-1.5 py-0.5 text-xs ${done ? "bg-emerald-100 text-emerald-900" : "bg-stone-100 text-stone-600"}`}>
                      {visual ? (visual.source === "render" ? "Rendered clip" : view?.media[visual.mediaId]?.source === "sketch" ? "Final: sketch" : "Final file") : shot.sketchId ? "Sketch only" : "Empty"}
                    </span>
                  </div>
                  <div className="text-xs text-stone-500">{ASSET_TYPE_LABELS[shot.assetType]} · {shot.durationSec}s</div>
                  <div className="flex aspect-video items-center justify-center overflow-hidden rounded bg-stone-100 text-xs text-stone-400">
                    {visual?.source === "render" ? (
                      <div className="p-2 text-center text-stone-600" data-testid={`render-ready-${shot.code}`}>
                        ProRes 4444 clip with alpha, {shot.durationSec}s, ready<br />
                        <a className="underline" href={mediaUrl(visual.mediaId)} target="_blank" rel="noreferrer">Open or download the clip</a>
                      </div>
                    ) : shownId && kind === "video" ? (
                      <video className="h-full w-full object-contain" src={mediaUrl(shownId)} controls muted preload="metadata" />
                    ) : shownId && kind === "image" ? (
                      <button
                        type="button" className="h-full w-full cursor-zoom-in" title="Click to open large and zoom"
                        aria-label={`Open ${shot.code} ${visual ? "final" : "sketch"} large`}
                        onClick={() => setViewing({ src: mediaUrl(shownId), alt: `${shot.code} ${visual ? "final" : "sketch"}` })}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img className="h-full w-full object-contain" src={mediaUrl(shownId)} alt={`${shot.code} ${visual ? "final" : "sketch"}`} />
                      </button>
                    ) : (
                      "No visual yet"
                    )}
                  </div>
                  <p className="text-xs text-stone-700">{shot.visual}</p>
                  <div>
                    <label className="label">Brief</label>
                    <textarea
                      className="field h-24 text-xs" aria-label={`Brief ${shot.code}`} value={text} disabled={bulkRunning}
                      onChange={(e) => setBriefs({ ...briefs, [shot.code]: e.target.value })}
                      onBlur={() => {
                        if (bulkPending.current) return; // Draw remaining sketches saves this edit itself
                        if (briefs[shot.code] === undefined || briefs[shot.code] === shot.brief) return;
                        const brief = briefs[shot.code];
                        run(`save:${shot.code}`, { action: "save", edits: [{ code: shot.code, brief }] }).then(() => setBriefs((b) => Object.fromEntries(Object.entries(b).filter(([k]) => k !== shot.code))));
                      }}
                    />
                  </div>
                  {!isTemplate && (
                    <div>
                      <label className="label">Sketch prompt</label>
                      <textarea
                        className="field h-16 text-xs" aria-label={`Sketch prompt ${shot.code}`} maxLength={1000} readOnly={sketchFinal}
                        placeholder="Generate drafts this. Main subject first, then action, framing and background. English, no colours or text."
                        value={prompts[shot.code] ?? shot.sketchPrompt}
                        onChange={(e) => setPrompts({ ...prompts, [shot.code]: e.target.value })}
                        disabled={bulkRunning}
                        onBlur={() => {
                          if (bulkPending.current) return; // Draw remaining sketches saves this edit itself
                          const edited = prompts[shot.code];
                          if (edited === undefined || busy.startsWith(`sketch:${shot.code}`)) return;
                          // Draw sketch was pressed: it saves this edit itself (a save here would disable the button mid-click).
                          // A pointer-down flag, not relatedTarget: Safari and Firefox on macOS do not focus buttons on click.
                          if (drawPending.current === shot.code) return;
                          if (edited === shot.sketchPrompt) { setPrompts((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== shot.code))); return; }
                          run(`save:${shot.code}`, { action: "save", edits: [{ code: shot.code, sketchPrompt: edited }] })
                            .then(() => setPrompts((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== shot.code))));
                        }}
                      />
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        {busy === `sketch:${shot.code}` ? (
                          <>
                            <span className="text-xs text-stone-600">Drawing… {elapsed}s</span>
                            {draw.state.running
                              ? <button className="btn-ghost" onClick={draw.stop} disabled={draw.state.stopping}>Stop</button>
                              : <button className="btn-ghost" onClick={() => drawAbort.current?.abort()}>Cancel</button>}
                          </>
                        ) : (
                          <button
                            className="btn-primary" onClick={() => drawSketch(shot.code)}
                            onPointerDown={() => { drawPending.current = shot.code; }}
                            onBlur={() => {
                              // pressed but not clicked (pointer dragged off): save the edit so it is not lost
                              if (drawPending.current !== shot.code || busy) return;
                              drawPending.current = "";
                              const edited = prompts[shot.code];
                              if (edited !== undefined && edited !== shot.sketchPrompt) {
                                run(`save:${shot.code}`, { action: "save", edits: [{ code: shot.code, sketchPrompt: edited }] })
                                  .then(() => setPrompts((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== shot.code))));
                              }
                            }}
                            disabled={!!busy || sketchFinal || !comfyReady || !(prompts[shot.code] ?? shot.sketchPrompt).trim()}
                            title={!comfyReady ? "Start ComfyUI above first" : undefined}
                          >
                            {shot.sketchId ? "Redraw sketch" : "Draw sketch"}
                          </button>
                        )}
                        {!comfyReady && <span className="text-xs text-stone-500">Start ComfyUI above to draw.</span>}
                      </div>
                    </div>
                  )}
                  {isTemplate && (
                    <div className="space-y-2 rounded border border-stone-200 bg-stone-50 p-2" data-testid={`template-${shot.code}`}>
                      <p className="text-xs text-stone-600">Finish this shot by rendering a template, or upload a finished clip.</p>
                      <select
                        className="field text-xs" aria-label={`Template ${shot.code}`} value={tpl.name}
                        onChange={(e) => setTpl({ name: e.target.value, fields: defaultFields(e.target.value as TemplateName, shot) })}
                      >
                        {TEMPLATE_NAMES.map((n) => <option key={n} value={n}>{TEMPLATES[n].label}</option>)}
                      </select>
                      {(TEMPLATES[tpl.name as TemplateName]?.fields ?? []).map((f) => (
                        <div key={f.key}>
                          <label className="label">{f.label}{f.required ? "" : " (optional)"}</label>
                          {f.multiline ? (
                            <textarea className="field h-16 text-xs" aria-label={`${f.label} ${shot.code}`} value={tpl.fields[f.key] ?? ""} onChange={(e) => setTpl({ ...tpl, fields: { ...tpl.fields, [f.key]: e.target.value } })} />
                          ) : (
                            <input className="field text-xs" aria-label={`${f.label} ${shot.code}`} value={tpl.fields[f.key] ?? ""} onChange={(e) => setTpl({ ...tpl, fields: { ...tpl.fields, [f.key]: e.target.value } })} />
                          )}
                        </div>
                      ))}
                      <button className="btn-primary" disabled={!!busy} onClick={() => run(`render:${shot.code}`, { action: "render", code: shot.code, template: tpl })}>
                        {busy === `render:${shot.code}` ? `Rendering… ${elapsed}s` : shot.renderId ? "Render again" : "Render clip"}
                      </button>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      className="btn-secondary" disabled={!!busy || sketchFinal}
                      onClick={() => {
                        const editing = prompts[shot.code] !== undefined && prompts[shot.code] !== shot.sketchPrompt;
                        if (!isTemplate && (shot.sketchPromptEdited || editing)
                          && !window.confirm(`Replace your sketch prompt for ${shot.code} with a new AI draft? The brief is rewritten too.`)) return;
                        setPrompts((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== shot.code)));
                        run(`generate:${shot.code}`, { action: "generate", code: shot.code });
                      }}
                    >
                      {busy === `generate:${shot.code}` ? "Working…" : isTemplate ? "Generate brief" : "Generate brief + sketch prompt"}
                    </button>
                    {!isTemplate && shot.sketchId && (sketchFinal ? (
                      <button className="btn-secondary" disabled={!!busy || !!view?.approved} title="Removes the sketch as final, so the sketch can be changed again"
                        onClick={() => run(`sketch-final-undo:${shot.code}`, { action: "sketch-final-undo", code: shot.code })} data-testid={`sketch-final-undo-${shot.code}`}>
                        {busy === `sketch-final-undo:${shot.code}` ? "Unlocking…" : "Back to sketch"}
                      </button>
                    ) : (
                      <button className="btn-secondary" disabled={!!busy || !!view?.approved} onClick={() => applySketch(shot.code, done)} data-testid={`sketch-final-${shot.code}`}>
                        {busy === `sketch-final:${shot.code}` ? "Saving…" : "Use sketch as final"}
                      </button>
                    ))}
                    <label className={`btn-secondary cursor-pointer ${busy ? "pointer-events-none opacity-50" : ""}`}>
                      {busy === `upload:${shot.code}` ? "Uploading…" : "Upload final"}
                      <input
                        type="file" accept="image/*,video/*" className="sr-only" aria-label={`Upload final for ${shot.code}`} disabled={!!busy}
                        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(shot.code, f); }}
                      />
                    </label>
                  </div>
                  {working && !busy.startsWith("sketch:") && <div className="text-xs text-stone-500">Working…</div>}
                </div>
              );
            })}
          </div>
        </section>
      ))}
      {viewing && <ImageViewer src={viewing.src} alt={viewing.alt} onClose={closeViewer} />}
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Added "Generate all" (GenerateAllBar + useGenerateAll) above the shot grid, and the ComfyUI panel (start/stop) above it.
//              Joel: each shot has an editable Sketch prompt (AI draft from Generate) and a Draw sketch button (Cancel while drawing);
//              clicking an image opens it large with zoom (ImageViewer).
//              Joel: Generate asks before replacing a sketch prompt he edited (saved or still being typed).
//              Review F36-F38, F44: Generate all only drafts the prompt of a shot that has a brief; a pointer-down flag keeps the
//              Draw click from being lost in Safari, and an unclicked Draw saves the edit; text boxes are locked during Generate all.
//              005 (2026-12-24): "Draw remaining sketches" bar under Generate all: saves open edits, then draws every shot with a
//              prompt and no sketch/final/clip, one at a time through the same runner; boxes lock during either run; a card's
//              Cancel becomes Stop (the whole run) while it runs.
//              Review F77-F83: no run starts after the board closed; a press on the disabled button does nothing and a save
//              never clears another action's busy; a shot linked during the run is skipped; edits typed during the pre-run
//              save are kept; pointercancel also ends the press.
// Impact     : Generate and Generate all draft brief + sketch prompt only (no ComfyUI needed). Draw sketch saves an unsaved prompt
//              edit, then calls the "sketch" action; it is disabled until ComfyUI runs with the model (always ready when images are mocked).
//              008 (2026-12-25): Use sketch as final on cards with a sketch (asks before replacing a final), Use sketches for all
//              missing finals with the skipped shots named, and a 'Final: sketch' badge.
//              CA1 (Joel): a card whose final is its sketch locks Generate, Draw/Redraw and the sketch prompt; Back to sketch unlocks it.
