import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomInt } from "node:crypto";
import type { AddressInfo } from "node:net";
import { eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db, schema } from "../db";
import { getAssetsStep, getProject, getStep, getSteps, requireApprovedAssets, requireApprovedVoiceover, saveStep } from "../projects";
import { AnimateSchema, type Animate, type AnimateShot, type Article, type Script } from "../pipeline";
import { getMedia, mediaFolder, resolveMediaPath, storeExisting } from "../assets/media";
import { imageIsMocked, makeDepthImage, makeWanFrames, wanMissing } from "../assets/comfy";
import { getSettings } from "../settings";
import { generateMotionPrompt } from "../ai/generate";
import { voiceEngineStatus } from "../voice/engine";
import { CONFIRM_REPLACE, VOICE_BUSY } from "./messages";
import { framesToClip, makePreview, mockFrames, writeFrames } from "./motion-ai";
import { chromeExecutable, probeClip, serveUrl } from "../assets/render";
import { ffmpeg } from "../voice/audio";
import { MOTION_INTENSITIES, MOTION_PRESETS, isAiMotion, needsDepth } from "../../remotion/motion";
import { FPS } from "../../remotion/templates";
import { animateBlockers, buildAnimate, clipKeyOf, entryStates, readyToGenerate, readyToRender } from "./rules";

/** R1: Animate works on approved assets and an approved, up-to-date voiceover (it renders each shot at its fitted length). */
export function requireAnimateInputs(projectId: string) {
  requireApprovedAssets(projectId);
  try {
    requireApprovedVoiceover(projectId);
  } catch {
    throw new Error("Approve the voiceover first: Animate renders each shot at the length fitted to the voiceover.");
  }
  if (getSteps(projectId).voiceover?.stale) throw new Error("The visual assets changed after the voiceover was approved: approve the voiceover again first.");
}

/** Media rows the entries and assets point at, by id: creation time (which visual is current) and kind (still or video). */
function mediaOf(ids: (string | undefined)[]) {
  const want = ids.filter((x): x is string => !!x);
  const rows = want.length ? db.select().from(schema.media).where(inArray(schema.media.id, want)).all() : [];
  return Object.fromEntries(rows.map((r) => [r.id, { createdAt: r.createdAt, kind: r.kind }]));
}

function inputs(projectId: string) {
  requireAnimateInputs(projectId);
  const shots = getAssetsStep(projectId)!.data.shots;
  const fitted = getStep(projectId, "voiceover")!.data.fitted;
  return { shots, fitted };
}

function current(projectId: string) {
  const cur = getStep(projectId, "animate");
  if (!cur) throw new Error("Start Animate first.");
  return cur;
}

/** R2: one entry per still shot. Again later (Rebuild from assets) it keeps the moves of unchanged shots. */
export function startAnimate(projectId: string) {
  const { shots } = inputs(projectId);
  const prev = getStep(projectId, "animate");
  const media = mediaOf([...shots.flatMap((s) => [s.finalId, s.renderId])]);
  saveStep(projectId, "animate", buildAnimate(shots, media, prev?.data), "edit");
}

/** Changes entries of the latest version (read right before the write, no await in between) and saves a new draft. */
function updateEntries(projectId: string, patches: Record<string, (e: AnimateShot) => AnimateShot>) {
  inputs(projectId);
  const { status, data } = current(projectId);
  if (status === "approved") throw new Error("Animate is approved: reopen it to change a move.");
  const unknown = Object.keys(patches).filter((c) => !data.shots.some((e) => e.code === c));
  if (unknown.length) throw new Error(`Shot ${unknown.join(", ")} has no still to animate.`);
  saveStep(projectId, "animate", { ...data, shots: data.shots.map((e) => (patches[e.code] ? patches[e.code](e) : e)) }, "edit");
}

export const MoveEditsSchema = z.array(z.object({
  code: z.string().regex(/^S\d{2}-\d{2}$/),
  preset: z.enum(MOTION_PRESETS).optional(),
  intensity: z.enum(MOTION_INTENSITIES).optional(),
  focus: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
  motionPrompt: z.string().max(600).optional(),
})).max(1200);

