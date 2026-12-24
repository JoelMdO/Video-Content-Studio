import { z } from "zod";
import { TEMPLATE_NAMES } from "../remotion/templates";
import { MOTION_INTENSITIES, MOTION_PRESETS } from "../remotion/motion";

export const ArticleSchema = z.object({
  title: z.string(),
  byline: z.string().optional().default(""),
  excerpt: z.string().optional().default(""),
  text: z.string(),
  images: z.array(z.object({ src: z.string(), alt: z.string().optional().default("") })).default([]),
});
export type Article = z.infer<typeof ArticleSchema>;

export const NarrativeSchema = z.object({
  thesis: z.string().describe("The one idea the video must leave in the viewer's head, one sentence"),
  tension: z.string().describe("The problem, question or misconception that creates curiosity"),
  payoff: z.string().describe("What the viewer understands or gains at the end"),
  audience: z.string().describe("Who this video is for and what they already know"),
  keyPoints: z.array(z.string()).describe("3 to 6 key points from the article, in story order"),
});
export type Narrative = z.infer<typeof NarrativeSchema>;

export const BeatSchema = z.object({
  title: z.string().describe("Short beat name"),
  purpose: z.string().describe("What this beat does in the story: setup, complication, reveal, example, turn, resolution..."),
  summary: z.string().describe("What is said or shown in this beat, 1 to 3 sentences"),
  emotion: z.string().describe("The feeling the viewer should have, one or two words"),
});
export const BeatsSchema = z.object({ beats: z.array(BeatSchema) });
export type Beat = z.infer<typeof BeatSchema>;
export type Beats = z.infer<typeof BeatsSchema>;

export const HookSchema = z.object({
  style: z.string().describe("Hook type: question, bold claim, surprising fact, scenario, contrast"),
  text: z.string().describe("The exact opening line(s), max 2 sentences"),
});
export const BookendSchema = z.object({
  concept: z.string().describe("The frame: one image, scene or question that opens and closes the video"),
  opening: z.string().describe("How the video opens on the frame (visual + narration idea)"),
  closing: z.string().describe("How the video returns to the same frame at the end, now seen with new meaning"),
});
export const HooksSchema = z.object({
  hooks: z.array(HookSchema),
  bookends: z.array(BookendSchema),
  selectedHook: z.number().int().default(0),
  selectedBookend: z.number().int().default(0),
});
export type Hook = z.infer<typeof HookSchema>;
export type Bookend = z.infer<typeof BookendSchema>;
export type Hooks = z.infer<typeof HooksSchema>;

export const ScriptSectionSchema = z.object({
  kind: z.enum(["bookend-open", "beat", "bookend-close"]),
  beatTitle: z.string(),
  narration: z.string(),
  onScreenText: z.string().default(""),
});
export const ScriptSchema = z.object({ sections: z.array(ScriptSectionSchema) });
export type ScriptSection = z.infer<typeof ScriptSectionSchema>;
export type Script = z.infer<typeof ScriptSchema>;

export const ASSET_TYPES = [
  "generated-image", "stock", "b-roll", "screen-capture", "talking-head", "3d", "design", "animated-template",
] as const;
export type AssetType = (typeof ASSET_TYPES)[number];
export const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  "generated-image": "Generated image",
  stock: "Stock",
  "b-roll": "B-roll",
  "screen-capture": "Screen capture",
  "talking-head": "Talking head",
  "3d": "3D (Blender)",
  design: "Design (Figma)",
  "animated-template": "Animated template",
};

