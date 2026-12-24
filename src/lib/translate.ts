import fs from "node:fs";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db, schema } from "./db";
import { projectDir } from "./config";
import { getProject } from "./projects";
import { getSettings } from "./settings";
import { translateVideo } from "./ai/generate";
import { getMedia, newMediaName, mediaFolder, resolveMediaPath, storeExisting, type MediaKind, type MediaRole } from "./assets/media";
import { STEP_SCHEMAS, assetsMatchBoard, buildAssets, missingCodes, shotCode, type AssetShot, type Storyboard, type StepKey } from "./pipeline";

/** What the Spanish project keeps from its translation until its script is approved: the shots' translated on-screen text. */
const TranslationFile = z.object({ sourceProjectId: z.string(), onScreen: z.record(z.string(), z.string()) });
const translationPath = (projectId: string) => path.join(projectDir(projectId), "translation.json");

const inProgress = new Set<string>(); // English project ids being translated: a double click makes one version, not two

function latest(projectId: string, step: StepKey, approvedOnly = false) {
  const where = approvedOnly
    ? and(eq(schema.stepVersions.projectId, projectId), eq(schema.stepVersions.step, step), eq(schema.stepVersions.status, "approved"))
    : and(eq(schema.stepVersions.projectId, projectId), eq(schema.stepVersions.step, step));
  return db.select().from(schema.stepVersions).where(where).orderBy(desc(schema.stepVersions.version)).limit(1).get();
}

function insertStep(projectId: string, step: StepKey, data: unknown, status: "draft" | "approved", source: "ai" | "import", model?: string, prompt?: string) {
  const version = (latest(projectId, step)?.version ?? 0) + 1;
  db.insert(schema.stepVersions).values({
    id: nanoid(12), projectId, step, version, status, data: JSON.stringify(data), source,
    model: model ?? null, prompt: prompt ?? null, createdAt: Date.now(),
  }).run();
}

/** The Spanish version made from an English project, if there is one. */
export function spanishVersionOf(projectId: string) {
  return db.select().from(schema.projects)
    .where(and(eq(schema.projects.sourceProjectId, projectId), eq(schema.projects.language, "es"))).get();
}

/** R10: the projects linked to this one, for the links in the header. */
export function linkedProjects(projectId: string) {
  const project = getProject(projectId);
  const source = project?.sourceProjectId ? getProject(project.sourceProjectId) : undefined;
  const spanish = spanishVersionOf(projectId);
  return {
    source: source ? { id: source.id, title: source.title } : null,
    spanish: spanish ? { id: spanish.id, title: spanish.title } : null,
  };
}

/** R1: the English project's script and visual assets must be approved. */
function requireReady(projectId: string) {
  const project = getProject(projectId);
  if (!project) throw new Error("Project not found.");
  if (project.sourceProjectId) throw new Error("This project is already a Spanish version.");
  if (project.language === "es") throw new Error("This project is already in Spanish.");
  if (latest(projectId, "script")?.status !== "approved") throw new Error("Approve the script first: the Spanish version is translated from the approved script.");
  if (latest(projectId, "assets")?.status !== "approved") throw new Error("Approve the visual assets first: the Spanish version reuses them.");
  return project;
}

/**
 * R2-R4: creates the Spanish version of an English project (or returns the one that exists). The script and every shot's
 * on-screen text are translated first; nothing is written when the translation fails.
 */
export async function makeSpanishVersion(sourceId: string): Promise<{ projectId: string; created: boolean }> {
  const existing = spanishVersionOf(sourceId);
  if (existing) return { projectId: existing.id, created: false };
  const project = requireReady(sourceId);
  if (inProgress.has(sourceId)) throw new Error("The Spanish version is already being made: wait for it to finish.");
  inProgress.add(sourceId);
  try {
    const script = STEP_SCHEMAS.script.parse(JSON.parse(latest(sourceId, "script")!.data));
    const board = STEP_SCHEMAS.storyboard.parse(JSON.parse(latest(sourceId, "storyboard", true)!.data));
    const result = await translateVideo(getSettings().models.script, {
      title: project.title,
      sections: script.sections.map((sec, i) => ({
        beatTitle: sec.beatTitle, narration: sec.narration, onScreenText: sec.onScreenText,
        shotTexts: (board.sections[i]?.shots ?? []).map((s) => s.onScreenText),
      })),
    });
    if (result.data.sections.length !== script.sections.length) {
      throw new Error(`The translation has ${result.data.sections.length} sections but the script has ${script.sections.length}: nothing was created. Try again.`);
    }
    if (spanishVersionOf(sourceId)) return { projectId: spanishVersionOf(sourceId)!.id, created: false };

    const id = nanoid(10);
    const now = Date.now();
    db.insert(schema.projects).values({ id, title: result.data.title, sourceUrl: project.sourceUrl, language: "es", sourceProjectId: sourceId, createdAt: now, updatedAt: now }).run();
    // the narrative steps stay the English ones (approved), so the stepper reads as done up to the script
    for (const step of ["article", "narrative", "beats", "hooks"] as const) {
      const row = latest(sourceId, step, true);
      if (row) insertStep(id, step, JSON.parse(row.data), "approved", "import");
    }
    const sections = script.sections.map((sec, i) => ({
      kind: sec.kind, beatTitle: result.data.sections[i].beatTitle, narration: result.data.sections[i].narration, onScreenText: result.data.sections[i].onScreenText,
    }));
    insertStep(id, "script", { sections }, "draft", "ai", result.model, result.prompt);
    const onScreen: Record<string, string> = {};
    board.sections.forEach((sec, i) => sec.shots.forEach((_s, k) => { onScreen[shotCode(i, k)] = result.data.sections[i]?.shotTexts[k] ?? ""; }));
    fs.mkdirSync(projectDir(id), { recursive: true });
    fs.writeFileSync(translationPath(id), JSON.stringify({ sourceProjectId: sourceId, onScreen }));
    console.log("[translate] Spanish version %s made from %s: %d sections", id, sourceId, sections.length);
    return { projectId: id, created: true };
  } finally {
    inProgress.delete(sourceId);
  }
}

