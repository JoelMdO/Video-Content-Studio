import fs from "node:fs";
import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "./db";
import { DATA_DIR } from "./config";
import type { z } from "zod";
import { fitShots } from "./voice/fit";

import { animateBlockers } from "./animate/rules";
import { splitSentences } from "./voice/sentences";
import { ALL_STEPS, STEP_SCHEMAS, assetsMatchBoard, missingCodes, previousStep, type Article, type Beats, type Hooks, type Narrative, type Script, type StepKey } from "./pipeline";
import { getSettings, type PipelineAiStep } from "./settings";
import { generateBeats, generateHooks, generateNarrative, generateScript, generateStoryboard } from "./ai/generate";

export type StepState = {
  step: StepKey;
  version: number;
  status: "draft" | "approved";
  data: unknown;
  source: string;
  model: string | null;
  createdAt: number;
  approvedAt: number | null;
  stale: boolean; // built before the latest approval of the step it depends on
};

export function listProjects() {
  return db.select().from(schema.projects).orderBy(desc(schema.projects.updatedAt)).all();
}

export function getProject(id: string) {
  return db.select().from(schema.projects).where(eq(schema.projects.id, id)).get();
}

export function createProject(input: { title: string; sourceUrl?: string; language: string; article: Article }) {
  const id = nanoid(10);
  const now = Date.now();
  db.insert(schema.projects).values({ id, title: input.title, sourceUrl: input.sourceUrl || null, language: input.language, createdAt: now, updatedAt: now }).run();
  saveStep(id, "article", input.article, "import");
  return id;
}

export function deleteProject(id: string) {
  // the project folder first (only for ids shaped like ours, never a path), then the rows:
  // a failure leaves the project in place instead of rows without files
  if (/^[A-Za-z0-9_-]{1,64}$/.test(id)) fs.rmSync(path.join(DATA_DIR, "projects", id), { recursive: true, force: true });
  db.delete(schema.stepVersions).where(eq(schema.stepVersions.projectId, id)).run();
  db.delete(schema.media).where(eq(schema.media.projectId, id)).run();
  db.delete(schema.projects).where(eq(schema.projects.id, id)).run();
}

export function updateProject(id: string, patch: { title?: string; language?: string }) {
  db.update(schema.projects).set({ ...patch, updatedAt: Date.now() }).where(eq(schema.projects.id, id)).run();
}

function latestRow(projectId: string, step: StepKey) {
  return db.select().from(schema.stepVersions)
    .where(and(eq(schema.stepVersions.projectId, projectId), eq(schema.stepVersions.step, step)))
    .orderBy(desc(schema.stepVersions.version)).limit(1).get();
}

/** Assets saved before a field existed get its default (e.g. sketchPrompt ""), so the board never sees a missing field. */
function withDefaults(step: StepKey, data: unknown) {
  if (step !== "assets") return data;
  const parsed = STEP_SCHEMAS.assets.safeParse(data);
  return parsed.success ? parsed.data : data;
}

export function getSteps(projectId: string): Partial<Record<StepKey, StepState>> {
  const out: Partial<Record<StepKey, StepState>> = {};
  for (const s of ALL_STEPS) {
    const row = latestRow(projectId, s.key);
    if (!row) continue;
    out[s.key] = {
      step: s.key,
      version: row.version,
      status: row.status as StepState["status"],
      data: withDefaults(s.key, JSON.parse(row.data)),
      source: row.source,
      model: row.model,
      createdAt: row.createdAt,
      approvedAt: row.status === "approved" ? row.createdAt : null,
      stale: false,
    };
  }
  for (const s of ALL_STEPS) {
    const prev = previousStep(s.key);
    const cur = out[s.key];
    const up = prev ? out[prev] : undefined;
    if (s.key === "assets") continue; // judged below by what is in it, not by time
    if (cur && up && up.status === "approved" && cur.createdAt < up.createdAt) cur.stale = true;
  }
  // The slots are out of date when they no longer list the approved storyboard's shots.
  const board = out.storyboard;
  if (out.assets && board?.status === "approved") {
    const b = STEP_SCHEMAS.storyboard.safeParse(board.data);
    const a = STEP_SCHEMAS.assets.safeParse(out.assets.data);
    out.assets.stale = !b.success || !a.success || !assetsMatchBoard(a.data, b.data);
  }
  return out;
}

