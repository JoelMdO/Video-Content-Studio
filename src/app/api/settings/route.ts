import { connection } from "next/server";
import { z } from "zod";
import { getSettings, saveSettings } from "@/lib/settings";
import { DEFAULT_PROMPTS } from "@/lib/ai/prompts";
import { errorResponse } from "../_util";

export async function GET() {
  await connection();
  return Response.json({ settings: getSettings(), defaults: DEFAULT_PROMPTS, hasClaudeKey: Boolean(process.env.ANTHROPIC_API_KEY) });
}

const Choice = z.object({ provider: z.enum(["ollama", "anthropic", "mock"]), model: z.string().min(1) });
const Body = z.object({
  models: z.object({ narrative: Choice, beats: Choice, hooks: Choice, script: Choice, storyboard: Choice, brief: Choice.optional() }),
  prompts: z.record(z.string(), z.string()),
});

export async function PUT(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const prompts = Object.fromEntries(Object.entries(body.prompts).filter(([, v]) => v.trim()));
    const { brief, ...rest } = body.models;
    const models = { ...rest, brief: brief ?? getSettings().models.brief };
    saveSettings({ models, prompts });
    return Response.json({ settings: getSettings() });
  } catch (e) {
    return errorResponse(e);
  }
}
