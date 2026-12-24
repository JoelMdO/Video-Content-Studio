import { generateText, Output } from "ai";
import type { z } from "zod";
import { getModel } from "./router";
import { DEFAULT_PROMPTS, LANGUAGE_NAMES, MOTION_PROMPT_RULES, SKETCH_PROMPT_RULES, TRANSLATE_PROMPT, TRANSLATE_TITLE_PROMPT } from "./prompts";
import type { ModelChoice, AiStep } from "../settings";
import {
  BeatsSchema, HooksSchema, NarrativeSchema, ScriptSectionSchema, ShotSchema,
  narrationSeconds, splitDurations,
  type Article, type Beats, type Hooks, type Narrative, type Script, type ScriptSection,
  type Shot, type Storyboard, type StoryboardSection,
} from "../pipeline";
import { z as zod } from "zod";
import { mockOutput } from "./mock";
import { ollamaStructured } from "./ollama";

type Ctx = {
  language: string;
  article: Article;
  narrative?: Narrative;
  beats?: Beats;
  hooks?: Hooks;
  script?: Script;
  instructions?: string;
};

function langLine(language: string) {
  return `Write every field in ${LANGUAGE_NAMES[language] || "English"}.`;
}

function articleBlock(a: Article) {
  const text = a.text.length > 24000 ? a.text.slice(0, 24000) + "\n[...truncated]" : a.text;
  return `<article title="${a.title}">\n${text}\n</article>`;
}

function narrativeBlock(n: Narrative) {
  return `<narrative>\nThesis: ${n.thesis}\nTension: ${n.tension}\nPayoff: ${n.payoff}\nAudience: ${n.audience}\nKey points:\n${n.keyPoints.map((k) => `- ${k}`).join("\n")}\n</narrative>`;
}

function beatsBlock(b: Beats) {
  return `<beats>\n${b.beats.map((x, i) => `${i + 1}. ${x.title} [${x.purpose}, ${x.emotion}]: ${x.summary}`).join("\n")}\n</beats>`;
}

async function structured<S extends z.ZodType>(choice: ModelChoice, schema: S, system: string, prompt: string, step: AiStep | "translate" | "translate-title" | "motion") {
  if (choice.provider === "mock") return schema.parse(mockOutput(step, prompt)) as z.infer<S>;
  if (choice.provider === "ollama") return ollamaStructured(choice.model, schema, system, prompt);
  const { output } = await generateText({
    model: getModel(choice),
    system,
    prompt,
    output: Output.object({ schema }),
    maxRetries: 1,
  });
  return output as z.infer<S>;
}

export type GenResult<T> = { data: T; prompt: string; model: string };

export async function generateNarrative(choice: ModelChoice, ctx: Ctx): Promise<GenResult<Narrative>> {
  const system = `${ctx.instructions || DEFAULT_PROMPTS.narrative}\n${langLine(ctx.language)}`;
  const prompt = articleBlock(ctx.article);
  const data = await structured(choice, NarrativeSchema, system, prompt, "narrative");
  return { data, prompt: system, model: label(choice) };
}

export async function generateBeats(choice: ModelChoice, ctx: Ctx): Promise<GenResult<Beats>> {
  const system = `${ctx.instructions || DEFAULT_PROMPTS.beats}\n${langLine(ctx.language)}`;
  const prompt = `${narrativeBlock(ctx.narrative!)}\n\n${articleBlock(ctx.article)}`;
  const data = await structured(choice, BeatsSchema, system, prompt, "beats");
  return { data, prompt: system, model: label(choice) };
}

const HooksGen = HooksSchema.pick({ hooks: true, bookends: true });

export async function generateHooks(choice: ModelChoice, ctx: Ctx): Promise<GenResult<Hooks>> {
  const system = `${ctx.instructions || DEFAULT_PROMPTS.hooks}\n${langLine(ctx.language)}`;
  const prompt = `${narrativeBlock(ctx.narrative!)}\n\n${beatsBlock(ctx.beats!)}\n\nArticle title: ${ctx.article.title}`;
  const out = await structured(choice, HooksGen, system, prompt, "hooks");
  return { data: { ...out, selectedHook: 0, selectedBookend: 0 }, prompt: system, model: label(choice) };
}

const SectionGen = ScriptSectionSchema.pick({ narration: true, onScreenText: true }).extend({
  onScreenText: zod.string(),
});