export function getStepHistory(projectId: string, step: StepKey) {
  return db.select().from(schema.stepVersions)
    .where(and(eq(schema.stepVersions.projectId, projectId), eq(schema.stepVersions.step, step)))
    .orderBy(desc(schema.stepVersions.version)).all()
    .map((r) => ({ version: r.version, status: r.status, source: r.source, model: r.model, createdAt: r.createdAt, data: JSON.parse(r.data) }));
}

/** Phase 2 only works on an approved script. Checked on the server, not just in the UI. */
function requireApprovedScript(projectId: string) {
  const up = latestRow(projectId, "script");
  if (!up || up.status !== "approved") throw new Error("Approve the script first: the storyboard is built from the approved script.");
}

/** Phase 3 only works on an approved storyboard. Checked on the server, not just in the UI. */
export function requireApprovedStoryboard(projectId: string) {
  const up = latestRow(projectId, "storyboard");
  if (!up || up.status !== "approved") throw new Error("Approve the storyboard first: the visual assets are built from the approved storyboard.");
}

/** The latest assets step (draft or approved), or undefined before the assets were started. */
export function getAssetsStep(projectId: string) {
  const row = latestRow(projectId, "assets");
  return row ? { status: row.status as "draft" | "approved", data: STEP_SCHEMAS.assets.parse(JSON.parse(row.data)) } : undefined;
}

export function getApprovedStoryboard(projectId: string) {
  requireApprovedStoryboard(projectId);
  return STEP_SCHEMAS.storyboard.parse(JSON.parse(latestRow(projectId, "storyboard")!.data));
}

/** Phase 4 voiceover only works on approved visual assets. */
export function requireApprovedAssets(projectId: string) {
  const up = latestRow(projectId, "assets");
  if (!up || up.status !== "approved") throw new Error("Approve the visual assets first: the voiceover comes after every shot has its final visual.");
}

/** The DaVinci package is built only from an approved voiceover. */
export function requireApprovedVoiceover(projectId: string) {
  const up = latestRow(projectId, "voiceover");
  if (!up || up.status !== "approved") throw new Error("Approve the voiceover first: the package is built from the approved voiceover.");
}

/** 006: the DaVinci package is built after Animate is approved (shots on "none" keep their still). */
export function requireApprovedAnimate(projectId: string) {
  const up = latestRow(projectId, "animate");
  if (!up || up.status !== "approved") throw new Error("Approve Animate first: the package uses its clips (shots left on \"None\" keep their still).");
}

/** The latest step (draft or approved) parsed with its schema, or undefined before it exists. */
export function getStep<K extends "voiceover" | "animate" | "export">(projectId: string, step: K) {
  const row = latestRow(projectId, step);
  return row ? { status: row.status as "draft" | "approved", data: STEP_SCHEMAS[step].parse(JSON.parse(row.data)) as z.infer<(typeof STEP_SCHEMAS)[K]> } : undefined;
}

export function saveStep(projectId: string, step: StepKey, data: unknown, source: "ai" | "edit" | "import", meta?: { model?: string; prompt?: string }) {
  if (step === "storyboard") requireApprovedScript(projectId);
  if (step === "assets") requireApprovedStoryboard(projectId);
  if (step === "voiceover") requireApprovedAssets(projectId);
  if (step === "animate") requireApprovedVoiceover(projectId);
  if (step === "export") requireApprovedAnimate(projectId);
  const parsed = STEP_SCHEMAS[step].parse(data);
  const prev = latestRow(projectId, step);
  const version = (prev?.version || 0) + 1;
  db.insert(schema.stepVersions).values({
    id: nanoid(12), projectId, step, version, status: "draft",
    data: JSON.stringify(parsed), source, model: meta?.model || null, prompt: meta?.prompt || null, createdAt: Date.now(),
  }).run();
  db.update(schema.projects).set({ updatedAt: Date.now() }).where(eq(schema.projects.id, projectId)).run();
  if (step === "article") {
    const a = parsed as Article;
    db.update(schema.projects).set({ title: a.title }).where(eq(schema.projects.id, projectId)).run();
  }
  return version;
}

