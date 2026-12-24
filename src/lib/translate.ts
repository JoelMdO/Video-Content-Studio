import fs from "node:fs";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db, schema } from "./db";
import { projectDir } from "./config";
import { getProject, saveStep, setStepStatus } from "./projects";
import { getSettings } from "./settings";
import { translateSection, translateVideo } from "./ai/generate";
import { getMedia, newMediaName, mediaFolder, resolveMediaPath, storeExisting, type MediaKind, type MediaRole } from "./assets/media";
import { STEP_SCHEMAS, assetsMatchBoard, buildAssets, missingCodes, shotCode, type AssetShot, type Storyboard, type StepKey } from "./pipeline";

/** What the Spanish project keeps from its translation until its script is approved: the shots' translated on-screen text. */
const TranslationFile = z.object({
  sourceProjectId: z.string(),
  boardVersion: z.number().int().optional(), // the English storyboard version the texts were translated from (F69)
  onScreen: z.record(z.string(), z.string()),
  pending: z.array(z.string()).default([]), // F72: shot codes retranslated after the carry-over, applied on the next approval
});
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
    .where(eq(schema.projects.sourceProjectId, projectId)).get(); // F67: by the link only, whatever its language now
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
    const boardRow = latest(sourceId, "storyboard", true)!;
    const board = STEP_SCHEMAS.storyboard.parse(JSON.parse(boardRow.data));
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
    const sections = script.sections.map((sec, i) => ({
      kind: sec.kind, beatTitle: result.data.sections[i].beatTitle, narration: result.data.sections[i].narration, onScreenText: result.data.sections[i].onScreenText,
    }));
    const onScreen: Record<string, string> = {};
    board.sections.forEach((sec, i) => sec.shots.forEach((_s, k) => { onScreen[shotCode(i, k)] = result.data.sections[i]?.shotTexts[k] ?? ""; }));
    // F66: the file first, then every row in one transaction; a failure leaves neither
    fs.mkdirSync(projectDir(id), { recursive: true });
    fs.writeFileSync(translationPath(id), JSON.stringify({ sourceProjectId: sourceId, boardVersion: boardRow.version, onScreen }));
    try {
      db.transaction(() => {
        db.insert(schema.projects).values({ id, title: result.data.title, sourceUrl: project.sourceUrl, language: "es", sourceProjectId: sourceId, createdAt: now, updatedAt: now }).run();
        // the narrative steps stay the English ones (approved), so the stepper reads as done up to the script
        for (const step of ["article", "narrative", "beats", "hooks"] as const) {
          const row = latest(sourceId, step, true);
          if (row) insertStep(id, step, JSON.parse(row.data), "approved", "import");
        }
        insertStep(id, "script", { sections }, "draft", "ai", result.model, result.prompt);
      });
    } catch (e) {
      fs.rmSync(projectDir(id), { recursive: true, force: true });
      throw e;
    }
    console.log("[translate] Spanish version %s made from %s: %d sections", id, sourceId, sections.length);
    return { projectId: id, created: true };
  } finally {
    inProgress.delete(sourceId);
  }
}

/**
 * R11: translates one English section again and saves a new draft of the Spanish script with only that section replaced
 * (its kind kept). The shots' translated on-screen texts of that section are refreshed when they belong to the same
 * English storyboard version. Refused while the Spanish script is approved.
 */
