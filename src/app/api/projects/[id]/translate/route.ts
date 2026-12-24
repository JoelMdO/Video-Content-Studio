import { z } from "zod";
import { getProject } from "@/lib/projects";
import { makeSpanishVersion } from "@/lib/translate";
import { errorResponse } from "../../../_util";

const Body = z.object({ language: z.literal("es") });

/** R2, R3: makes (or opens) the Spanish version of an approved English project. */
export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/translate">) {
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    // F71: JSON only, so another website cannot start a translation with a plain form post
    if ((req.headers.get("content-type") || "").split(";")[0].trim() !== "application/json") {
      return Response.json({ error: "Send the request as application/json." }, { status: 415 });
    }
    Body.parse(await req.json());
    return Response.json(await makeSpanishVersion(id));
  } catch (e) {
    return errorResponse(e);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 004 Spanish version: the "Make Spanish version" button on the DaVinci package page calls this.
// Impact     : New route; answers { projectId, created }. Only Spanish ("es") is accepted.
//              Review F71: refused (415) unless the body is sent as application/json.