/** One call per section: small local models stay focused and each section can be retried on its own. */
export async function generateScript(
  choice: ModelChoice,
  ctx: Ctx,
  onProgress?: (done: number, total: number) => void,
): Promise<GenResult<Script>> {
  const system = `${ctx.instructions || DEFAULT_PROMPTS.script}\n${langLine(ctx.language)}`;
  const hooks = ctx.hooks!;
  const hook = hooks.hooks[hooks.selectedHook] || hooks.hooks[0];
  const bookend = hooks.bookends[hooks.selectedBookend] || hooks.bookends[0];
  const beats = ctx.beats!.beats;

  const plan: { kind: ScriptSection["kind"]; beatTitle: string; brief: string }[] = [
    {
      kind: "bookend-open",
      beatTitle: "Opening bookend",
      brief: `Open the video. Start with this hook: "${hook.text}". Then set up the bookend frame: ${bookend.concept}. Opening: ${bookend.opening}. End by promising what the viewer will understand. 40 to 80 words.`,
    },
    ...beats.map((b) => ({
      kind: "beat" as const,
      beatTitle: b.title,
      brief: `Beat "${b.title}" (${b.purpose}; the viewer should feel ${b.emotion}): ${b.summary}. 60 to 140 words.`,
    })),
    {
      kind: "bookend-close",
      beatTitle: "Closing bookend",
      brief: `Close the video by returning to the bookend frame: ${bookend.concept}. Closing: ${bookend.closing}. Land the payoff: ${ctx.narrative!.payoff}. 40 to 80 words.`,
    },
  ];

  const sections: ScriptSection[] = [];
  const shared = `${narrativeBlock(ctx.narrative!)}\n\n${beatsBlock(ctx.beats!)}\n\n${articleBlock(ctx.article)}`;
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i];
    const prev = sections[i - 1]?.narration;
    const prompt = `${shared}\n\n${prev ? `<previous_section>\n${prev}\n</previous_section>\n\n` : ""}<write_this_section>\nSection ${i + 1} of ${plan.length}. ${p.brief}\n</write_this_section>`;
    const out = await structured(choice, SectionGen, system, prompt, "script");
    sections.push({ kind: p.kind, beatTitle: p.beatTitle, narration: out.narration.trim(), onScreenText: out.onScreenText.trim() });
    onProgress?.(i + 1, plan.length);
  }
  return { data: { sections }, prompt: system, model: label(choice) };
}

const MAX_SHOTS = 4;
// No length limits here: the model's long answers are trimmed by buildSectionShots instead of failing.
const ShotGen = zod.object({ visual: zod.string(), onScreenText: zod.string().default(""), assetType: ShotSchema.shape.assetType });
const SectionShotsGen = zod.object({ shots: zod.array(ShotGen) });

/** A shot built from the script itself, used when the model gives nothing usable for a section. */
function fallbackShot(section: ScriptSection): Omit<Shot, "durationSec"> {
  const first = section.narration.split(/(?<=[.!?])\s+/)[0]?.trim() || section.beatTitle;
  return {
    visual: first.length > 200 ? `${first.slice(0, 197)}...` : first,
    onScreenText: section.onScreenText.slice(0, 200),
    assetType: "b-roll",
    fallback: true,
  };
}

const PROVIDER_NAMES = { ollama: "Ollama", anthropic: "Claude", mock: "Mock" } as const;

/**
 * Turns the model's answer for one section into final shots with durations that add up to `seconds`.
 * Empty answer -> one fallback shot from the script. Long sections get extra flagged shots
 * (continuing the last visual, flagged continuation) so no shot passes 120s.
 */
export function buildSectionShots(
  sec: ScriptSection,
  aiShots: { visual: string; onScreenText: string; assetType: Shot["assetType"] }[],
  seconds: number,
): Shot[] {
  const needed = Math.ceil(seconds / 120);
  let shots: Omit<Shot, "durationSec">[] = aiShots
    .filter((s) => s.visual.trim())
    .slice(0, Math.max(needed, Math.min(MAX_SHOTS, seconds)))
    .map((s) => ({ visual: s.visual.trim().slice(0, 1000), onScreenText: s.onScreenText.trim().slice(0, 200), assetType: s.assetType }));
  if (shots.length === 0) shots = [fallbackShot(sec)];
  while (shots.length < needed) {
    const last = shots[shots.length - 1];
    shots.push({ visual: last.visual, onScreenText: "", assetType: last.assetType, continuation: true });
  }
  const durations = splitDurations(seconds, shots.length);
  return shots.map((s, k) => ({ ...s, durationSec: durations[k] }));
}