export async function retranslateSection(projectId: string, index: number) {
  const project = getProject(projectId);
  if (!project?.sourceProjectId) throw new Error("Retranslate works on a Spanish version only.");
  const srcId = project.sourceProjectId;
  const mineRow = latest(projectId, "script");
  if (!mineRow) throw new Error("This Spanish version has no script yet.");
  if (mineRow.status === "approved") throw new Error("The script is approved: reopen it to retranslate a section.");
  const theirsRow = latest(srcId, "script", true);
  if (!theirsRow) throw new Error("The English project no longer has an approved script to translate from.");
  const theirs = STEP_SCHEMAS.script.parse(JSON.parse(theirsRow.data)).sections;
  const src = theirs[index];
  if (!src) throw new Error(`Unknown section ${index + 1}.`);
  const key = `${projectId}:${index}`;
  if (inProgress.has(key)) throw new Error(`Section ${index + 1} is already being translated.`);
  inProgress.add(key);
  try {
    const boardRow = latest(srcId, "storyboard", true);
    const board = boardRow ? STEP_SCHEMAS.storyboard.parse(JSON.parse(boardRow.data)) : null;
    const shots = board?.sections[index]?.shots ?? [];
    const r = await translateSection(getSettings().models.script, {
      beatTitle: src.beatTitle, narration: src.narration, onScreenText: src.onScreenText, shotTexts: shots.map((s) => s.onScreenText),
    }, index, theirs.length);
    // the latest draft right before writing: edits saved while the model worked are kept
    const cur = latest(projectId, "script")!;
    if (cur.status === "approved") throw new Error("The script was approved meanwhile: reopen it to retranslate a section.");
    const mine = STEP_SCHEMAS.script.parse(JSON.parse(cur.data));
    if (!mine.sections[index]) throw new Error(`The Spanish script has no section ${index + 1}.`);
    // F74: only when the sections still match the English ones (R5), so the right section is replaced
    if (mine.sections.length !== theirs.length || mine.sections[index].kind !== src.kind) {
      throw new Error(`The Spanish script's sections no longer match the English ones (${mine.sections.length} instead of ${theirs.length}, or another kind at section ${index + 1}): fix the sections first.`);
    }
    const sections = mine.sections.map((s, i) => (i === index ? { kind: s.kind, beatTitle: r.section.beatTitle, narration: r.section.narration, onScreenText: r.section.onScreenText } : s));
    saveStep(projectId, "script", { sections }, "ai", { model: r.model, prompt: "retranslate" });
    try {
      const file = TranslationFile.parse(JSON.parse(fs.readFileSync(translationPath(projectId), "utf8")));
      if (boardRow && file.boardVersion === boardRow.version) {
        const codes = shots.map((_s, k) => shotCode(index, k));
        codes.forEach((code, k) => { file.onScreen[code] = r.section.shotTexts[k] ?? ""; });
        // F72: once the storyboard is carried over, the new texts go onto it at the next approval of the script
        if (latest(projectId, "storyboard")) file.pending = [...new Set([...file.pending, ...codes])];
        fs.writeFileSync(translationPath(projectId), JSON.stringify(file));
      }
    } catch {
      console.warn("[translate] shot texts of section %d not refreshed: translation.json unreadable", index + 1);
    }
    console.log("[translate] section %d of %s retranslated", index + 1, projectId);
  } finally {
    inProgress.delete(key);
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
function copyMedia(fromProject: string, toProject: string, mediaId: string | undefined, made: string[]) {
  if (!mediaId) return undefined;
  const row = getMedia(fromProject, mediaId);
  const file = row ? resolveMediaPath(row) : null;
  if (!row || !file) return undefined;
  const ext = path.extname(file).toLowerCase();
  const to = path.join(mediaFolder(toProject), newMediaName(ext));
  try { fs.linkSync(file, to); } catch { fs.copyFileSync(file, to); }
  made.push(to);
  return storeExisting(
    { projectId: toProject, role: row.role as MediaRole, ref: row.ref, source: row.source as "ai", model: row.model ?? undefined, prompt: row.prompt ?? undefined, ext },
    to, row.mime, row.kind as MediaKind,
  );
}

/** The English approved storyboard and assets to reuse, and the translated shot texts (checked before anything is approved). */
function carryOverInputs(projectId: string, srcId: string) {
  const boardRow = latest(srcId, "storyboard", true);
  const assetsRow = latest(srcId, "assets", true);
  if (!boardRow || !assetsRow) throw new Error("Cannot approve: the English project no longer has an approved storyboard and visual assets to reuse. Approve them there first.");
  let onScreen: Record<string, string> = {};
  let note = "";
  try {
    const file = TranslationFile.safeParse(JSON.parse(fs.readFileSync(translationPath(projectId), "utf8")));
    // F69: the texts belong to the storyboard they were translated from; another version keeps the English texts
    if (file.success && file.data.boardVersion === boardRow.version) onScreen = file.data.onScreen;
    else note = "the English storyboard changed since the translation";
  } catch {
    note = "the saved translation of the on-screen texts could not be read";
  }
  return {
    srcBoard: STEP_SCHEMAS.storyboard.parse(JSON.parse(boardRow.data)),
    srcAssets: STEP_SCHEMAS.assets.parse(JSON.parse(assetsRow.data)),
    onScreen, note,
  };
}

/** F72: shot texts retranslated after the carry-over, waiting for the next approval. */
function readPending(projectId: string): { codes: string[]; onScreen: Record<string, string> } {
  try {
    const file = TranslationFile.parse(JSON.parse(fs.readFileSync(translationPath(projectId), "utf8")));
    return { codes: file.pending, onScreen: file.onScreen };
  } catch {
    return { codes: [], onScreen: {} };
  }
}

function writePending(projectId: string, codes: string[]) {
  try {
    const file = TranslationFile.parse(JSON.parse(fs.readFileSync(translationPath(projectId), "utf8")));
    fs.writeFileSync(translationPath(projectId), JSON.stringify({ ...file, pending: codes }));
  } catch {
    console.warn("[translate] translation.json of %s unreadable: pending shot texts not cleared", projectId);
  }
}

/** The Spanish section titles on a storyboard (and its asset slots), everything else unchanged. */
function withTitles(board: Storyboard, titles: string[]): Storyboard {
  return { sections: board.sections.map((sec, i) => ({ ...sec, beatTitle: (titles[i] ?? sec.beatTitle).slice(0, 200) })) };
}

/**
 * R5, R6: approves a Spanish version's script. The first approval copies in the English storyboard and approved visual
 * assets as approved steps, with the shots' translated on-screen text and the Spanish section titles; no image is made
 * again (files are hardlinked). A later approval re-stamps the storyboard with the new titles so it is not shown as stale
 * (F63). All of it is one transaction: on any failure nothing is approved and the linked files are removed (F62).
 * Returns a note when the English on-screen texts were kept.
 */
export function approveSpanishScript(projectId: string): string {
  const project = getProject(projectId);
  if (!project?.sourceProjectId) throw new Error("Not a Spanish version.");
  checkSpanishScript(projectId);
  const srcId = project.sourceProjectId;
  const existing = latest(projectId, "storyboard");
  const inputs = existing ? null : carryOverInputs(projectId, srcId);
  const made: string[] = [];
  let clearPending = false;
  try {
    db.transaction(() => {
      setStepStatus(projectId, "script", "approved");
      const script = STEP_SCHEMAS.script.parse(JSON.parse(latest(projectId, "script")!.data));
      const titles = script.sections.map((s) => s.beatTitle);
      if (existing) {
        const pending = readPending(projectId);
        const stamped = STEP_SCHEMAS.storyboard.parse(JSON.parse(existing.data));
        const board = withTitles({
          sections: stamped.sections.map((sec, i) => ({
            ...sec,
            shots: sec.shots.map((shot, k) => {
              const code = shotCode(i, k);
              return pending.codes.includes(code) && code in pending.onScreen ? { ...shot, onScreenText: pending.onScreen[code].slice(0, 200) } : shot;
            }),
          })),
        }, titles);
        insertStep(projectId, "storyboard", board, existing.status as "draft" | "approved", "import");
        const assetsRow = latest(projectId, "assets");
        if (assetsRow) {
          const cur = STEP_SCHEMAS.assets.parse(JSON.parse(assetsRow.data));
          const next = buildAssets(board, cur);
          if (JSON.stringify(next) !== JSON.stringify(cur)) insertStep(projectId, "assets", next, assetsRow.status as "draft" | "approved", "import");
        }
        clearPending = pending.codes.length > 0;
        return;
      }
      const { srcBoard, srcAssets, onScreen } = inputs!;
      const board = withTitles({
        sections: srcBoard.sections.map((sec, i) => ({
          ...sec,
          shots: sec.shots.map((shot, k) => ({ ...shot, onScreenText: (onScreen[shotCode(i, k)] ?? shot.onScreenText).slice(0, 200) })),
        })),
      }, titles);
      const copied: AssetShot[] = srcAssets.shots.map((s) => ({
        ...s,
        sketchId: copyMedia(srcId, projectId, s.sketchId, made),
        finalId: copyMedia(srcId, projectId, s.finalId, made),
        renderId: copyMedia(srcId, projectId, s.renderId, made),
      }));
      const assets = buildAssets(board, { shots: copied });
      const complete = assetsMatchBoard(assets, board) && missingCodes(assets).length === 0;
      insertStep(projectId, "storyboard", board, "approved", "import");
      insertStep(projectId, "assets", assets, complete ? "approved" : "draft", "import");
      console.log("[translate] carried over %d shots into %s (%s)", assets.shots.length, projectId, complete ? "approved" : "draft: some shots need a final");
    });
  } catch (e) {
    for (const f of made) fs.rmSync(f, { force: true });
    throw e;
  }
  if (clearPending) writePending(projectId, []);
  return inputs?.note ? `The on-screen texts were kept in English: ${inputs.note}. Edit them in the storyboard if needed.` : "";
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 004 Spanish version (R1-R6, R10): make a linked Spanish project from an approved English one, check the
//              Spanish script's sections, and carry over the storyboard and visual assets on its first approval.
//              Review F62, F63, F66, F67, F69: creation and approval are each one transaction (linked files removed on
//              failure); a later approval re-stamps the storyboard with the Spanish titles; versions are found by their link
//              only; translated shot texts are used only with the English storyboard version they came from.
//              Review F72, F74: Retranslate after the carry-over updates the storyboard's shot texts at the next approval;
//              it refuses when the Spanish sections no longer match the English ones.
//              004 R11: retranslateSection replaces one section of the draft Spanish script with a new translation.
// Impact     : New module. Writes a projects row (language es, source_project_id), step versions and media rows of the
//              Spanish project only; the English project is only read. Media files are hardlinked, copied if that fails.
