import { ASSET_TYPE_LABELS, TemplateSchema, missingCodes, type AssetShot, type Article, type Script } from "../pipeline";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import { getProject, getSteps } from "../projects";
import { findShot, requireAssets, updateShots } from "./store";
import { dropFolder, getMedia, mediaFolder, resolveMediaPath, storeBuffer, storeExisting } from "./media";
import { listDrop } from "./drop";
import { getSettings } from "../settings";
import { generateBrief } from "../ai/generate";
import { makeSketchImage } from "./comfy";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import { ffmpeg } from "../voice/audio";
import { CONFIRM_SKETCH_FINAL } from "./messages";
import { z } from "zod";
import { parseFields } from "../../remotion/templates";
import { currentVisual } from "./visual";

/** Asks the model for the brief of one shot (nothing is saved here). */
async function draftBrief(projectId: string, code: string) {
  const shot = findShot(projectId, code);
  const project = getProject(projectId)!;
  const steps = getSteps(projectId);
  const settings = getSettings();
  const script = steps.script?.data as Script | undefined;
  return generateBrief(
    settings.models.brief,
    { language: project.language, instructions: settings.prompts.brief, title: (steps.article?.data as Article | undefined)?.title ?? project.title },
    {
      code, sectionTitle: shot.sectionTitle, narration: script?.sections[shot.sectionIndex]?.narration ?? "", visual: shot.visual,
      onScreenText: shot.onScreenText, durationSec: shot.durationSec, assetTypeLabel: ASSET_TYPE_LABELS[shot.assetType],
    },
  );
}

/** Draws a sketch and records it; returns the media id (not yet linked to the shot). */
async function drawSketch(projectId: string, code: string, text: string, signal?: AbortSignal) {
  const prompt = text.slice(0, 1500);
  const image = await makeSketchImage(prompt, signal);
  return storeBuffer(
    { projectId, role: "sketch", ref: code, source: "ai", ext: image.mime === "image/jpeg" ? ".jpg" : ".png", model: image.model, prompt },
    image.data, image.mime, "image",
  );
}

/** Writes the brief of one shot with the model chosen for the "brief" step. A failure keeps the earlier brief. */
export async function writeBrief(projectId: string, code: string) {
  const result = await draftBrief(projectId, code);
  updateShots(projectId, { [code]: (s) => ({ ...s, brief: result.data.brief }) }, "ai", { model: result.model });
}

/** Draws a rough sketch of one shot from its sketch prompt (not for animated templates). A failure keeps the earlier sketch. */
export async function makeSketch(projectId: string, code: string, signal?: AbortSignal) {
  const shot = findShot(projectId, code);
  if (shot.assetType === "animated-template") throw new Error(`Shot ${code} is an animated template: it has no sketch, render it instead.`);
  const mediaId = await drawSketch(projectId, code, shot.sketchPrompt.trim() || shot.visual, signal);
  updateShots(projectId, { [code]: (s) => ({ ...s, sketchId: mediaId }) });
}

/** Drafts only the sketch prompt of a shot that already has a brief (Generate all on older shots): the brief is kept. */
export async function writeSketchPrompt(projectId: string, code: string) {
  const shot = findShot(projectId, code);
  if (shot.assetType === "animated-template") throw new Error(`Shot ${code} is an animated template: it has no sketch prompt.`);
  const { data, model } = await draftBrief(projectId, code);
  updateShots(projectId, { [code]: (s) => ({ ...s, sketchPrompt: data.sketchPrompt, sketchPromptEdited: false }) }, "ai", { model });
}

/**
 * Drafts the brief and the sketch prompt of one shot (brief only for animated templates). No image is drawn:
 * Joel reviews the prompt, then draws the sketch with makeSketch. A model failure keeps the earlier brief and prompt.
 */
export async function generateSlot(projectId: string, code: string) {
  const shot = findShot(projectId, code);
  const { data, model } = await draftBrief(projectId, code);
  const isTemplate = shot.assetType === "animated-template";
  updateShots(projectId, { [code]: (s) => ({ ...s, brief: data.brief, ...(isTemplate ? {} : { sketchPrompt: data.sketchPrompt, sketchPromptEdited: false }) }) }, "ai", { model });
}

export const EditsSchema = z.array(z.object({
  code: z.string(), brief: z.string().max(4000).optional(), sketchPrompt: z.string().max(1000).optional(), template: TemplateSchema.nullable().optional(),
})).max(1200);