/** One call per script section. Durations are set by the system so shots add up to the narration time. */
export async function generateStoryboard(
  choice: ModelChoice,
  ctx: Ctx,
  onProgress?: (done: number, total: number) => void,
): Promise<GenResult<Storyboard>> {
  const system = `${ctx.instructions || DEFAULT_PROMPTS.storyboard}\n${langLine(ctx.language)}`;
  const script = ctx.script!.sections;
  const bookend = ctx.hooks ? (ctx.hooks.bookends[ctx.hooks.selectedBookend] || ctx.hooks.bookends[0]) : undefined;
  const sections: StoryboardSection[] = [];
  for (let i = 0; i < script.length; i++) {
    const sec = script[i];
    const seconds = narrationSeconds(sec.narration);
    const frame = bookend && sec.kind !== "beat" ? `\nBookend frame: ${bookend.concept}` : "";
    const prompt = `Video: ${ctx.article.title}${frame}\n\n<script_section>\nSection ${i + 1} of ${script.length} (${sec.kind}: ${sec.beatTitle}). About ${seconds} seconds of narration.\nNarration: ${sec.narration}\nOn-screen text: ${sec.onScreenText}\n</script_section>`;
    const out = await structured(choice, SectionShotsGen, system, prompt, "storyboard").catch((e) => {
      throw new Error(`${PROVIDER_NAMES[choice.provider]} (${choice.model}) failed: ${e instanceof Error ? e.message : String(e)}`);
    });
    const shots = buildSectionShots(sec, out.shots, seconds);
    sections.push({
      kind: sec.kind,
      beatTitle: sec.beatTitle.slice(0, 200),
      narrationSeconds: seconds,
      shots,
    });
    onProgress?.(i + 1, script.length);
  }
  return { data: { sections }, prompt: system, model: label(choice) };
}

const BriefGen = zod.object({ brief: zod.string(), sketchPrompt: zod.string() }); // required, so models do not skip it

export type BriefResult = { brief: string; sketchPrompt: string };

export type BriefInput = {
  code: string; sectionTitle: string; narration: string; visual: string; onScreenText: string; durationSec: number; assetTypeLabel: string;
};

/** The brief of one shot, written from the shot and the script section it belongs to. */
export async function generateBrief(choice: ModelChoice, ctx: Pick<Ctx, "language" | "instructions"> & { title: string }, shot: BriefInput): Promise<GenResult<BriefResult>> {
  const system = `${ctx.instructions || DEFAULT_PROMPTS.brief}\n${langLine(ctx.language)}\n${SKETCH_PROMPT_RULES}`;
  const prompt = `Video: ${ctx.title}\n\n<script_section>\n${shot.sectionTitle}\nNarration: ${shot.narration}\n</script_section>\n\n<shot>\nShot ${shot.code}, ${shot.durationSec} seconds, asset type: ${shot.assetTypeLabel}.\nWhat we see: ${shot.visual}\nOn-screen text: ${shot.onScreenText || "none"}\n</shot>`;
  const out = await structured(choice, BriefGen, system, prompt, "brief").catch((e) => {
    throw new Error(`${PROVIDER_NAMES[choice.provider]} (${choice.model}) failed to write the brief: ${e instanceof Error ? e.message : String(e)}`);
  });
  const brief = out.brief.trim().slice(0, 4000);
  if (!brief) throw new Error(`${PROVIDER_NAMES[choice.provider]} (${choice.model}) returned an empty brief.`);
  // an empty draft falls back to the shot's own short description
  const sketchPrompt = (out.sketchPrompt.trim() || shot.visual).replace(/\s+/g, " ").slice(0, 1000);
  return { data: { brief, sketchPrompt }, prompt: system, model: label(choice) };
}

const MotionGen = zod.object({ motionPrompt: zod.string() });

