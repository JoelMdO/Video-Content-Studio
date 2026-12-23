import { eq } from "drizzle-orm";
import { db, schema } from "./db";
import { DEFAULT_CLAUDE_MODEL, DEFAULT_LOCAL_MODEL } from "./config";

export type Provider = "ollama" | "anthropic" | "mock";
export type ModelChoice = { provider: Provider; model: string };
/** Steps that call a model. "brief" writes the brief of one shot in the assets step. */
export type PipelineAiStep = "narrative" | "beats" | "hooks" | "script" | "storyboard";
export type AiStep = PipelineAiStep | "brief";

export type Settings = {
  models: Record<AiStep, ModelChoice>;
  prompts: Partial<Record<AiStep, string>>; // overrides of the default instructions
};

export function defaultSettings(): Settings {
  const local: ModelChoice = {
    provider: process.env.AI_PROVIDER === "mock" ? "mock" : "ollama",
    model: DEFAULT_LOCAL_MODEL,
  };
  return {
    models: { narrative: local, beats: local, hooks: local, script: local, storyboard: local, brief: local },
    prompts: {},
  };
}

export function getSettings(): Settings {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, "app")).get();
  const base = defaultSettings();
  if (!row) return base;
  const saved = JSON.parse(row.value) as Partial<Settings>;
  return {
    models: { ...base.models, ...(saved.models || {}) },
    prompts: { ...(saved.prompts || {}) },
  };
}

export function saveSettings(s: Settings) {
  const value = JSON.stringify(s);
  db.insert(schema.settings)
    .values({ key: "app", value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
    .run();
}

export const CLAUDE_DEFAULT = DEFAULT_CLAUDE_MODEL;