/** Joel's edits of briefs, sketch prompts and template fields. Nothing else of a shot can be set from outside. */
export function editShots(projectId: string, edits: z.infer<typeof EditsSchema>) {
  const patches: Record<string, (s: AssetShot) => AssetShot> = {};
  for (const e of edits) {
    if (e.template) parseFields(e.template.name, e.template.fields); // refuse fields the template cannot render
    patches[e.code] = (s) => ({
      ...s,
      ...(e.brief !== undefined ? { brief: e.brief } : {}),
      ...(e.sketchPrompt !== undefined && e.sketchPrompt !== s.sketchPrompt ? { sketchPrompt: e.sketchPrompt, sketchPromptEdited: true } : {}),
      ...(e.template === null ? { template: undefined } : e.template ? { template: e.template } : {}),
    });
  }
  updateShots(projectId, patches);
}

/** Links an uploaded file to a shot as its final file (it replaces the sketch on the board). */
export function linkFinal(projectId: string, code: string, mediaId: string) {
  updateShots(projectId, { [code]: (s) => ({ ...s, finalId: mediaId, finalLinkedAt: Date.now() }) });
}

export { CONFIRM_SKETCH_FINAL };

/** 008 R9: finals change only while the visual assets are a draft. */
function requireDraftAssets(projectId: string) {
  if (requireAssets(projectId).status === "approved") throw new Error("The visual assets are approved: reopen them to change a final.");
}

/**
 * 008 R5: the shot's sketch as a new 1920x1080 PNG of its own (lanczos upscale, cropped to fill), recorded as a final made
 * from the sketch. Returns the media id (not yet linked).
 */
async function sketchToFinalFile(projectId: string, shot: AssetShot) {
  const row = shot.sketchId ? getMedia(projectId, shot.sketchId) : undefined;
  const file = row ? resolveMediaPath(row) : null;
  if (!row || !file) throw new Error(`The sketch of ${shot.code} is missing: draw it again.`);
  const out = path.join(mediaFolder(projectId), `${nanoid(12)}.png`);
  try {
    await ffmpeg(["-i", file, "-vf", "scale=1920:1080:force_original_aspect_ratio=increase:flags=lanczos,crop=1920:1080,setsar=1", "-frames:v", "1", out]);
  } catch (err) {
    fs.rmSync(out, { force: true });
    throw err;
  }
  return storeExisting({ projectId, role: "final", ref: shot.code, source: "sketch", ext: ".png", ...(row.model ? { model: row.model } : {}) }, out, "image/png", "image");
}

/** Removes a media file and its row (a sketch final that was not linked). */
function discardMedia(projectId: string, mediaId: string) {
  const row = getMedia(projectId, mediaId);
  const file = row ? resolveMediaPath(row) : null;
  if (file) fs.rmSync(file, { force: true });
  db.delete(schema.media).where(eq(schema.media.id, mediaId)).run();
}

/** 008 R1, R2, R8, R9: the shot's sketch becomes its final; a final or rendered clip it has is only replaced when confirmed. */
export async function sketchAsFinal(projectId: string, code: string, replace: boolean) {
  requireDraftAssets(projectId);
  const shot = findShot(projectId, code);
  if (shot.assetType === "animated-template") throw new Error(`Shot ${code} is an animated template: render it instead.`);
  if (!shot.sketchId) throw new Error(`Shot ${code} has no sketch yet: draw it first.`);
  if ((shot.finalId || shot.renderId) && !replace) throw new Error(CONFIRM_SKETCH_FINAL);
  const mediaId = await sketchToFinalFile(projectId, shot);
  // checked again with no await before the write: an approval, upload or drop during ffmpeg wins (review F108)
  try {
    requireDraftAssets(projectId);
    const now = findShot(projectId, code);
    if (now.finalId !== shot.finalId || now.renderId !== shot.renderId) throw new Error(`The final of ${code} changed meanwhile (upload or drop folder): it was kept.`);
    // finalLinkedAt is kept, so a real final dropped later still wins
    updateShots(projectId, { [code]: (s) => ({ ...s, finalId: mediaId }) });
  } catch (err) {
    discardMedia(projectId, mediaId);
    throw err;
  }
  console.log("[assets] sketch as final project=%s shot=%s", projectId, code);
}

/**
 * 008 R3, R4: every shot with a sketch and no final or rendered clip gets its sketch as final, linked in one version.
 * Shots without a sketch are named (skipped); a shot whose sketch could not be used is named with why (failed).
 */
