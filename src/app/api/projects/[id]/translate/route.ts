import { z } from "zod";
import { getProject } from "@/lib/projects";
import { getSteps } from "@/lib/projects";
import { makeSpanishVersion, retranslateSection } from "@/lib/translate";
import { errorResponse } from "../../../_util";

const Body = z.union([
  z.object({ language: z.literal("es") }),
  z.object({ action: z.literal("retranslate"), section: z.number().int().min(0).max(199) }),
]);

/** R2, R3: makes (or opens) the Spanish version of an approved English project. R11: retranslates one section of it. */
export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/translate">) {
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    // F71: JSON only, so another website cannot start a translation with a plain form post
    if ((req.headers.get("content-type") || "").split(";")[0].trim() !== "application/json") {
      return Response.json({ error: "Send the request as application/json." }, { status: 415 });
    }
    const body = Body.parse(await req.json());
    if ("action" in body) {
      await retranslateSection(id, body.section);
      return Response.json({ steps: getSteps(id) });
    }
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
//              004 R11: { action: "retranslate", section } answers the project's steps.
//              Review F71: refused (415) unless the body is sent as application/json.
