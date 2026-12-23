import fs from "node:fs";
import { Readable } from "node:stream";
import { connection } from "next/server";
import { getProject } from "@/lib/projects";
import { getMedia, resolveMediaPath } from "@/lib/assets/media";

/** Streams a media file by id, only for its own project and only from inside the project's folder. */
export async function GET(req: Request, ctx: RouteContext<"/api/projects/[id]/media/[mediaId]">) {
  await connection();
  const { id, mediaId } = await ctx.params;
  const row = getProject(id) ? getMedia(id, mediaId) : undefined;
  const file = row ? resolveMediaPath(row) : null;
  if (!row || !file) return Response.json({ error: "Not found" }, { status: 404 });

  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    return Response.json({ error: "Not found" }, { status: 404 }); // the file vanished after the check
  }
  const headers: Record<string, string> = {
    "Content-Type": row.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
  };
  // Video players ask for byte ranges to play and seek.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") || "");
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    start = Math.max(0, start);
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    const body = Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream;
    return new Response(body, { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, { headers: { ...headers, "Content-Length": String(size) } });
}
