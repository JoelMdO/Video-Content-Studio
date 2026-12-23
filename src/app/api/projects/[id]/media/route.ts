import path from "node:path";
import { getProject } from "@/lib/projects";
import { assetsView, findShot, linkFinal } from "@/lib/assets";
import { UploadTooLargeError, storeStream, validateUpload } from "@/lib/assets/media";
import { errorResponse } from "../../../_util";

/**
 * Upload one image or video file for a shot. The raw file is the request body (streamed to disk,
 * never held in memory), with ?ref=<shot code>&name=<file name> and the file's type as Content-Type.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/media">) {
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    const q = new URL(req.url).searchParams;
    const ref = q.get("ref") || "";
    const name = q.get("name") || "";
    if (!/^S\d{2}-\d{2}$/.test(ref)) throw new Error("Missing or invalid shot code.");
    findShot(id, ref); // refused until the storyboard is approved and the shot exists
    const type = validateUpload({ name, type: (req.headers.get("content-type") || "").split(";")[0].trim(), size: Number(req.headers.get("content-length")) || 1 });
    if (!req.body) throw new Error("Choose a file to upload.");
    const mediaId = await storeStream(
      { projectId: id, role: "final", ref, source: "upload", ext: path.extname(name).toLowerCase() },
      req.body,
      type,
    );
    linkFinal(id, ref, mediaId);
    return Response.json({ mediaId, ...assetsView(id) });
  } catch (e) {
    return errorResponse(e, e instanceof UploadTooLargeError ? 413 : 400);
  }
}