/** 007 R2: the motion prompt of one shot for the video model, from the shot and its script line (English). */
export async function generateMotionPrompt(choice: ModelChoice, title: string, shot: BriefInput & { brief: string }): Promise<GenResult<{ motionPrompt: string }>> {
  const prompt = `Video: ${title}\n\n<script_section>\n${shot.sectionTitle}\nNarration: ${shot.narration}\n</script_section>\n\n<shot>\nShot ${shot.code}, ${shot.durationSec} seconds.\nWhat we see: ${shot.visual}\nBrief: ${shot.brief || "none"}\n</shot>`;
  const out = await structured(choice, MotionGen, MOTION_PROMPT_RULES, prompt, "motion").catch((e) => {
    throw new Error(`${PROVIDER_NAMES[choice.provider]} (${choice.model}) failed to write the motion prompt: ${e instanceof Error ? e.message : String(e)}`);
  });
  const motionPrompt = out.motionPrompt.replace(/\s+/g, " ").trim().slice(0, 600);
  if (!motionPrompt) throw new Error(`${PROVIDER_NAMES[choice.provider]} (${choice.model}) returned an empty motion prompt.`);
  return { data: { motionPrompt }, prompt: MOTION_PROMPT_RULES, model: label(choice) };
}

export type TranslateSectionInput = { beatTitle: string; narration: string; onScreenText: string; shotTexts: string[] };
export type TranslatedSection = TranslateSectionInput;
const TranslateGen = zod.object({ beatTitle: zod.string(), narration: zod.string(), onScreenText: zod.string(), shotTexts: zod.array(zod.string()) });

/**
 * 004 R4, R11: one section's translation. An empty narration is an error (named by section number only, F65: the message is
 * logged); shot texts that come back in another count keep their English text (sameCount false).
 */
export async function translateSection(choice: ModelChoice, src: TranslateSectionInput, index: number, total: number) {
  const prompt = `Section ${index + 1} of ${total}.\n<source>${JSON.stringify(src)}</source>`;
  const out = await structured(choice, TranslateGen, TRANSLATE_PROMPT, prompt, "translate").catch((e) => {
    throw new Error(`${PROVIDER_NAMES[choice.provider]} (${choice.model}) failed to translate section ${index + 1}: ${e instanceof Error ? e.message : String(e)}`);
  });
  const narration = out.narration.trim();
  if (!narration) throw new Error(`${PROVIDER_NAMES[choice.provider]} (${choice.model}) returned no translation for section ${index + 1}: nothing was changed. Try again.`);
  const sameCount = out.shotTexts.length === src.shotTexts.length;
  const section: TranslatedSection = {
    beatTitle: (out.beatTitle.trim() || src.beatTitle).slice(0, 200),
    narration,
    onScreenText: src.onScreenText ? out.onScreenText.trim().slice(0, 200) : "",
    shotTexts: src.shotTexts.map((t, k) => (!t ? "" : sameCount ? (out.shotTexts[k].trim() || t).slice(0, 200) : t)),
  };
  return { section, keptEnglish: sameCount ? 0 : src.shotTexts.filter(Boolean).length, model: label(choice) };
}

/** 004 R2, R4: one call per section (small local models stay focused), then the title. Any failed section fails it all. */
export async function translateVideo(
  choice: ModelChoice,
  input: { title: string; sections: TranslateSectionInput[] },
): Promise<GenResult<{ title: string; sections: TranslatedSection[]; keptEnglish: number }>> {
  const sections: TranslatedSection[] = [];
  let keptEnglish = 0;
  for (const [i, src] of input.sections.entries()) {
    const r = await translateSection(choice, src, i, input.sections.length);
    sections.push(r.section);
    keptEnglish += r.keptEnglish;
  }
  const t = await structured(choice, zod.object({ title: zod.string() }), TRANSLATE_TITLE_PROMPT, `<title>${input.title}</title>`, "translate-title")
    .catch(() => ({ title: "" })); // a title is easy to fix by hand: never fail the whole translation for it
  const title = (t.title.trim().replace(/^["']|["']$/g, "") || `${input.title} (ES)`).slice(0, 300);
  console.log("[translateVideo] %d sections translated, %d shot texts kept in English", sections.length, keptEnglish);
  return { data: { title, sections, keptEnglish }, prompt: TRANSLATE_PROMPT, model: label(choice) };
}

function label(c: ModelChoice) {
  return `${c.provider}:${c.model}`;
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : (Review F42: sketchPrompt required in the schema; brief language vs English prompt made explicit.) generateBrief also drafts the shot's sketch prompt (short, English, one subject, no colour or text).
// Impact     : Returns { brief, sketchPrompt } instead of a string; callers in src/lib/assets/index.ts updated.
//              004 R11: translateSection (one section, also used by Retranslate); translateVideo runs it for every section.
//              004: translateVideo translates an approved script (sections, shot on-screen texts, title) into Mexican Spanish.
//              007 (2026-12-24): generateMotionPrompt drafts the AI motion prompt of a shot (English, for Wan 2.2).
