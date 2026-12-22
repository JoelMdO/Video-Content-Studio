import path from "node:path";
import { getProject } from "@/lib/projects";
import { assetsView, findShot, linkFinal } from "@/lib/assets";
import { MAX_UPLOAD_BYTES, storeStream, validateUpload } from "@/lib/assets/media";
import { errorResponse } from "../../../_util";

/** Upload one image or video file for a shot: multipart with file, role and ref (shot code). */
export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/media">) {
  try {
    const { id } = await ctx.params;
    if (!getProject(id)) return Response.json({ error: "Project not found." }, { status: 404 });
    const declared = Number(req.headers.get("content-length") || 0);
    if (declared > MAX_UPLOAD_BYTES + 1024 * 1024) return Response.json({ error: "The file is larger than the 2 GB limit." }, { status: 413 });
    const form = await req.formData();
    const file = form.get("file");
    const ref = String(form.get("ref") || "");
    if (!(file instanceof File)) throw new Error("Choose a file to upload.");
    if (!/^S\d{2}-\d{2}$/.test(ref)) throw new Error("Missing or invalid shot code.");
    findShot(id, ref); // refused until the storyboard is approved and the shot exists
    const type = validateUpload(file);
    const mediaId = await storeStream(
      { projectId: id, role: "final", ref, source: "upload", ext: path.extname(file.name).toLowerCase() },
      file.stream(),
      type,
    );
    linkFinal(id, ref, mediaId);
    return Response.json({ mediaId, ...assetsView(id) });
  } catch (e) {
    return errorResponse(e);
  }
}
