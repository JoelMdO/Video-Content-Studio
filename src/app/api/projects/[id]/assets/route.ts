import { z } from "zod";
import { getProject, getSteps, setStepStatus } from "@/lib/projects";
import { missingCodes, type Assets } from "@/lib/pipeline";
import { generateSlot, makeSketch, requireAssets, startAssets, writeBrief } from "@/lib/assets";
import { errorResponse } from "../../../_util";

const Code = z.string().regex(/^S\d{2}-\d{2}$/);
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("brief"), code: Code }),
  z.object({ action: z.literal("sketch"), code: Code }),
  z.object({ action: z.literal("generate"), code: Code }),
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
    else if (body.action === "sketch") await makeSketch(id, body.code);
    else if (body.action === "generate") await generateSlot(id, body.code);
    else if (body.action === "approve") setStepStatus(id, "assets", "approved");
    else setStepStatus(id, "assets", "draft");
    return Response.json(view(id));
  } catch (e) {
    return errorResponse(e);
  }
}

/** The state after an action: all steps and the checklist of shots that still have no final visual. */
function view(id: string) {
  const assets = requireAssets(id).data as Assets;
  return { steps: getSteps(id), checklist: missingCodes(assets) };
}
