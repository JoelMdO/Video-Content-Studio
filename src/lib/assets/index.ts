import { ASSET_TYPE_LABELS, buildAssets, type AssetShot, type Assets, type Article, type Script } from "../pipeline";
import { getApprovedStoryboard, getAssetsStep, getProject, getSteps, saveStep } from "../projects";
import { getSettings } from "../settings";
import { generateBrief } from "../ai/generate";
import { makeSketchImage } from "./comfy";
import { storeBuffer } from "./media";

/** The assets of a project. Refuses (like every asset action) while the storyboard is not approved. */
export function requireAssets(projectId: string): { status: "draft" | "approved"; data: Assets } {
  getApprovedStoryboard(projectId);
  const cur = getAssetsStep(projectId);
  if (!cur) throw new Error("Start the visual assets first.");
  return cur;
}

/** Builds one slot per shot of the approved storyboard (keeps the work done on unchanged shots). */
export function startAssets(projectId: string) {
  const board = getApprovedStoryboard(projectId);
  const prev = getAssetsStep(projectId);
  saveStep(projectId, "assets", buildAssets(board, prev?.data), "edit");
}

/**
 * Changes shots of the latest version and saves a new version. Reads the latest data right before
 * writing (no await in between), so a slow model call never overwrites a link made meanwhile.
 */
export function updateShots(projectId: string, patches: Record<string, (s: AssetShot) => AssetShot>, source: "ai" | "edit" = "edit", meta?: { model?: string }) {
  const { data } = requireAssets(projectId);
  const unknown = Object.keys(patches).filter((c) => !data.shots.some((s) => s.code === c));
  if (unknown.length) throw new Error(`Unknown shot ${unknown.join(", ")}.`);
  saveStep(projectId, "assets", { shots: data.shots.map((s) => (patches[s.code] ? patches[s.code](s) : s)) }, source, meta);
}

export function findShot(projectId: string, code: string) {
  const shot = requireAssets(projectId).data.shots.find((s) => s.code === code);
  if (!shot) throw new Error(`Unknown shot ${code}.`);
  return shot;
}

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