/** R3: Joel's choice of move, intensity and focus point per shot. */
export function saveMoves(projectId: string, edits: z.infer<typeof MoveEditsSchema>) {
  const patches: Record<string, (e: AnimateShot) => AnimateShot> = {};
  for (const m of edits) {
    patches[m.code] = (e) => ({
      ...e, ...(m.preset ? { preset: m.preset } : {}), ...(m.intensity ? { intensity: m.intensity } : {}), ...(m.focus ? { focus: m.focus } : {}),
      // 007 R3: Joel's own words are marked, so a new AI draft asks before replacing them
      ...(m.motionPrompt !== undefined && m.motionPrompt !== e.motionPrompt ? { motionPrompt: m.motionPrompt, promptEdited: true } : {}),
    });
  }
  updateEntries(projectId, patches);
}

/** Review F93: depth maps and renders take minutes; refuse them up front while Animate is approved. */
function requireDraft(projectId: string) {
  if (current(projectId).status === "approved") throw new Error("Animate is approved: reopen it to change a move.");
}

/** Links new media to an entry; if that fails (Animate approved meanwhile, shot gone), the unused file and row are removed. */
function linkOrDiscard(projectId: string, mediaId: string, link: () => void) {
  try {
    link();
  } catch (err) {
    discardMedia(projectId, mediaId);
    throw err;
  }
}

/** Removes a media file and its row. */
function discardMedia(projectId: string, mediaId: string) {
  const row = getMedia(projectId, mediaId);
  const file = row ? resolveMediaPath(row) : null;
  if (file) fs.rmSync(file, { force: true });
  db.delete(schema.media).where(eq(schema.media.id, mediaId)).run();
}

const stoppedClip = (code: string) => new Error(`Stopped: the clip of ${code} was cancelled.`);

function entryOf(projectId: string, code: string) {
  const e = current(projectId).data.shots.find((x) => x.code === code);
  if (!e) throw new Error(`Shot ${code} has no still to animate.`);
  return e;
}

function stillFile(projectId: string, mediaId: string) {
  const row = getMedia(projectId, mediaId);
  const file = row ? resolveMediaPath(row) : null;
  if (!row || !file) throw new Error("The still of this shot is missing. Upload its final again in Visual assets.");
  return { row, file };
}

/**
 * R4, R5: the depth mask of a shot's still. ComfyUI makes the depth map (white = near); ffmpeg turns it into a PNG
 * whose alpha is the nearness, so the near layer can be masked in the browser and in the render alike.
 */