export function setStepStatus(projectId: string, step: StepKey, status: "draft" | "approved") {
  if (step === "storyboard" && status === "approved") requireApprovedScript(projectId);
  if (step === "assets") requireApprovedStoryboard(projectId);
  if (step === "voiceover") requireApprovedAssets(projectId);
  if (step === "animate") requireApprovedVoiceover(projectId);
  if (step === "export") throw new Error("The DaVinci package is exported, not approved.");
  const row = latestRow(projectId, step);
  if (!row) throw new Error("Nothing to approve yet.");
  let data = row.data;
  if (status === "approved") {
    const prev = previousStep(step);
    if (prev) {
      const up = latestRow(projectId, prev);
      if (!up || up.status !== "approved") throw new Error("Approve the previous step first.");
    }
    if (step === "storyboard") {
      const board = STEP_SCHEMAS.storyboard.parse(JSON.parse(row.data));
      const script = STEP_SCHEMAS.script.parse(JSON.parse(latestRow(projectId, "script")!.data));
      for (let i = 0; i < script.sections.length; i++) {
        const want = script.sections[i];
        const have = board.sections[i];
        const title = want.beatTitle.slice(0, 200);
        if (!have || have.kind !== want.kind || have.beatTitle !== title) {
          throw new Error(`Cannot approve: section ${i + 1} "${title}" does not match the script; regenerate the storyboard.`);
        }
        if (have.shots.length === 0) throw new Error(`Cannot approve: section ${i + 1} "${title}" has no shots. Add a shot to it first.`);
      }
      if (board.sections.length !== script.sections.length) {
        throw new Error(`Cannot approve: the storyboard has ${board.sections.length} sections but the script has ${script.sections.length}. Regenerate the storyboard.`);
      }
    }
    if (step === "assets") {
      const slots = STEP_SCHEMAS.assets.parse(JSON.parse(row.data));
      const board = STEP_SCHEMAS.storyboard.parse(JSON.parse(latestRow(projectId, "storyboard")!.data));
      if (!assetsMatchBoard(slots, board)) throw new Error("The storyboard changed: rebuild the slots first (Rebuild slots from storyboard).");
      const missing = missingCodes(STEP_SCHEMAS.assets.parse(JSON.parse(row.data)));
      if (missing.length) throw new Error(`Cannot approve: ${missing.length} shot${missing.length === 1 ? " has" : "s have"} no final file or rendered clip yet: ${missing.join(", ")}.`);
    }
    if (step === "voiceover") {
      const vo = STEP_SCHEMAS.voiceover.parse(JSON.parse(row.data));
      // Review F51: the voiceover must still speak the approved script, section by section and sentence by sentence
      const scriptRow = latestRow(projectId, "script");
      if (!scriptRow || scriptRow.status !== "approved") throw new Error("Approve the script first: the voiceover speaks the approved script.");
      const script = STEP_SCHEMAS.script.parse(JSON.parse(scriptRow.data));
      const language = getProject(projectId)?.language ?? "en";
      const outdated = script.sections.flatMap((sec, i) => {
        const have = vo.sections.find((x) => x.index === i);
        const want = splitSentences(sec.narration, language);
        const same = !!have && have.sentences.length === want.length && have.sentences.every((x, k) => x.text === want[k]);
        return same ? [] : [`${i + 1}. ${sec.beatTitle}`];
      });
      if (outdated.length || vo.sections.length !== script.sections.length) {
        throw new Error(`Cannot approve: the script changed since this voiceover was built${outdated.length ? ` (${outdated.join(", ")})` : ""}. Click Rebuild from script, then speak the changed sentences.`);
      }
      const silent = vo.sections.filter((x) => !x.audioId || !x.durationSec);
      if (silent.length) {
        throw new Error(`Cannot approve: ${silent.length} section${silent.length === 1 ? " has" : "s have"} no audio yet: ${silent.map((x) => `${x.index + 1}. ${x.title}`).join(", ")}.`);
      }
      // R9: the approved voiceover carries the shot lengths fitted to its audio
      const slots = STEP_SCHEMAS.assets.parse(JSON.parse(latestRow(projectId, "assets")!.data));
      data = JSON.stringify({ ...vo, fitted: fitShots(slots.shots, vo) });
    }
    if (step === "animate") {
      // R8, R9: built on the latest voiceover, and every shot with a move has an up-to-date clip
      const vo = latestRow(projectId, "voiceover")!;
      if (row.createdAt < vo.createdAt) throw new Error("Cannot approve: the voiceover was approved again after these moves were set up. Click Rebuild from assets.");
      const anim = STEP_SCHEMAS.animate.parse(JSON.parse(row.data));
      const shots = STEP_SCHEMAS.assets.parse(JSON.parse(latestRow(projectId, "assets")!.data)).shots;
      const fitted = STEP_SCHEMAS.voiceover.parse(JSON.parse(vo.data)).fitted;
      const ids = shots.flatMap((s) => [s.finalId, s.renderId]).filter((x): x is string => !!x);
      const rows = ids.length ? db.select().from(schema.media).where(inArray(schema.media.id, ids)).all() : [];
      const blockers = animateBlockers(anim, shots, Object.fromEntries(rows.map((r) => [r.id, { createdAt: r.createdAt, kind: r.kind }])), fitted);
      if (blockers.length) throw new Error(`Cannot approve: ${blockers.join("; ")}.`);
    }
    // Approval is stamped as a new version so later steps can tell they were built on older input.
    db.insert(schema.stepVersions).values({ ...row, data, id: nanoid(12), version: row.version + 1, status: "approved", source: row.source, createdAt: Date.now() }).run();
  } else {
    db.update(schema.stepVersions).set({ status }).where(eq(schema.stepVersions.id, row.id)).run();
  }
}

