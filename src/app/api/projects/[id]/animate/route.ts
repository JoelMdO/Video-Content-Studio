import { connection } from "next/server";
import { z } from "zod";
import { getProject, setStepStatus } from "@/lib/projects";
import { MoveEditsSchema, animateView, makeDepth, renderMove, requireAnimateInputs, saveMoves, startAnimate } from "@/lib/animate";
import { errorResponse, fromStudioOnThisMac } from "../../../_util";

const Code = z.string().regex(/^S\d{2}-\d{2}$/);
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("save"), edits: MoveEditsSchema }),
  z.object({ action: z.literal("depth"), code: Code }),
  z.object({ action: z.literal("render"), code: Code }),
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("unapprove") }),
]);

/** 006 Animate: the board's view (entry states, blockers, media kinds) and every step's state. */
export async function GET(_req: Request, ctx: RouteContext<"/api/projects/[id]/animate">) {
  await connection();
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    return Response.json(animateView(id));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/animate">) {
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    const body = Action.parse(await req.json());
    // depth maps and renders keep the Mac busy for minutes: only from the studio's own page (review F95)
    if ((body.action === "depth" || body.action === "render") && !fromStudioOnThisMac(req)) {
      return Response.json({ error: "Refused: render from the studio opened on this Mac (http://localhost)." }, { status: 403 });
    }
    if (body.action === "start") startAnimate(id);
    else if (body.action === "save") saveMoves(id, body.edits);
    else if (body.action === "depth") await makeDepth(id, body.code, req.signal);
    else if (body.action === "render") await renderMove(id, body.code, req.signal);
    else if (body.action === "approve") {
      requireAnimateInputs(id); // the same gates as every other Animate action (review F97)
      setStepStatus(id, "animate", "approved");
    } else setStepStatus(id, "animate", "draft");
    return Response.json(animateView(id));
  } catch (e) {
    return errorResponse(e);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 006 Animate: start (or rebuild), save moves, make a depth map, render a clip, approve and reopen.
// Impact     : New route. A dropped request (Stop) cancels its depth job in ComfyUI or its render.
//              Review F95, F97: depth and render only from the studio page on this Mac; approve checks the Animate gates first.
