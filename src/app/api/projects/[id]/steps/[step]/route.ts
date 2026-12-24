import { connection } from "next/server";
import { z } from "zod";
import { getProject, getStepHistory, getSteps, runStep, saveStep, setStepStatus } from "@/lib/projects";
import { approveSpanishScript } from "@/lib/translate";
import type { StepKey } from "@/lib/pipeline";
import type { PipelineAiStep } from "@/lib/settings";
import { errorResponse } from "../../../../_util";

const StepParam = z.enum(["article", "narrative", "beats", "hooks", "script", "storyboard", "assets", "voiceover", "animate", "export"]);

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
    if ((step === "voiceover" || step === "animate" || step === "export") && (body.action === "generate" || body.action === "save")) {
      throw new Error("The voiceover, Animate and the package are changed from their own boards, not here.");
    }
    let note = "";
    if (body.action === "generate") {
      if (step === "article") throw new Error("The article step is imported, not generated.");
      await runStep(id, step as PipelineAiStep);
    } else if (body.action === "save") {
      saveStep(id, step, body.data, "edit");
    } else if (body.action === "approve") {
      // R5, R6: a Spanish version's script keeps the English sections and brings in the storyboard and visual assets
      if (step === "script" && getProject(id)?.sourceProjectId) note = approveSpanishScript(id);
      else setStepStatus(id, step, "approved");
    } else {
      setStepStatus(id, step, "draft");
    }
    return Response.json({ steps: getSteps(id), ...(note ? { note } : {}) });
  } catch (e) {
    return errorResponse(e);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a: voiceover and export steps (approve and reopen here; their content changes on their own boards).
// Impact     : StepParam accepts "voiceover" and "export"; generate and save are refused for them.
//              004 R5, R6: approving a Spanish version's script goes through approveSpanishScript (one transaction); a note
//              comes back when the English on-screen texts were kept.
//              006 (2026-12-24): "animate" is approved and reopened here; its moves change on the Animate board only.
