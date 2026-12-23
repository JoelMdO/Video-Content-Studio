import { z } from "zod";
import { getProject, setStepStatus } from "@/lib/projects";
import { TemplateSchema } from "@/lib/pipeline";
import { EditsSchema, assetsView, editShots, generateSlot, makeSketch, renderTemplate, scanDrop, startAssets, writeBrief } from "@/lib/assets";
import { errorResponse } from "../../../_util";

const Code = z.string().regex(/^S\d{2}-\d{2}$/);
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("brief"), code: Code }),
  z.object({ action: z.literal("sketch"), code: Code }),
  z.object({ action: z.literal("generate"), code: Code }),
  z.object({ action: z.literal("render"), code: Code, template: TemplateSchema }),
  z.object({ action: z.literal("scan") }),
  z.object({ action: z.literal("save"), edits: EditsSchema }),
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("unapprove") }),
]);

export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/assets">) {
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    const body = Action.parse(await req.json());
    if (body.action === "start") startAssets(id);
    else if (body.action === "brief") await writeBrief(id, body.code);
    else if (body.action === "sketch") await makeSketch(id, body.code, req.signal);
    else if (body.action === "render") await renderTemplate(id, body.code, body.template);
    else if (body.action === "scan") scanDrop(id);
    else if (body.action === "save") editShots(id, body.edits);
    else if (body.action === "generate") await generateSlot(id, body.code, req.signal); // Stop in the board drops the request: the ComfyUI job is cancelled
    else if (body.action === "approve") setStepStatus(id, "assets", "approved");
    else setStepStatus(id, "assets", "draft");
    return Response.json(assetsView(id));
  } catch (e) {
    return errorResponse(e);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Pass the request's abort signal to sketch and generate so a dropped request cancels its ComfyUI job.
// Impact     : No change to the actions or their responses.
