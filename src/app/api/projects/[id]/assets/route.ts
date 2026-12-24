import { z } from "zod";
import { getProject, setStepStatus } from "@/lib/projects";
import { TemplateSchema } from "@/lib/pipeline";
import { CONFIRM_SKETCH_FINAL, EditsSchema, assetsView, removeSketchFinal, sketchAsFinal, sketchesAsFinals, editShots, generateSlot, makeSketch, renderTemplate, scanDrop, startAssets, writeBrief, writeSketchPrompt } from "@/lib/assets";
import { errorResponse, fromStudioOnThisMac } from "../../../_util";

const Code = z.string().regex(/^S\d{2}-\d{2}$/);
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("brief"), code: Code }),
  z.object({ action: z.literal("sketch"), code: Code }),
  z.object({ action: z.literal("prompt"), code: Code }),
  z.object({ action: z.literal("generate"), code: Code }),
  z.object({ action: z.literal("render"), code: Code, template: TemplateSchema }),
  z.object({ action: z.literal("scan") }),
  z.object({ action: z.literal("save"), edits: EditsSchema }),
  z.object({ action: z.literal("sketch-final"), code: Code, replace: z.boolean().default(false) }),
  z.object({ action: z.literal("sketch-finals") }),
  z.object({ action: z.literal("sketch-final-undo"), code: Code }),
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("unapprove") }),
]);

export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/assets">) {
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    const body = Action.parse(await req.json());
    // replacing finals and running ffmpeg for every shot: only from the studio page on this Mac (review F110)
    if ((body.action === "sketch-final" || body.action === "sketch-finals" || body.action === "sketch-final-undo") && !fromStudioOnThisMac(req)) {
      return Response.json({ error: "Refused: use the studio opened on this Mac (http://localhost)." }, { status: 403 });
    }
    if (body.action === "start") startAssets(id);
    else if (body.action === "brief") await writeBrief(id, body.code);
    else if (body.action === "prompt") await writeSketchPrompt(id, body.code);
    else if (body.action === "sketch") await makeSketch(id, body.code, req.signal);
    else if (body.action === "render") await renderTemplate(id, body.code, body.template);
    else if (body.action === "scan") scanDrop(id);
    else if (body.action === "save") editShots(id, body.edits);
    else if (body.action === "sketch-final") await sketchAsFinal(id, body.code, body.replace);
    else if (body.action === "sketch-final-undo") removeSketchFinal(id, body.code);
    else if (body.action === "sketch-finals") {
      const sketchFinals = await sketchesAsFinals(id); // first: the view must show the new finals
      return Response.json({ ...assetsView(id), sketchFinals });
    }
    else if (body.action === "generate") await generateSlot(id, body.code); // brief + sketch prompt; drawing is the "sketch" action
    else if (body.action === "approve") setStepStatus(id, "assets", "approved");
    else setStepStatus(id, "assets", "draft");
    return Response.json(assetsView(id));
  } catch (e) {
    // 008 R2: the board asks before a sketch replaces a final
    return errorResponse(e, e instanceof Error && e.message === CONFIRM_SKETCH_FINAL ? 409 : 400);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Pass the request's abort signal to sketch so a dropped request cancels its ComfyUI job (generate no longer draws).
//              Review F36: new "prompt" action (sketch prompt only, the brief is kept).
// Impact     : Existing actions and responses unchanged.
//              008 (2026-12-25): sketch-final (409 when it would replace a final) and sketch-finals (returns done, skipped and failed
//              shots); both only from the studio page on this Mac. CA1: sketch-final-undo (Back to sketch).