export async function makeDepth(projectId: string, code: string, signal?: AbortSignal) {
  inputs(projectId);
  requireDraft(projectId);
  requireNoAiJob();
  const e = entryOf(projectId, code);
  const { row, file } = stillFile(projectId, e.stillId);
  // a name of its own, so two depth jobs never read each other's still in ComfyUI's input folder (review F92)
  const depth = await makeDepthImage({ data: fs.readFileSync(file), mime: row.mime, name: `studio-depth-${nanoid(10)}${path.extname(file)}` }, signal);
  const tmp = path.join(os.tmpdir(), `studio-depth-${nanoid(8)}.png`);
  const out = path.join(mediaFolder(projectId), `${nanoid(12)}.png`);
  try {
    fs.writeFileSync(tmp, depth.data);
    // white, with alpha from the depth: far (dark) is clear, near (bright) is solid, softly in between
    await ffmpeg(["-i", tmp, "-vf", "format=rgba,geq=r=255:g=255:b=255:a='clip((r(X,Y)-96)*1.6,0,255)'", "-frames:v", "1", out]);
  } catch (err) {
    fs.rmSync(out, { force: true });
    throw err;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  const depthId = storeExisting({ projectId, role: "depth", ref: code, source: "ai", ext: ".png", model: depth.model }, out, "image/png", "image");
  console.log("[animate] depth project=%s shot=%s", projectId, code);
  // the still may have changed while ComfyUI worked: only link a map made from the entry's current still
  linkOrDiscard(projectId, depthId, () => updateEntries(projectId, { [code]: (x) => (x.stillId === e.stillId ? { ...x, depthId, depthFor: e.stillId } : x) }));
}

/** Serves only the given files, on the loopback, under a random path, for the length of one render. */
async function serveFiles(files: Record<string, { file: string; mime: string }>) {
  const token = randomBytes(16).toString("hex");
  const byName = new Map(Object.entries(files));
  const server = http.createServer((req, res) => {
    try {
      const url = (req.url ?? "").split("?")[0];
      const f = url.startsWith(`/${token}/`) ? byName.get(url.slice(token.length + 2)) : undefined;
      if (!f) { res.writeHead(404).end(); return; }
      // Chrome fetches CSS mask images in CORS mode (review F88); the random path keeps the files private
      res.writeHead(200, { "Content-Type": f.mime, "Content-Length": fs.statSync(f.file).size, "Access-Control-Allow-Origin": "*" });
      fs.createReadStream(f.file).on("error", () => res.destroy()).pipe(res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: (name: string) => `http://127.0.0.1:${port}/${token}/${name}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/**
 * R7: renders the shot's move as a 1920x1080 ProRes 422 HQ clip lasting its fitted length plus the handle, and links it.
 * A depth move without a depth map gets one first. A failure keeps the earlier clip.
 */
export async function renderMove(projectId: string, code: string, signal?: AbortSignal) {
  const { shots, fitted } = inputs(projectId);
  requireDraft(projectId);
  let e = entryOf(projectId, code);
  if (e.preset === "none") throw new Error(`Shot ${code} has no move: pick one first.`);
  if (isAiMotion(e.preset)) throw new Error(`Shot ${code} uses AI motion: click Generate motion instead.`);
  const media = mediaOf([...shots.flatMap((s) => [s.finalId, s.renderId])]);
  let state = entryStates(current(projectId).data, shots, media, fitted)[code];
  if (state.stillChanged) throw new Error(`The visual of ${code} changed: click Rebuild from assets first.`);
  if (needsDepth(e.preset) && !state.hasDepth) {
    await makeDepth(projectId, code, signal);
    e = entryOf(projectId, code);
    state = entryStates(current(projectId).data, shots, media, fitted)[code];
  }
  if (!readyToRender(e, state)) throw new Error(`Shot ${code} cannot be rendered yet: its depth map is missing.`);
  if (signal?.aborted) throw stoppedClip(code);

  const still = stillFile(projectId, e.stillId);
  const mask = needsDepth(e.preset) && e.depthId ? stillFile(projectId, e.depthId) : undefined;
  const files = await serveFiles({
    [`still${path.extname(still.file)}`]: { file: still.file, mime: still.row.mime },
    ...(mask ? { "mask.png": { file: mask.file, mime: "image/png" } } : {}),
  });
  const durationSec = state.frames / FPS;
  const props = {
    durationSec, slotFrames: state.slotFrames, src: files.url(`still${path.extname(still.file)}`), ...(mask ? { maskSrc: files.url("mask.png") } : {}),
    preset: e.preset, intensity: e.intensity, focus: e.focus,
  };
  const out = path.join(mediaFolder(projectId), `${nanoid(12)}.mov`);
  const started = Date.now();
  const { makeCancelSignal } = await import("@remotion/renderer");
  const { cancelSignal, cancel } = makeCancelSignal();
  // listening from the start: a Stop during the bundle, the Chrome copy or selectComposition is not lost (review F87)
  const onAbort = () => cancel();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const { ensureBrowser, selectComposition, renderMedia } = await import("@remotion/renderer");
    const browserExecutable = await chromeExecutable(ensureBrowser);
    const url = await serveUrl();
    const composition = await selectComposition({ serveUrl: url, id: "move", inputProps: props, browserExecutable });
    if (composition.durationInFrames !== state.frames) throw new Error("the move did not take the shot's length");
    if (signal?.aborted) throw stoppedClip(code);
    await renderMedia({
      composition, serveUrl: url, inputProps: props, outputLocation: out, browserExecutable, cancelSignal,
      codec: "prores", proResProfile: "hq", pixelFormat: "yuv422p10le", imageFormat: "jpeg", jpegQuality: 95, logLevel: "error",
    });
    if (signal?.aborted) throw stoppedClip(code);
    const probe = await probeClip(out);
    if (probe.codec !== "prores" || !/hq/i.test(probe.profile)) throw new Error(`the clip is ${probe.codec} ${probe.profile}, not ProRes 422 HQ`);
  } catch (err) {
    fs.rmSync(out, { force: true });
    if (signal?.aborted) throw stoppedClip(code);
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Remotion render failed: ${/^step /.test(msg) ? msg : `step render: ${msg}`}`);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await files.close();
  }
  const clipId = storeExisting(
    { projectId, role: "motion", ref: code, source: "render", ext: ".mov", model: `remotion:move:${e.preset}`, prompt: JSON.stringify({ intensity: e.intensity, focus: e.focus }) },
    out, "video/quicktime", "video",
  );
  console.log("[animate] render project=%s shot=%s preset=%s frames=%d ms=%d", projectId, code, e.preset, state.frames, Date.now() - started);
  const rendered = e;
  linkOrDiscard(projectId, clipId, () => updateEntries(projectId, { [code]: (x) => ({ ...x, clipId, clipKey: clipKeyOf(rendered, state.frames) }) }));
}

/** 007 R2, R3: drafts the shot's motion prompt with the "Shot brief" model. Joel's own prompt is only replaced when confirmed. */
export async function draftMotionPrompt(projectId: string, code: string, replace: boolean) {
  inputs(projectId);
  requireDraft(projectId);
  const e = entryOf(projectId, code);
  if (e.promptEdited && e.motionPrompt.trim() && !replace) throw new Error(CONFIRM_REPLACE);
  const shot = getAssetsStep(projectId)!.data.shots.find((s) => s.code === code)!;
  const steps = getSteps(projectId);
  const script = steps.script?.data as Script | undefined;
  const title = (steps.article?.data as Article | undefined)?.title ?? getProject(projectId)!.title;
  const { data, model } = await generateMotionPrompt(getSettings().models.brief, title, {
    code, sectionTitle: shot.sectionTitle, narration: script?.sections[shot.sectionIndex]?.narration ?? "", visual: shot.visual,
    onScreenText: shot.onScreenText, durationSec: shot.durationSec, assetTypeLabel: "", brief: shot.brief,
  });
  console.log("[animate] motion prompt project=%s shot=%s model=%s", projectId, code, model);
  updateEntries(projectId, { [code]: (x) => ({ ...x, motionPrompt: data.motionPrompt, promptEdited: false }) });
}

/** 007 R13: a new random seed, so the next Generate motion gives another take. */
export function newSeed(projectId: string, code: string) {
  updateEntries(projectId, { [code]: (x) => ({ ...x, seed: randomInt(0, 2 ** 31 - 1) }) });
}

export { CONFIRM_REPLACE, VOICE_BUSY };

/** ComfyUI and the memory are taken while AI motion runs: depth maps wait instead of timing out in ComfyUI's queue (review F101). */
function requireNoAiJob() {
  if (aiJobs.current) throw new Error(`AI motion is running for ${aiJobs.current.code}: wait for it or stop it first.`);
}

/** 007 R9: the AI motion job in progress (one at a time on this Mac: ComfyUI and the memory allow no more). */
type AiJob = { projectId: string; code: string; startedAt: number; step: number; total: number; phase: "generating" | "building" };
const aiJobs = ((globalThis as Record<string, unknown>).__aiMotionJob ??= { current: null }) as { current: AiJob | null };
export const aiJobOf = (projectId: string) => (aiJobs.current?.projectId === projectId ? { ...aiJobs.current } : null);

/** 007 R7: what AI motion still needs in ComfyUI (empty when ready); a ComfyUI that does not answer is named too. */
export async function aiMotionStatus() {
  try {
    return { missing: await wanMissing() };
  } catch (e) {
    return { missing: [e instanceof Error ? e.message : String(e)] };
  }
}

/**
 * 007 R4-R6, R8-R10: generates the shot's AI motion with Wan 2.2 in ComfyUI from its approved still, motion prompt and seed,
 * then stores a ProRes 422 HQ clip (fitted length plus handle) and an H.264 preview. Stop or a failure keeps the earlier clip.
 */
export async function generateMotion(projectId: string, code: string, signal?: AbortSignal) {
  const { shots, fitted } = inputs(projectId);
  requireDraft(projectId);
  let e = entryOf(projectId, code);
  if (!isAiMotion(e.preset)) throw new Error(`Shot ${code} does not use AI motion: pick AI motion as its move first.`);
  const media = mediaOf([...shots.flatMap((s) => [s.finalId, s.renderId])]);
  const state = entryStates(current(projectId).data, shots, media, fitted)[code];
  if (state.stillChanged) throw new Error(`The visual of ${code} changed: click Rebuild from assets first.`);
  if (!readyToGenerate(e, state)) throw new Error(`Shot ${code} has no motion prompt: write one or click Draft motion prompt.`);
  if (aiJobs.current) throw new Error(`AI motion is already running for ${aiJobs.current.code}: wait for it or stop it.`);
  // claimed before any await, so two requests can never both start a job (review F101)
  const job: AiJob = { projectId, code, startedAt: Date.now(), step: 0, total: 0, phase: "generating" };
  aiJobs.current = job;
  let clip = "";
  let preview = "";
  let dir: string | null = null;
  let model = "";
  try {
    const voice = await voiceEngineStatus().catch(() => null);
    if (voice?.running) throw new Error(VOICE_BUSY);
    if (e.seed === undefined) {
      updateEntries(projectId, { [code]: (x) => ({ ...x, seed: x.seed ?? randomInt(0, 2 ** 31 - 1) }) });
      e = entryOf(projectId, code);
    }
    const still = stillFile(projectId, e.stillId);
    clip = path.join(mediaFolder(projectId), `${nanoid(12)}.mov`);
    preview = path.join(mediaFolder(projectId), `${nanoid(12)}.mp4`);
    let frames: Buffer[];
    let fps: number;
    if (imageIsMocked()) {
      // stand-in frames, with a few progress steps so the board's progress and Stop can be tried
      for (let i = 1; i <= 4; i++) {
        if (signal?.aborted) throw new Error("stopped");
        Object.assign(job, { step: i, total: 4 });
        await new Promise((r) => setTimeout(r, 150));
      }
      frames = await mockFrames(still.file);
      fps = 24;
      model = "mock";
    } else {
      const out = await makeWanFrames(
        { data: fs.readFileSync(still.file), mime: still.row.mime, name: `studio-motion-${nanoid(10)}${path.extname(still.file)}` },
        e.motionPrompt.trim(), e.seed!, { signal, onProgress: (step, total) => Object.assign(job, { step, total }) },
      );
      ({ frames, fps, model } = out);
    }
    if (signal?.aborted) throw new Error("stopped");
    job.phase = "building";
    dir = writeFrames(frames);
    // Stop while the clip is built kills ffmpeg and keeps the earlier clip (review F99)
    await framesToClip(dir, frames.length, fps, state.frames, clip, signal);
    if (signal?.aborted) throw new Error("stopped");
    const probe = await probeClip(clip);
    if (probe.codec !== "prores" || !/hq/i.test(probe.profile) || probe.width !== 1920 || probe.height !== 1080) {
      throw new Error(`the clip is ${probe.codec} ${probe.profile} ${probe.width}x${probe.height}, not 1920x1080 ProRes 422 HQ`);
    }
    await makePreview(clip, preview, signal);
    if (signal?.aborted) throw new Error("stopped");
  } catch (err) {
    if (clip) fs.rmSync(clip, { force: true });
    if (preview) fs.rmSync(preview, { force: true });
    if (signal?.aborted) throw new Error(`Stopped: the AI motion of ${code} was cancelled.`);
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(/^(ComfyUI|AI motion|Stopped|The voice engine|The still)/.test(msg) ? msg : `AI motion failed: ${msg}`);
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    if (aiJobs.current === job) aiJobs.current = null;
  }
  const generated = e;
  const info = { projectId, ref: code, source: "ai" as const, model, prompt: JSON.stringify({ prompt: generated.motionPrompt.trim(), seed: generated.seed }) };
  const clipId = storeExisting({ ...info, role: "motion", ext: ".mov" }, clip, "video/quicktime", "video");
  let previewId = "";
  try {
    previewId = storeExisting({ ...info, role: "motion-preview", ext: ".mp4" }, preview, "video/mp4", "video");
  } catch (err) {
    discardMedia(projectId, clipId);
    fs.rmSync(preview, { force: true });
    throw err;
  }
  console.log("[animate] ai motion project=%s shot=%s seed=%d frames=%d ms=%d", projectId, code, generated.seed, state.frames, Date.now() - job.startedAt);
  try {
    // only onto the same shot still on AI motion from the same still; otherwise the earlier clip stays (review F103)
    linkOrDiscard(projectId, clipId, () => {
      const now = entryOf(projectId, code);
      if (!isAiMotion(now.preset) || now.stillId !== generated.stillId) {
        throw new Error(`The move or the still of ${code} changed while the AI motion was generated: the new clip was not kept.`);
      }
      updateEntries(projectId, { [code]: (x) => ({ ...x, clipId, previewId, clipKey: clipKeyOf(generated, state.frames) }) });
    });
  } catch (err) {
    discardMedia(projectId, previewId);
    throw err;
  }
}

/** What the board needs after any action. */
export function animateView(projectId: string) {
  const { shots, fitted } = inputs(projectId);
  const cur = getStep(projectId, "animate");
  const data: Animate = cur?.data ?? AnimateSchema.parse({ shots: [] });
  const media = mediaOf([...shots.flatMap((s) => [s.finalId, s.renderId])]);
  const states = entryStates(data, shots, media, fitted);
  const extra = mediaOf(data.shots.flatMap((e) => [e.clipId, e.depthId, e.previewId]));
  return {
    steps: getSteps(projectId),
    approved: cur?.status === "approved",
    states,
    blockers: cur ? animateBlockers(data, shots, media, fitted) : [],
    media: Object.fromEntries(Object.entries({ ...media, ...extra }).map(([id, m]) => [id, { kind: m.kind }])),
    aiJob: aiJobOf(projectId),
  };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 006 Animate R1-R7: gates, entries per still shot, moves, depth masks (ComfyUI + ffmpeg) and ProRes 422 HQ renders
//              with Remotion (files served to its Chrome on the loopback under a random path, for one render only).
// Impact     : New module; writes only the "animate" step and media rows with roles "depth" and "motion".
//              Review F87-F94: Stop is heard from the start of a render; the mask is served with CORS; ComfyUI uploads get a
//              name of their own; depth and render refuse an approved Animate up front and remove unlinked files; the file
//              server only knows its own names and survives a vanished file.
//              007 (2026-12-24): AI motion: draftMotionPrompt (asks before replacing Joel's prompt), newSeed, generateMotion
//              (Wan 2.2 in ComfyUI or mock frames, then ProRes clip + H.264 preview; refused while the voice engine runs;
//              one job at a time with its progress in aiJob), aiMotionStatus. renderMove refuses AI motion shots.
//              Review F99-F106: the lock is claimed before any await and always released; Stop while building kills ffmpeg;
//              a clip is only linked to the same still on AI motion; depth maps wait while AI motion runs; no orphan rows.
