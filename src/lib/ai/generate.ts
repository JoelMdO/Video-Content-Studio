import { generateText, Output } from "ai";
import type { z } from "zod";
import { getModel } from "./router";
import { DEFAULT_PROMPTS, LANGUAGE_NAMES } from "./prompts";
import type { ModelChoice, AiStep } from "../settings";
import {
  BeatsSchema, HooksSchema, NarrativeSchema, ScriptSectionSchema,
  type Article, type Beats, type Hooks, type Narrative, type Script, type ScriptSection,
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

async function structured<S extends z.ZodType>(choice: ModelChoice, schema: S, system: string, prompt: string, step: AiStep) {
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

function label(c: ModelChoice) {
  return `${c.provider}:${c.model}`;
}
