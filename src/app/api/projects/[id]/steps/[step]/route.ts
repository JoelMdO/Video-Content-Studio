import { connection } from "next/server";
import { z } from "zod";
import { getStepHistory, getSteps, runStep, saveStep, setStepStatus } from "@/lib/projects";
import type { StepKey } from "@/lib/pipeline";
import type { PipelineAiStep } from "@/lib/settings";
import { errorResponse } from "../../../../_util";

const StepParam = z.enum(["article", "narrative", "beats", "hooks", "script", "storyboard", "assets"]);

/** History of a step, newest first. */
export async function GET(_req: Request, ctx: RouteContext<"/api/projects/[id]/steps/[step]">) {
  await connection();
  const { id, step } = await ctx.params;
  return Response.json({ history: getStepHistory(id, StepParam.parse(step)) });
}

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("generate") }),
  z.object({ action: z.literal("save"), data: z.unknown() }),
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("unapprove") }),
]);

export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/steps/[step]">) {
  try {
    const { id, step: raw } = await ctx.params;
    const step = StepParam.parse(raw) as StepKey;
    const body = Action.parse(await req.json());
    if (step === "assets" && (body.action === "generate" || body.action === "save")) {
      throw new Error("Visual assets are changed from the assets board, not here.");
    }
    if (body.action === "generate") {
      if (step === "article") throw new Error("The article step is imported, not generated.");
      await runStep(id, step as PipelineAiStep);
    } else if (body.action === "save") {
      saveStep(id, step, body.data, "edit");
    } else if (body.action === "approve") {
      setStepStatus(id, step, "approved");
    } else {
      setStepStatus(id, step, "draft");
    }
    return Response.json({ steps: getSteps(id) });
  } catch (e) {
    return errorResponse(e);
  }
}