export async function sketchesAsFinals(projectId: string) {
  requireDraftAssets(projectId);
  const todo = requireAssets(projectId).data.shots.filter((s) => s.assetType !== "animated-template" && !s.finalId && !s.renderId);
  const made: Record<string, string> = {};
  const skipped: string[] = [];
  const failed: { code: string; reason: string }[] = [];
  for (const shot of todo) {
    if (!shot.sketchId) { skipped.push(shot.code); continue; }
    try {
      made[shot.code] = await sketchToFinalFile(projectId, shot);
    } catch (err) {
      failed.push({ code: shot.code, reason: err instanceof Error ? err.message : String(err) }); // one bad sketch does not stop the rest (review F109)
    }
  }
  const done: string[] = [];
  try {
    requireDraftAssets(projectId);
    // one version for the whole run (review F111); only slots still empty are filled, so an upload or drop meanwhile is kept
    if (Object.keys(made).length) {
      updateShots(projectId, Object.fromEntries(Object.entries(made).map(([code, id]) => [code, (s: AssetShot) => (s.finalId || s.renderId ? s : { ...s, finalId: id })])));
    }
    const shots = requireAssets(projectId).data.shots;
    for (const [code, id] of Object.entries(made)) {
      if (shots.find((s) => s.code === code)?.finalId === id) done.push(code);
      else discardMedia(projectId, id);
    }
  } catch (err) {
    for (const id of Object.values(made)) discardMedia(projectId, id);
    throw err;
  }
  console.log("[assets] sketches as finals project=%s done=%d skipped=%d failed=%d", projectId, done.length, skipped.length, failed.length);
  return { done, skipped, failed };
}

/** 008 CA1: Back to sketch: the shot's sketch final is removed, so its sketch tools unlock (only a final made from the sketch). */
export function removeSketchFinal(projectId: string, code: string) {
  requireDraftAssets(projectId);
  const shot = findShot(projectId, code);
  const row = shot.finalId ? getMedia(projectId, shot.finalId) : undefined;
  if (!row || row.source !== "sketch") throw new Error(`The final of ${code} is not its sketch: nothing to undo.`);
  updateShots(projectId, { [code]: (s) => (s.finalId === shot.finalId ? { ...s, finalId: undefined } : s) });
  if (findShot(projectId, code).finalId === undefined) discardMedia(projectId, row.id);
  console.log("[assets] back to sketch project=%s shot=%s", projectId, code);
}

export { requireAssets, startAssets, findShot } from "./store";
export { scanDrop } from "./drop";
export { renderTemplate } from "./render";

export { currentVisual } from "./visual";

/** What the board needs after any action: all steps, the checklist, and the drop folder with its unmatched files. */
export function assetsView(projectId: string) {
  const { data, status } = requireAssets(projectId);
  const drop = listDrop(projectId);
  const ids = data.shots.flatMap((s) => [s.sketchId, s.finalId, s.renderId]).filter((x): x is string => !!x);
  const rows = ids.length ? db.select().from(schema.media).where(inArray(schema.media.id, ids)).all() : [];
  const created = Object.fromEntries(rows.map((r) => [r.id, r.createdAt]));
  return {
    steps: getSteps(projectId),
    visuals: Object.fromEntries(data.shots.map((s) => [s.code, currentVisual(s, created)])),
    checklist: missingCodes(data),
    dropPath: dropFolder(projectId),
    unmatched: drop.unmatched,
    waiting: drop.waiting,
    approved: status === "approved",
    media: Object.fromEntries(rows.filter((r) => r.projectId === projectId).map((r) => [r.id, { kind: r.kind, source: r.source }])),
  };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Stop in "Generate all" and dropped requests must cancel the shot's ComfyUI job.
//              Joel: generate drafts the brief and an editable sketch prompt only; "Draw sketch" (makeSketch) draws from that prompt.
// Impact     : makeSketch and drawSketch take an optional AbortSignal. generateSlot no longer draws (no ComfyUI needed) and saves
//              brief + sketchPrompt together. EditsSchema accepts sketchPrompt (max 1000).
//              Review F36: writeSketchPrompt drafts only the prompt, keeping an existing (maybe edited) brief.
//              008 (2026-12-25): sketchAsFinal and sketchesAsFinals save a shot's sketch as its final (1920x1080 PNG, source "sketch").
//              Review F108-F112: re-checked before linking; the bulk run links in one version and names failed shots.
//              CA1: removeSketchFinal (Back to sketch).
//              Joel: a saved prompt edit sets sketchPromptEdited; an AI draft clears it (the board confirms before replacing).
//              006: currentVisual moved to ./visual (pure, so the step rules in projects.ts can use it); re-exported here.
