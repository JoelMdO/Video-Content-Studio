import { connection } from "next/server";
import { z } from "zod";
import { getProject, setStepStatus } from "@/lib/projects";
import { clearUpload, generateSection, referenceInUse, retakeSentence, setReferenceLang, startVoiceover, voiceoverView } from "@/lib/voice/voiceover";
import { errorResponse } from "../../../_util";

const Index = z.number().int().min(0).max(199);
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("generate"), section: Index, redo: z.boolean().optional() }),
  z.object({ action: z.literal("retake"), section: Index, sentence: z.number().int().min(0).max(399) }),
  z.object({ action: z.literal("clear-upload"), section: Index }),
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("unapprove") }),
  z.object({ action: z.literal("reference"), lang: z.enum(["en", "es"]) }),
]);

/** R7: which voice reference the next takes will use. */
export async function GET(_req: Request, ctx: RouteContext<"/api/projects/[id]/voiceover">) {
  await connection();
  const { id } = await ctx.params;
  if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
  return Response.json({ reference: referenceInUse(id) });
}

export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/voiceover">) {
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    const body = Action.parse(await req.json());
    if (body.action === "start") startVoiceover(id);
    else if (body.action === "generate") await generateSection(id, body.section, { redo: body.redo, signal: req.signal });
    else if (body.action === "retake") await retakeSentence(id, body.section, body.sentence, req.signal);
    else if (body.action === "clear-upload") await clearUpload(id, body.section);
    else if (body.action === "reference") setReferenceLang(id, body.lang);
    else if (body.action === "approve") setStepStatus(id, "voiceover", "approved");
    else setStepStatus(id, "voiceover", "draft");
    return Response.json({ ...voiceoverView(id), reference: referenceInUse(id) });
  } catch (e) {
    return errorResponse(e);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a voiceover actions (R3, R4, R7, R8).
// Impact     : New route; a dropped request cancels the take being spoken.
//              004 R7: action "reference" picks the voice reference language; GET and every answer carry the reference in use.