export async function runStep(projectId: string, step: PipelineAiStep) {
  const project = getProject(projectId);
  if (!project) throw new Error("Project not found.");
  const steps = getSteps(projectId);
  const prev = previousStep(step)!;
  if (steps[prev]?.status !== "approved") throw new Error("Approve the previous step first.");

  const settings = getSettings();
  const choice = settings.models[step];
  const ctx = {
    language: project.language,
    article: steps.article!.data as Article,
    narrative: steps.narrative?.data as Narrative | undefined,
    beats: steps.beats?.data as Beats | undefined,
    hooks: steps.hooks?.data as Hooks | undefined,
    script: steps.script?.data as Script | undefined,
    instructions: settings.prompts[step],
  };
  const result =
    step === "narrative" ? await generateNarrative(choice, ctx)
    : step === "beats" ? await generateBeats(choice, ctx)
    : step === "hooks" ? await generateHooks(choice, ctx)
    : step === "storyboard" ? await generateStoryboard(choice, ctx)
    : await generateScript(choice, ctx);
  saveStep(projectId, step, result.data, "ai", { model: result.model, prompt: result.prompt });
  return getSteps(projectId)[step];
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Review F35: an assets row saved before sketchPrompt existed crashed the board (raw JSON reached the client).
//              Phase 4a: gates for the voiceover (approved assets) and export (approved voiceover); voiceover approval refuses
//              sections without audio and stamps the shot lengths fitted to the audio (R1, R8, R9); getStep for Phase 4 steps.
// Impact     : getSteps runs the assets step through its schema (defaults filled); other steps unchanged; unparsable data is returned as before.
//              The export step cannot be approved (it is a list of exports).
//              Review F51: voiceover approval also refuses when the script is not approved or its sentences changed.
//              006 (2026-12-24): "animate" step gated on the approved voiceover; its approval refuses outdated setups and
//              moves without an up-to-date clip (R8, R9); the package now needs Animate approved (requireApprovedAnimate).
