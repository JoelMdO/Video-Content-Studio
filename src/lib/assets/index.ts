import { ASSET_TYPE_LABELS, TemplateSchema, missingCodes, type AssetShot, type Article, type Script } from "../pipeline";
import { inArray } from "drizzle-orm";
import { db, schema } from "../db";
import { getProject, getSteps } from "../projects";
import { findShot, requireAssets, updateShots } from "./store";
import { dropFolder } from "./media";
import { listUnmatched } from "./drop";
import { getSettings } from "../settings";
import { generateBrief } from "../ai/generate";
import { makeSketchImage } from "./comfy";
import { storeBuffer } from "./media";
import { z } from "zod";

/** Writes the brief of one shot with the model chosen for the "brief" step. A failure keeps the earlier brief. */
export async function writeBrief(projectId: string, code: string) {
  const shot = findShot(projectId, code);
  const project = getProject(projectId)!;
  const steps = getSteps(projectId);
  const settings = getSettings();
  const script = steps.script?.data as Script | undefined;
  const result = await generateBrief(
    settings.models.brief,
    { language: project.language, instructions: settings.prompts.brief, title: (steps.article?.data as Article | undefined)?.title ?? project.title },
    {
      code, sectionTitle: shot.sectionTitle, narration: script?.sections[shot.sectionIndex]?.narration ?? "", visual: shot.visual,
      onScreenText: shot.onScreenText, durationSec: shot.durationSec, assetTypeLabel: ASSET_TYPE_LABELS[shot.assetType],
    },
  );
  updateShots(projectId, { [code]: (s) => ({ ...s, brief: result.data }) }, "ai", { model: result.model });
}

/** Draws a rough sketch of one shot (not for animated templates). A failure keeps the earlier sketch. */
export async function makeSketch(projectId: string, code: string) {
  const shot = findShot(projectId, code);
  if (shot.assetType === "animated-template") throw new Error(`Shot ${code} is an animated template: it has no sketch, render it instead.`);
  const prompt = (shot.brief || shot.visual).slice(0, 1500);
  const image = await makeSketchImage(prompt);
  const mediaId = storeBuffer(
    { projectId, role: "sketch", ref: code, source: "ai", ext: image.mime === "image/jpeg" ? ".jpg" : ".png", model: image.model, prompt },
    image.data, image.mime, "image",
  );
  updateShots(projectId, { [code]: (s) => ({ ...s, sketchId: mediaId }) });
}

/** Brief, then sketch (no sketch for animated templates). If the sketch fails the new brief is kept. */
export async function generateSlot(projectId: string, code: string) {
  await writeBrief(projectId, code);
  if (findShot(projectId, code).assetType !== "animated-template") await makeSketch(projectId, code);
}

export const EditsSchema = z.array(z.object({ code: z.string(), brief: z.string().max(4000).optional(), template: TemplateSchema.nullable().optional() })).max(1200);

/** Joel's edits of briefs and template fields. Nothing else of a shot can be set from outside. */
export function editShots(projectId: string, edits: z.infer<typeof EditsSchema>) {
  const patches: Record<string, (s: AssetShot) => AssetShot> = {};
  for (const e of edits) {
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
  updateShots(projectId, { [code]: (s) => ({ ...s, finalId: mediaId }) });
}

export { requireAssets, startAssets, findShot } from "./store";
export { scanDrop } from "./drop";
export { renderTemplate } from "./render";

/** What the board needs after any action: all steps, the checklist, and the drop folder with its unmatched files. */
export function assetsView(projectId: string) {
  const { data } = requireAssets(projectId);
  const ids = data.shots.flatMap((s) => [s.sketchId, s.finalId, s.renderId]).filter((x): x is string => !!x);
  const rows = ids.length ? db.select().from(schema.media).where(inArray(schema.media.id, ids)).all() : [];
  return {
    steps: getSteps(projectId),
    checklist: missingCodes(data),
    dropPath: dropFolder(projectId),
    unmatched: listUnmatched(projectId),
    media: Object.fromEntries(rows.filter((r) => r.projectId === projectId).map((r) => [r.id, { kind: r.kind }])),
  };
}
