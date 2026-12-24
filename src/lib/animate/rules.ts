import type { Animate, AnimateShot, AssetShot } from "../pipeline";
import { currentVisual } from "../assets/visual";
import { framesFor } from "../../remotion/templates";
import { HANDLE_SEC, isAiMotion, needsDepth } from "../../remotion/motion";
import { WAN_WORKFLOW } from "../assets/comfy";

/** Frames of a shot's slot on the timeline: its fitted length (from the approved voiceover). */
export function slotFrames(shot: Pick<AssetShot, "code" | "durationSec">, fitted: Record<string, number>) {
  return framesFor(fitted[shot.code] ?? shot.durationSec);
}

/** Frames of a shot's clip: its slot plus the handle (the move ends with the slot and holds during the handle). */
export function clipFrames(shot: Pick<AssetShot, "code" | "durationSec">, fitted: Record<string, number>) {
  return slotFrames(shot, fitted) + framesFor(HANDLE_SEC);
}

/** What a clip is made from: when any of it changes, the clip is stale (R8; 007 R11 for AI motion). */
export function clipKeyOf(e: Pick<AnimateShot, "stillId" | "preset" | "intensity" | "focus" | "motionPrompt" | "seed">, frames: number) {
  if (isAiMotion(e.preset)) {
    // the push in after the generated motion is centred and fixed, so intensity and focus do not change an AI clip
    return JSON.stringify({ still: e.stillId, frames, preset: e.preset, prompt: e.motionPrompt.trim(), seed: e.seed ?? null, wf: WAN_WORKFLOW });
  }
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return JSON.stringify({ still: e.stillId, frames, preset: e.preset, intensity: e.intensity, fx: r(e.focus.x), fy: r(e.focus.y) });
}

type Media = Record<string, { createdAt: number; kind: string }>;

/**
 * R2: one entry per shot whose visual is a still image; shots whose visual already moves are listed in `moving`.
 * Settings, depth maps and clips of an unchanged shot are kept (a clip made for another still or length shows as stale).
 */
export function buildAnimate(shots: AssetShot[], media: Media, previous?: Animate): Animate {
  const before = new Map((previous?.shots ?? []).map((e) => [e.code, e]));
  const created = Object.fromEntries(Object.entries(media).map(([id, m]) => [id, m.createdAt]));
  const out: Animate = { shots: [], moving: [] };
  for (const shot of shots) {
    const visual = currentVisual(shot, created);
    if (!visual) continue;
    if (media[visual.mediaId]?.kind !== "image") {
      out.moving.push(shot.code);
      continue;
    }
    const old = before.get(shot.code);
    const sameStill = old?.stillId === visual.mediaId;
    out.shots.push({
      code: shot.code,
      stillId: visual.mediaId,
      preset: old?.preset ?? "none",
      intensity: old?.intensity ?? "subtle",
      focus: old?.focus ?? { x: 0.5, y: 0.5 },
      motionPrompt: old?.motionPrompt ?? "",
      promptEdited: old?.promptEdited ?? false,
      ...(old?.seed !== undefined ? { seed: old.seed } : {}),
      ...(sameStill && old?.depthId ? { depthId: old.depthId, depthFor: old.depthFor } : {}),
      ...(old?.clipId ? { clipId: old.clipId, clipKey: old.clipKey, ...(old.previewId ? { previewId: old.previewId } : {}) } : {}),
    });
  }
  return out;
}

export type EntryState = { frames: number; slotFrames: number; clipFresh: boolean; hasDepth: boolean; stillChanged: boolean };

/** The state of each entry against the current assets and voiceover. */
export function entryStates(animate: Animate, shots: AssetShot[], media: Media, fitted: Record<string, number>) {
  const created = Object.fromEntries(Object.entries(media).map(([id, m]) => [id, m.createdAt]));
  const byCode = new Map(shots.map((s) => [s.code, s]));
  const out: Record<string, EntryState> = {};
  for (const e of animate.shots) {
    const shot = byCode.get(e.code);
    const visual = shot ? currentVisual(shot, created) : null;
    const frames = shot ? clipFrames(shot, fitted) : 0;
    out[e.code] = {
      frames,
      slotFrames: shot ? slotFrames(shot, fitted) : 0,
      clipFresh: !!e.clipId && e.clipKey === clipKeyOf(e, frames),
      hasDepth: !!e.depthId && e.depthFor === e.stillId,
      stillChanged: !shot || visual?.mediaId !== e.stillId,
    };
  }
  return out;
}

/** R9: why Animate cannot be approved yet, or an empty list. */
export function animateBlockers(animate: Animate, shots: AssetShot[], media: Media, fitted: Record<string, number>) {
  const states = entryStates(animate, shots, media, fitted);
  const moved = animate.shots.filter((e) => e.preset !== "none");
  const changed = moved.filter((e) => states[e.code].stillChanged).map((e) => e.code);
  const unrendered = moved.filter((e) => !states[e.code].stillChanged && !states[e.code].clipFresh).map((e) => e.code);
  const problems: string[] = [];
  if (changed.length) problems.push(`the visual of ${changed.join(", ")} changed: click Rebuild from assets`);
  if (unrendered.length) problems.push(`${unrendered.length} shot${unrendered.length === 1 ? " has" : "s have"} a move but no up-to-date clip: ${unrendered.join(", ")}`);
  return problems;
}

/** Whether a camera move can be rendered from what the entry has (depth moves need the still's depth map; AI motion is generated instead). */
export const readyToRender = (e: AnimateShot, s: EntryState) => e.preset !== "none" && !isAiMotion(e.preset) && !s.stillChanged && (!needsDepth(e.preset) || s.hasDepth);

/** 007: whether AI motion can be generated for the entry (a motion prompt and the entry's current still). */
export const readyToGenerate = (e: AnimateShot, s: EntryState) => isAiMotion(e.preset) && !s.stillChanged && e.motionPrompt.trim().length > 0;

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 006 Animate R2, R8, R9: entries per still shot, clip staleness and the approval check, as pure functions.
// Impact     : New module; used by the Animate service, the step approval (projects.ts) and the export.
//              Review F89: the clip is the slot plus the handle; slotFrames is where the move ends.
//              007 (2026-12-24): AI motion entries keep their prompt, seed and preview; their clip key covers still, prompt,
//              seed, length and the Wan workflow (R11); readyToGenerate; camera-move renders skip AI motion.
