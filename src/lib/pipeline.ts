import { z } from "zod";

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

export type StepKey = "article" | "narrative" | "beats" | "hooks" | "script";

export const PHASE1_STEPS: { key: StepKey; label: string; description: string; ai: boolean }[] = [
  { key: "article", label: "Article", description: "Import and clean the blog article", ai: false },
  { key: "narrative", label: "Core narrative", description: "Thesis, tension, payoff and key points", ai: true },
  { key: "beats", label: "Beat map", description: "The story structure, beat by beat", ai: true },
  { key: "hooks", label: "Hook & bookend", description: "Pick the opening line and the bookend frame", ai: true },
  { key: "script", label: "Script", description: "Storytelling script, bookend to bookend", ai: true },
];

export const LATER_PHASES = [
  { label: "Phase 2: Visual planning", items: ["Storyboard"] },
  { label: "Phase 3: Production & assets", items: ["Voiceover", "Asset slots"] },
  { label: "Phase 4: Post-production", items: ["Captions", "DaVinci package"] },
];

export const STEP_SCHEMAS = {
  article: ArticleSchema,
  narrative: NarrativeSchema,
  beats: BeatsSchema,
  hooks: HooksSchema,
  script: ScriptSchema,
} as const;

export function previousStep(step: StepKey): StepKey | null {
  const i = PHASE1_STEPS.findIndex((s) => s.key === step);
  return i > 0 ? PHASE1_STEPS[i - 1].key : null;
}

export function wordCount(text: string) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}
export const WORDS_PER_MINUTE = 150;
