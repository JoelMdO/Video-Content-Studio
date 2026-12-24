import { getProject } from "@/lib/projects";
import { UploadTooLargeError } from "@/lib/assets/media";
import { uploadSection, voiceoverView } from "@/lib/voice/voiceover";
import { errorResponse, fromStudioOnThisMac } from "../../../../_util";

/**
 * R5: Joel's own recording for one section. The raw file is the request body (streamed to disk),
 * with ?section=<0-based index>&name=<file name> and the file's type as Content-Type.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/voiceover/upload">) {
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    if (!fromStudioOnThisMac(req)) return Response.json({ error: "Refused: upload recordings from the studio opened on this Mac (http://localhost)." }, { status: 403 });
    const q = new URL(req.url).searchParams;
    const section = Number(q.get("section"));
    const name = q.get("name") || "";
    if (!Number.isInteger(section) || section < 0) throw new Error("Missing or invalid section.");
    if (!req.body) throw new Error("Choose a file to upload.");
    await uploadSection(id, section, req.body, {
      name, type: (req.headers.get("content-type") || "").split(";")[0].trim(), size: Number(req.headers.get("content-length")) || 1,
    });
    return Response.json(voiceoverView(id));
  } catch (e) {
    return errorResponse(e, e instanceof UploadTooLargeError ? 413 : 400);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R5: upload a section recording.
// Impact     : New route. Review F52/F53: same-origin on localhost only; 500 MB counted while streaming.