export const ShotSchema = z.object({
  visual: z.string().max(1000).describe("What we see on screen, one or two sentences"),
  onScreenText: z.string().max(200).default("").describe("Text shown on screen, max 8 words, or an empty string"),
  durationSec: z.number().min(1).max(120).describe("How long the shot lasts, in seconds"),
  assetType: z.enum(ASSET_TYPES).describe("The kind of asset needed for this shot"),
  continuation: z.boolean().optional().describe("Set by the system on a shot that continues the previous one so no shot runs over 120 s"),
  fallback: z.boolean().optional().describe("Set by the system when the shot was built without the model"),
});
export const StoryboardSectionSchema = z.object({
  kind: z.enum(["bookend-open", "beat", "bookend-close"]),
  beatTitle: z.string().max(200),
  narrationSeconds: z.number().min(0),
  shots: z.array(ShotSchema).max(20),
});
export const StoryboardSchema = z.object({ sections: z.array(StoryboardSectionSchema).max(60) });
export type Shot = z.infer<typeof ShotSchema>;
export type StoryboardSection = z.infer<typeof StoryboardSectionSchema>;
export type Storyboard = z.infer<typeof StoryboardSchema>;

/** The visual asset of every shot, built from the approved storyboard. */
export const TemplateSchema = z.object({ name: z.enum(TEMPLATE_NAMES), fields: z.record(z.string(), z.string().max(500)) });
export const AssetShotSchema = z.object({
  code: z.string().regex(/^S\d{2}-\d{2}$/),
  sectionIndex: z.number().int().min(0),
  shotIndex: z.number().int().min(0),
  sectionTitle: z.string().default(""),
  visual: z.string().default(""),
  onScreenText: z.string().default(""),
  durationSec: z.number().default(1),
  assetType: z.enum(ASSET_TYPES),
  brief: z.string().max(4000).default(""),
  sketchPrompt: z.string().max(1000).default(""), // what ComfyUI draws: AI draft, edited by Joel (English, short)
  sketchPromptEdited: z.boolean().default(false), // Joel saved his own prompt: Generate asks before replacing it
  sketchId: z.string().optional(),
  finalId: z.string().optional(),
  finalLinkedAt: z.number().optional(), // when the final was linked: the drop file's modified time, or the upload time; only a newer drop file replaces it
  renderId: z.string().optional(),
  template: TemplateSchema.optional(),
});
export const AssetsSchema = z.object({ shots: z.array(AssetShotSchema).max(1200) });

/** One sentence of a section's narration and its generated take (an audio media id). */
export const VoiceSentenceSchema = z.object({
  text: z.string().max(2000),
  takeId: z.string().optional(),
  durationSec: z.number().min(0).optional(),
});
/**
 * Voiceover of one script section: generated sentence takes, or Joel's uploaded recording (which wins).
 * audioId is the section file the takes (or the upload) were mixed into; durationSec its length.
 */
export const VoiceSectionSchema = z.object({
  index: z.number().int().min(0),
  title: z.string().default(""),
  sentences: z.array(VoiceSentenceSchema).max(400),
  uploadId: z.string().optional(),
  audioId: z.string().optional(),
  durationSec: z.number().min(0).optional(),
});
export const VoiceoverSchema = z.object({
  gapSec: z.number().min(0).max(3).default(0.3),
  /** 004 R7: whose language's voice reference the takes are cloned from; the project's language when unset. */
  referenceLang: z.enum(["en", "es"]).optional(),
  sections: z.array(VoiceSectionSchema).max(200),
  /** Shot code -> length in seconds, fitted to the section audio when the voiceover is approved. */
  fitted: z.record(z.string(), z.number()).default({}),
});
export type VoiceSentence = z.infer<typeof VoiceSentenceSchema>;
export type VoiceSection = z.infer<typeof VoiceSectionSchema>;
export type Voiceover = z.infer<typeof VoiceoverSchema>;

/**
 * 006 Animate: the camera move of one still shot. stillId is the still it was set up for; depthId the depth map made
 * from depthFor; clipId the rendered clip and clipKey what it was rendered from (still, frames, move), so a change shows.
 */
