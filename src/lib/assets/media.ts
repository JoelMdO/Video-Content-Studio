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
  constructor(message = "The file is larger than the 2 GB limit.") {
    super(message);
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

export type MediaKind = "image" | "video" | "audio";
export type MediaRole = "sketch" | "final" | "render" | "voice-take" | "voice-upload" | "voice-section" | "depth" | "motion" | "motion-preview";

type NewMedia = {
  projectId: string; kind: MediaKind; role: MediaRole; ref: string;
  mime: string; bytes: number; source: "ai" | "upload" | "drop" | "render" | "mix"; model?: string; prompt?: string; relPath: string;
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
export function newMediaName(ext: string) {
  return `${nanoid(12)}${ext}`;
}

type Info = Omit<NewMedia, "relPath" | "bytes" | "mime" | "kind"> & { ext: string };

/** Writes bytes (from memory) into the project's media folder and records them. */
export function storeBuffer(info: Info, data: Buffer, mime: string, kind: MediaKind) {
  const name = newMediaName(info.ext);
  fs.writeFileSync(path.join(mediaFolder(info.projectId), name), data);
  return insertMedia({ ...info, mime, kind, bytes: data.length, relPath: `media/${name}` });
}

/** Records a file already written inside media/ (a rendered clip, a mixed voiceover). */
export function storeExisting(info: Info, full: string, mime: string, kind: MediaKind) {
  return insertMedia({ ...info, mime, kind, bytes: fs.statSync(full).size, relPath: `media/${path.basename(full)}` });
}

/**
 * Streams an upload to disk, counting bytes as they arrive: past the limit it stops and deletes the
 * partial file (so a body without content-length cannot grow without end).
 */
export async function storeStream(info: Info, body: ReadableStream<Uint8Array>, type: { mime: string; kind: MediaKind }, limit = uploadLimit) {
  const name = newMediaName(info.ext);
  const full = path.join(mediaFolder(info.projectId), name);
  let bytes = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length;
      if (bytes > limit) cb(new UploadTooLargeError(limit === uploadLimit ? undefined : `The file is larger than the ${Math.round(limit / 1024 / 1024)} MB limit.`));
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

/** Audio uploads (a section recording, the voice reference): extension -> mime. Kept apart from shot finals. */
export const AUDIO_TYPES: Record<string, string> = {
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac",
};
export const MAX_AUDIO_BYTES = 500 * 1024 * 1024;

/** Checks an audio upload by extension and declared type (audio/* or the browser's blank type for m4a). */
export function validateAudioUpload(file: { name: string; type: string; size: number }) {
  const mime = AUDIO_TYPES[path.extname(file.name).toLowerCase()];
  if (!mime) throw new Error(`"${file.name}" is not an allowed recording. Upload wav, mp3, m4a, aac or flac.`);
  if (file.type && !file.type.startsWith("audio/") && file.type !== "video/mp4") {
    throw new Error(`"${file.name}" says it is "${file.type}", which is not an audio file.`);
  }
  if (file.size > MAX_AUDIO_BYTES) throw new Error("The recording is larger than the 500 MB limit.");
  return { mime, kind: "audio" as const };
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

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a: audio media (sentence takes, section mixes, uploaded recordings).
// Impact     : MediaKind gains "audio", roles voice-take/voice-upload/voice-section, source "mix"; AUDIO_TYPES and
//              validateAudioUpload are separate from MEDIA_TYPES, so a shot's final can still only be an image or video.
//              Review F53: storeStream takes the byte limit (500 MB for audio), counted while streaming.
//              006 (2026-12-24): roles "depth" (depth mask of a still) and "motion" (camera-move clip).
//              007 (2026-12-24): role "motion-preview" (H.264 preview of an AI motion clip, browser only).
