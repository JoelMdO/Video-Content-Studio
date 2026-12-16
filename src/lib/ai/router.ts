import { createAnthropic } from "@ai-sdk/anthropic";
import { OLLAMA_BASE_URL } from "../config";
import type { ModelChoice } from "../settings";

export function getModel(choice: ModelChoice) {
  if (choice.provider === "anthropic") {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error("ANTHROPIC_API_KEY is not set. Add it to .env.local or switch this step to Ollama in Settings.");
    }
    return createAnthropic({ apiKey: process.env.ANTHROPIC_API_KEY })(choice.model);
  }
  throw new Error(`Provider ${choice.provider} is handled outside the AI SDK.`);
}

export async function checkOllama(model: string) {
  try {
    const res = await fetch(`${OLLAMA_BASE_URL.replace(/\/$/, "")}/api/tags`, { cache: "no-store" });
    if (!res.ok) return { running: false, hasModel: false, models: [] as string[] };
    const data = (await res.json()) as { models?: { name: string }[] };
    const models = (data.models || []).map((m) => m.name);
    return { running: true, hasModel: models.some((m) => m === model || m === `${model}:latest`), models };
  } catch {
    return { running: false, hasModel: false, models: [] as string[] };
  }
}
