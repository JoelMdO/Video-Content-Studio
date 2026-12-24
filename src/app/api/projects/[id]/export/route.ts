import { z } from "zod";
import { getProject } from "@/lib/projects";
import { exportPackage, revealPackage } from "@/lib/export/package";
import { errorResponse, fromStudioOnThisMac } from "../../../_util";

const Action = z.object({ action: z.enum(["export", "reveal"]) });

export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/export">) {
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    const { action } = Action.parse(await req.json());
    if (action === "export") return Response.json(await exportPackage(id));
    // opening Finder is a program on this Mac: only from the studio's own page
    if (!fromStudioOnThisMac(req)) return Response.json({ error: "Refused: open the package from the studio opened on this Mac (http://localhost)." }, { status: 403 });
    return Response.json(revealPackage(id));
  } catch (e) {
    return errorResponse(e);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R10: export the DaVinci package and show it in Finder.
// Impact     : New route.