/** R5: a Spanish script can only be approved with the English script's sections (same count, same kinds, same order). */
export function checkSpanishScript(projectId: string) {
  const project = getProject(projectId);
  if (!project?.sourceProjectId) return;
  const mine = latest(projectId, "script");
  const theirs = latest(project.sourceProjectId, "script", true);
  if (!mine || !theirs) return;
  const a = STEP_SCHEMAS.script.parse(JSON.parse(mine.data)).sections;
  const b = STEP_SCHEMAS.script.parse(JSON.parse(theirs.data)).sections;
  if (a.length !== b.length) {
    throw new Error(`Cannot approve: the Spanish script has ${a.length} sections but the English one has ${b.length}. Each English section needs exactly one Spanish section, so the visual assets can be reused.`);
  }
  const off = a.findIndex((s, i) => s.kind !== b[i].kind);
  if (off >= 0) throw new Error(`Cannot approve: section ${off + 1} is a ${a[off].kind} in Spanish but a ${b[off].kind} in English.`);
}

/** A file of the English project, hardlinked (copied when that fails) into the Spanish project's media folder. */
function copyMedia(fromProject: string, toProject: string, mediaId: string | undefined) {
  if (!mediaId) return undefined;
  const row = getMedia(fromProject, mediaId);
  const file = row ? resolveMediaPath(row) : null;
  if (!row || !file) return undefined;
  const ext = path.extname(file).toLowerCase();
  const to = path.join(mediaFolder(toProject), newMediaName(ext));
  try { fs.linkSync(file, to); } catch { fs.copyFileSync(file, to); }
  return storeExisting(
    { projectId: toProject, role: row.role as MediaRole, ref: row.ref, source: row.source as "ai", model: row.model ?? undefined, prompt: row.prompt ?? undefined, ext },
    to, row.mime, row.kind as MediaKind,
  );
}

/**
 * R6: on the first approval of a Spanish script, the English storyboard and approved visual assets are copied in as
 * approved steps, with the shots' translated on-screen text and the Spanish section titles. No image is made again.
 * Runs right after the approval, so the copies are newer than it (never shown as stale). Does nothing on later approvals.
 */
export function carryOver(projectId: string) {
  const project = getProject(projectId);
  if (!project?.sourceProjectId || latest(projectId, "storyboard")) return;
  const scriptRow = latest(projectId, "script");
  if (scriptRow?.status !== "approved") return;
  const srcId = project.sourceProjectId;
  const boardRow = latest(srcId, "storyboard", true);
  const assetsRow = latest(srcId, "assets", true);
  if (!boardRow || !assetsRow) throw new Error("The English project no longer has an approved storyboard and visual assets to reuse.");
  const file = fs.existsSync(translationPath(projectId)) ? TranslationFile.safeParse(JSON.parse(fs.readFileSync(translationPath(projectId), "utf8"))) : null;
  const onScreen = file?.success ? file.data.onScreen : {};

  const script = STEP_SCHEMAS.script.parse(JSON.parse(scriptRow.data));
  const srcBoard = STEP_SCHEMAS.storyboard.parse(JSON.parse(boardRow.data));
  const board: Storyboard = {
    sections: srcBoard.sections.map((sec, i) => ({
      ...sec,
      beatTitle: (script.sections[i]?.beatTitle ?? sec.beatTitle).slice(0, 200),
      shots: sec.shots.map((shot, k) => ({ ...shot, onScreenText: (onScreen[shotCode(i, k)] ?? shot.onScreenText).slice(0, 200) })),
    })),
  };
  const srcAssets = STEP_SCHEMAS.assets.parse(JSON.parse(assetsRow.data));
  const copied: AssetShot[] = srcAssets.shots.map((s) => ({
    ...s,
    sketchId: copyMedia(srcId, projectId, s.sketchId),
    finalId: copyMedia(srcId, projectId, s.finalId),
    renderId: copyMedia(srcId, projectId, s.renderId),
  }));
  const assets = buildAssets(board, { shots: copied });
  const complete = assetsMatchBoard(assets, board) && missingCodes(assets).length === 0;
  insertStep(projectId, "storyboard", board, "approved", "import");
  insertStep(projectId, "assets", assets, complete ? "approved" : "draft", "import");
  console.log("[translate] carried over %d shots into %s (%s)", assets.shots.length, projectId, complete ? "approved" : "draft: some shots need a final");
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 004 Spanish version (R1-R6, R10): make a linked Spanish project from an approved English one, check the
//              Spanish script's sections, and carry over the storyboard and visual assets on its first approval.
// Impact     : New module. Writes a projects row (language es, source_project_id), step versions and media rows of the
//              Spanish project only; the English project is only read. Media files are hardlinked, copied if that fails.