export const AnimateShotSchema = z.object({
  code: z.string().regex(/^S\d{2}-\d{2}$/),
  stillId: z.string(),
  preset: z.enum(MOTION_PRESETS).default("none"),
  intensity: z.enum(MOTION_INTENSITIES).default("subtle"),
  focus: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).default({ x: 0.5, y: 0.5 }),
  depthId: z.string().optional(),
  depthFor: z.string().optional(),
  clipId: z.string().optional(),
  clipKey: z.string().optional(),
  /** 007 AI motion: what should move (English, for the video model), whether Joel edited it, and the take's seed. */
  motionPrompt: z.string().max(600).default(""),
  promptEdited: z.boolean().default(false),
  seed: z.number().int().min(0).max(2 ** 31 - 1).optional(),
  /** 007 R12: the browser preview (H.264) of an AI motion clip. */
  previewId: z.string().optional(),
});
export const AnimateSchema = z.object({
  shots: z.array(AnimateShotSchema).max(1200),
  /** Shots whose visual already moves (a video final or a template clip): listed, never animated. */
  moving: z.array(z.string()).max(1200).default([]),
});
export type AnimateShot = z.infer<typeof AnimateShotSchema>;
export type Animate = z.infer<typeof AnimateSchema>;

/** Every package exported for DaVinci Resolve, newest last. */
export const ExportSchema = z.object({
  exports: z.array(z.object({ at: z.number(), folder: z.string(), report: z.array(z.string()).default([]) })).max(500),
});
export type Exports = z.infer<typeof ExportSchema>;
export type AssetShot = z.infer<typeof AssetShotSchema>;
export type Assets = z.infer<typeof AssetsSchema>;

/** Code of a shot: section and shot number, 1-based, two digits each (S03-02). */
export function shotCode(sectionIndex: number, shotIndex: number) {
  const two = (n: number) => String(n + 1).padStart(2, "0");
  return `S${two(sectionIndex)}-${two(shotIndex)}`;
}

/** The shot code a file name starts with (S03-02-title.png -> S03-02), upper-cased, or null. */
export function codeFromFileName(name: string) {
  const m = /^S\d{2}-\d{2}/i.exec(name);
  return m ? m[0].toUpperCase() : null;
}

export type StepKey = "article" | "narrative" | "beats" | "hooks" | "script" | "storyboard" | "assets" | "voiceover" | "animate" | "export";

export const PHASE1_STEPS: { key: StepKey; label: string; description: string; ai: boolean }[] = [
  { key: "article", label: "Article", description: "Import and clean the blog article", ai: false },
  { key: "narrative", label: "Core narrative", description: "Thesis, tension, payoff and key points", ai: true },
  { key: "beats", label: "Beat map", description: "The story structure, beat by beat", ai: true },
  { key: "hooks", label: "Hook & bookend", description: "Pick the opening line and the bookend frame", ai: true },
  { key: "script", label: "Script", description: "Storytelling script, bookend to bookend", ai: true },
];

export const PHASE2_STEPS: { key: StepKey; label: string; description: string; ai: boolean }[] = [
  { key: "storyboard", label: "Storyboard", description: "Shots for every script section: visual, on-screen text, duration, asset type", ai: true },
];

export const PHASE3_STEPS: { key: StepKey; label: string; description: string; ai: boolean }[] = [
  { key: "assets", label: "Visual assets", description: "A brief, a sketch and the final visual for every shot", ai: false },
];

export const PHASE4_STEPS: { key: StepKey; label: string; description: string; ai: boolean }[] = [
  { key: "voiceover", label: "Voiceover", description: "The script spoken in your cloned voice, sentence by sentence, or your own recording", ai: false },
  { key: "animate", label: "Animate", description: "Camera moves for still shots: push in, pan, parallax and more, rendered as clips", ai: false },
  { key: "export", label: "DaVinci package", description: "Named media, voiceover, SRT captions and an FCPXML timeline for DaVinci Resolve", ai: false },
];

/** All steps in pipeline order. */
export const ALL_STEPS = [...PHASE1_STEPS, ...PHASE2_STEPS, ...PHASE3_STEPS, ...PHASE4_STEPS];

export const LATER_PHASES = [
  { label: "Phase 4b: Publishing extras", items: ["Thumbnail", "Title & description", "Music", "Template library"] },
];

export const STEP_SCHEMAS = {
  article: ArticleSchema,
  narrative: NarrativeSchema,
  beats: BeatsSchema,
  hooks: HooksSchema,
  script: ScriptSchema,
  storyboard: StoryboardSchema,
  assets: AssetsSchema,
  voiceover: VoiceoverSchema,
  animate: AnimateSchema,
  export: ExportSchema,
} as const;

