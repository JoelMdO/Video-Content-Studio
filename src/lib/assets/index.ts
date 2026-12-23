import { ASSET_TYPE_LABELS, TemplateSchema, missingCodes, type AssetShot, type Article, type Script } from "../pipeline";
import { inArray } from "drizzle-orm";
import { db, schema } from "../db";
import { getProject, getSteps } from "../projects";
import { findShot, requireAssets, updateShots } from "./store";
import { dropFolder } from "./media";
import { listDrop } from "./drop";
import { getSettings } from "../settings";
import { generateBrief } from "../ai/generate";
import { makeSketchImage } from "./comfy";
import { storeBuffer } from "./media";
import { z } from "zod";
import { parseFields } from "../../remotion/templates";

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
  updateShots(projectId, { [code]: (s) => ({ ...s, brief: result.data }) }, "ai", { model: result.model });
}

/** Draws a rough sketch of one shot (not for animated templates). A failure keeps the earlier sketch. */
export async function makeSketch(projectId: string, code: string, signal?: AbortSignal) {
  const shot = findShot(projectId, code);
  if (shot.assetType === "animated-template") throw new Error(`Shot ${code} is an animated template: it has no sketch, render it instead.`);
  const mediaId = await drawSketch(projectId, code, shot.brief || shot.visual, signal);
  updateShots(projectId, { [code]: (s) => ({ ...s, sketchId: mediaId }) });
}

/**
 * Brief, then sketch (brief only for animated templates). All or nothing: the new brief is saved
 * together with its sketch, so a failure at either step keeps the earlier brief and sketch.
 */
export async function generateSlot(projectId: string, code: string, signal?: AbortSignal) {
  const shot = findShot(projectId, code);
  const result = await draftBrief(projectId, code);
  if (shot.assetType === "animated-template") {
    updateShots(projectId, { [code]: (s) => ({ ...s, brief: result.data }) }, "ai", { model: result.model });
    return;
  }
  const mediaId = await drawSketch(projectId, code, result.data, signal);
  updateShots(projectId, { [code]: (s) => ({ ...s, brief: result.data, sketchId: mediaId }) }, "ai", { model: result.model });
}

export const EditsSchema = z.array(z.object({ code: z.string(), brief: z.string().max(4000).optional(), template: TemplateSchema.nullable().optional() })).max(1200);

/** Joel's edits of briefs and template fields. Nothing else of a shot can be set from outside. */
export function editShots(projectId: string, edits: z.infer<typeof EditsSchema>) {
  const patches: Record<string, (s: AssetShot) => AssetShot> = {};
  for (const e of edits) {
    if (e.template) parseFields(e.template.name, e.template.fields); // refuse fields the template cannot render
    patches[e.code] = (s) => ({
      ...s,
      ...(e.brief !== undefined ? { brief: e.brief } : {}),
      ...(e.template === null ? { template: undefined } : e.template ? { template: e.template } : {}),
    });
  }
  updateShots(projectId, patches);
}

/** Links an uploaded file to a shot as its final file (it replaces the sketch on the board). */
export function linkFinal(projectId: string, code: string, mediaId: string) {
  updateShots(projectId, { [code]: (s) => ({ ...s, finalId: mediaId, finalLinkedAt: Date.now() }) });
}

export { requireAssets, startAssets, findShot } from "./store";
export { scanDrop } from "./drop";
export { renderTemplate } from "./render";

/**
 * The visual that counts for a shot: whichever of its final file and rendered clip was made last.
 * Later phases read the shot's visual through this, not through finalId or renderId directly.
 */
export function currentVisual(shot: Pick<AssetShot, "finalId" | "renderId">, created: Record<string, number>) {
  const f = shot.finalId ? { source: "final" as const, mediaId: shot.finalId, at: created[shot.finalId] ?? 0 } : undefined;
  const r = shot.renderId ? { source: "render" as const, mediaId: shot.renderId, at: created[shot.renderId] ?? 0 } : undefined;
  const pick = f && r ? (r.at > f.at ? r : f) : f ?? r;
  return pick ? { source: pick.source, mediaId: pick.mediaId } : null;
}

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
    media: Object.fromEntries(rows.filter((r) => r.projectId === projectId).map((r) => [r.id, { kind: r.kind }])),
  };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Stop in "Generate all" and dropped requests must cancel the shot's ComfyUI job.
// Impact     : makeSketch, generateSlot and drawSketch take an optional AbortSignal passed to makeSketchImage. Existing callers unchanged.
