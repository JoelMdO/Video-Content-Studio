import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "../db";
import { projectDir } from "../config";

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
let uploadLimit = MAX_UPLOAD_BYTES;
/** Tests use a small limit to try the cut-off on a body that has no content-length. */
export function setUploadLimit(bytes: number) {
  uploadLimit = bytes;
}

export class UploadTooLargeError extends Error {
  constructor() {
    super("The file is larger than the 2 GB limit.");
  }
}

/** Allowed file types: extension -> mime. SVG is left out on purpose (it can carry scripts). */
export const MEDIA_TYPES: Record<string, { kind: "image" | "video"; mime: string }> = {
  ".png": { kind: "image", mime: "image/png" },
  ".jpg": { kind: "image", mime: "image/jpeg" },
  ".jpeg": { kind: "image", mime: "image/jpeg" },
  ".webp": { kind: "image", mime: "image/webp" },
  ".gif": { kind: "image", mime: "image/gif" },
  ".mp4": { kind: "video", mime: "video/mp4" },
  ".m4v": { kind: "video", mime: "video/mp4" },
  ".mov": { kind: "video", mime: "video/quicktime" },
  ".webm": { kind: "video", mime: "video/webm" },
  ".mkv": { kind: "video", mime: "video/x-matroska" },
};

export type MediaRow = typeof schema.media.$inferSelect;

/** Type of a file by its extension, or null when it is not an allowed image or video. */
export function mediaTypeOf(fileName: string) {
  return MEDIA_TYPES[path.extname(fileName).toLowerCase()] ?? null;
}

/**
 * Checks an upload by extension, declared mime type (must be image/* or video/* and agree with the
 * extension's kind) and size. Throws a message that tells Joel what to fix.
 */
export function validateUpload(file: { name: string; type: string; size: number }) {
  const t = mediaTypeOf(file.name);
  if (!t) throw new Error(`"${file.name}" is not an allowed file. Upload an image (png, jpg, webp, gif) or a video (mp4, mov, webm, mkv).`);
  if (!file.type.startsWith(`${t.kind}/`)) throw new Error(`"${file.name}" says it is "${file.type || "unknown"}", which does not match a ${t.kind} file.`);
  if (file.size > uploadLimit) throw new UploadTooLargeError();
  if (file.size <= 0) throw new Error(`"${file.name}" is empty.`);
  return t;
}

export function mediaFolder(projectId: string) {
  const dir = path.join(projectDir(projectId), "media");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function dropFolder(projectId: string) {
  const dir = path.join(projectDir(projectId), "drop");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

type NewMedia = {
  projectId: string; kind: "image" | "video"; role: "sketch" | "final" | "render"; ref: string;
  mime: string; bytes: number; source: "ai" | "upload" | "drop" | "render"; model?: string; prompt?: string; relPath: string;
};

function insertMedia(m: NewMedia) {
  const id = nanoid(12);
  db.insert(schema.media).values({
    id, projectId: m.projectId, kind: m.kind, role: m.role, ref: m.ref, path: m.relPath, mime: m.mime, bytes: m.bytes,
    source: m.source, model: m.model ?? null, prompt: m.prompt ?? null, createdAt: Date.now(),
  }).run();
  return id;
}

/** A generated file name inside media/: the client never chooses a path. */
function newMediaName(ext: string) {
  return `${nanoid(12)}${ext}`;
}

type Info = Omit<NewMedia, "relPath" | "bytes" | "mime" | "kind"> & { ext: string };

/** Writes bytes (from memory) into the project's media folder and records them. */
export function storeBuffer(info: Info, data: Buffer, mime: string, kind: "image" | "video") {
  const name = newMediaName(info.ext);
  fs.writeFileSync(path.join(mediaFolder(info.projectId), name), data);
  return insertMedia({ ...info, mime, kind, bytes: data.length, relPath: `media/${name}` });
}

/** Records a file already written inside media/ (a rendered clip). */
export function storeExisting(info: Info, full: string, mime: string, kind: "image" | "video") {
  return insertMedia({ ...info, mime, kind, bytes: fs.statSync(full).size, relPath: `media/${path.basename(full)}` });
}

/**
 * Streams an upload to disk, counting bytes as they arrive: past the limit it stops and deletes the
 * partial file (so a body without content-length cannot grow without end).
 */
export async function storeStream(info: Info, body: ReadableStream<Uint8Array>, type: { mime: string; kind: "image" | "video" }) {
  const name = newMediaName(info.ext);
  const full = path.join(mediaFolder(info.projectId), name);
  let bytes = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length;
      if (bytes > uploadLimit) cb(new UploadTooLargeError());
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body as never), counter, fs.createWriteStream(full));
    if (bytes === 0) throw new Error("The file is empty.");
  } catch (e) {
    fs.rmSync(full, { force: true });
    throw e;
  }
  return insertMedia({ ...info, mime: type.mime, kind: type.kind, bytes, relPath: `media/${name}` });
}

/** Moves a file from the drop folder into media/ and records it. */
export function storeMoved(info: Info, from: string, type: { mime: string; kind: "image" | "video" }) {
  const name = newMediaName(info.ext);
  const to = path.join(mediaFolder(info.projectId), name);
  fs.renameSync(from, to);
  return insertMedia({ ...info, mime: type.mime, kind: type.kind, bytes: fs.statSync(to).size, relPath: `media/${name}` });
}

export function getMedia(projectId: string, mediaId: string) {
  return db.select().from(schema.media).where(and(eq(schema.media.id, mediaId), eq(schema.media.projectId, projectId))).get();
}

/**
 * Full path of a media file, only if it really sits inside the project's folder
 * (symlinks and ".." are resolved first). Returns null otherwise.
 */
export function resolveMediaPath(row: Pick<MediaRow, "projectId" | "path">) {
  const root = path.resolve(projectDir(row.projectId));
  const candidate = path.resolve(root, row.path);
  if (!candidate.startsWith(root + path.sep)) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const real = fs.realpathSync(candidate);
    if (!real.startsWith(realRoot + path.sep) || !fs.statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}