export function previousStep(step: StepKey): StepKey | null {
  const i = ALL_STEPS.findIndex((s) => s.key === step);
  return i > 0 ? ALL_STEPS[i - 1].key : null;
}

export function wordCount(text: string) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}
export const WORDS_PER_MINUTE = 150;

/** Narration time of a text at the speaking pace, in whole seconds (min 1). */
export function narrationSeconds(text: string) {
  return Math.max(1, Math.round((wordCount(text) / WORDS_PER_MINUTE) * 60));
}

/**
 * Split a section's narration time over `count` shots in whole seconds, each at least 1.
 * The parts add up to `total` (the extra seconds go to the first shots). If total < count the
 * minimum of 1s per shot wins. Throws if the total cannot fit under the 120s cap per shot.
 */
export function splitDurations(total: number, count: number): number[] {
  if (count <= 0) return [];
  if (total > 120 * count) throw new Error(`${total}s cannot be split into ${count} shots of at most 120s.`);
  const whole = Math.max(count, Math.round(total));
  const base = Math.floor(whole / count);
  const extra = whole - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

/** Codes of the shots that have neither a final file nor a rendered clip yet. */
export function missingCodes(assets: Assets) {
  return assets.shots.filter((s) => !s.finalId && !s.renderId).map((s) => s.code);
}

/**
 * One asset slot per shot of the storyboard. Work already done on a slot (brief, sketch, final,
 * render, template) is kept when the shot has the same code and the same visual as before.
 */
export function buildAssets(board: Storyboard, previous?: Assets): Assets {
  const before = new Map((previous?.shots ?? []).map((s) => [s.code, s]));
  const shots: AssetShot[] = [];
  board.sections.forEach((sec, i) => {
    sec.shots.forEach((shot, k) => {
      const code = shotCode(i, k);
      const old = before.get(code);
      const keep = old && old.visual === shot.visual ? old : undefined;
      shots.push({
        code, sectionIndex: i, shotIndex: k, sectionTitle: sec.beatTitle, visual: shot.visual,
        onScreenText: shot.onScreenText, durationSec: shot.durationSec, assetType: shot.assetType,
        brief: keep?.brief ?? "", sketchPrompt: keep?.sketchPrompt ?? "", sketchPromptEdited: keep?.sketchPromptEdited ?? false, sketchId: keep?.sketchId, finalId: keep?.finalId, finalLinkedAt: keep?.finalLinkedAt, renderId: keep?.renderId, template: keep?.template,
      });
    });
  });
  return { shots };
}

/** True when the assets list the same shots (codes and visuals) as the storyboard, so no slot is missing, extra or for another visual. */
export function assetsMatchBoard(assets: Assets, board: Storyboard) {
  const want = buildAssets(board).shots;
  return want.length === assets.shots.length && want.every((w, i) => {
    const a = assets.shots[i];
    return w.code === a.code && w.visual === a.visual && w.sectionTitle === a.sectionTitle && w.onScreenText === a.onScreenText && w.durationSec === a.durationSec && w.assetType === a.assetType;
  });
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Shots get a sketch prompt (AI draft, editable) that the sketch is drawn from, instead of the long brief;
//              sketchPromptEdited marks Joel's own prompt (Generate asks before replacing it).
//              Phase 4a: voiceover and export (DaVinci package) steps with their schemas; Phase 4b extras listed as "soon".
// Impact     : AssetShotSchema.sketchPrompt defaults to "": existing assets JSON parses unchanged.
//              StepKey, ALL_STEPS and STEP_SCHEMAS gain "voiceover" and "export" after "assets". Earlier steps unchanged.
//              006 (2026-12-24): "animate" step between voiceover and export (AnimateSchema: one camera move per still shot).
//              007 (2026-12-24): AnimateShotSchema gains motionPrompt, promptEdited, seed and previewId (AI motion); old rows parse unchanged.
