import { buildAssets, type AssetShot, type Assets } from "../pipeline";
import { getApprovedStoryboard, getAssetsStep, saveStep } from "../projects";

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
