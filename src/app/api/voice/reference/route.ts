import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { connection } from "next/server";
import { MAX_AUDIO_BYTES, newMediaName, validateAudioUpload } from "@/lib/assets/media";
import { referencePath, setReference } from "@/lib/voice/settings";
import { errorResponse, fromStudioOnThisMac, onThisMac } from "../../_util";

/** Plays the saved voice reference. */
export async function GET(req: Request) {
  await connection();
  if (!onThisMac(req)) return Response.json({ error: "Refused: your voice sample is only served to this Mac." }, { status: 403 });
  const file = referencePath();
  if (!fs.existsSync(file)) return Response.json({ error: "No voice reference yet." }, { status: 404 });
  return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, {
    headers: { "Content-Type": "audio/wav", "Content-Length": String(fs.statSync(file).size), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

/** R2: the voice reference. Raw file as the body with ?name=<file name>; streamed to a temporary file, then checked. */
export async function POST(req: Request) {
  const tmp = path.join(os.tmpdir(), `studio-ref-${newMediaName(path.extname(new URL(req.url).searchParams.get("name") || "").toLowerCase())}`);
  try {
    if (!fromStudioOnThisMac(req)) return Response.json({ error: "Refused: change your voice from the studio opened on this Mac (http://localhost)." }, { status: 403 });
    const name = new URL(req.url).searchParams.get("name") || "";
    validateAudioUpload({ name, type: (req.headers.get("content-type") || "").split(";")[0].trim(), size: Number(req.headers.get("content-length")) || 1 });
    if (!req.body) throw new Error("Choose a recording to upload.");
    let bytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bytes += chunk.length;
        cb(bytes > MAX_AUDIO_BYTES ? new Error("The recording is larger than the 500 MB limit.") : null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(req.body as never), counter, fs.createWriteStream(tmp));
    return Response.json({ voice: await setReference(tmp, name) });
  } catch (e) {
    return errorResponse(e);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R2: upload and play the voice reference recording.
// Impact     : New route; the upload is checked (type, size, 5-60 s) before it replaces the reference.
//              Review F52: served only to a loopback Host; replaced only from the studio's own page.
