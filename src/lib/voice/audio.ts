import { execFile } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);

/** ffmpeg and ffprobe from PATH or Homebrew (the studio's shell may not have Homebrew on PATH). */
function tool(name: "ffmpeg" | "ffprobe") {
  for (const c of [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`]) if (fs.existsSync(c)) return c;
  return name;
}

/** Runs ffmpeg; an aborted `signal` kills it (007: Stop while an AI motion clip is built). */
export async function ffmpeg(args: string[], signal?: AbortSignal) {
  try {
    await run(tool("ffmpeg"), ["-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 4 * 1024 * 1024, signal });
  } catch (e) {
    const err = e as { code?: string; stderr?: string; message: string };
    if (err.code === "ENOENT") throw new Error("ffmpeg was not found. Install it once with Homebrew (brew install ffmpeg).");
    throw new Error(`ffmpeg failed: ${(err.stderr || err.message).trim().slice(0, 300)}`);
  }
}

/** Length of an audio or video file in seconds. */
export async function durationOf(file: string) {
  const { stdout } = await run(tool("ffprobe"), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const sec = Number(stdout.trim());
  if (!Number.isFinite(sec)) throw new Error(`Could not read the length of ${file}.`);
  return sec;
}

const LOUDNORM = "loudnorm=I=-16:TP=-1.5:LRA=11"; // spoken word for YouTube

/**
 * Joins sentence takes into one section file: each take is followed by `gapSec` of silence, the whole section is
 * loudness-normalised and written as 48 kHz 24-bit mono WAV (what DaVinci Resolve expects).
 */
export async function mixSection(takes: string[], gapSec: number, out: string) {
  if (takes.length === 0) throw new Error("No takes to mix.");
  const inputs = takes.flatMap((t) => ["-i", t]);
  const pads = takes.map((_, i) => `[${i}:a]aresample=48000,aformat=channel_layouts=mono,apad=pad_dur=${gapSec}[a${i}]`).join(";");
  const joined = takes.map((_, i) => `[a${i}]`).join("");
  await ffmpeg([...inputs, "-filter_complex", `${pads};${joined}concat=n=${takes.length}:v=0:a=1,${LOUDNORM},aresample=48000[out]`, "-map", "[out]", "-ac", "1", "-c:a", "pcm_s24le", out]);
}

/** Converts Joel's recording (any allowed audio type) to a loudness-normalised 48 kHz 24-bit mono WAV. */
export async function normaliseRecording(input: string, out: string) {
  await ffmpeg(["-i", input, "-vn", "-af", `${LOUDNORM},aresample=48000`, "-ac", "1", "-c:a", "pcm_s24le", out]);
}

/** The voice reference: 24 kHz mono WAV (what Chatterbox reads), first 60 s at most. */
export async function toReference(input: string, out: string) {
  await ffmpeg(["-i", input, "-vn", "-t", "60", "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", out]);
}

/** A silent 16-bit mono WAV (the mock take): header + zeros. */
export function silentWav(seconds: number, rate = 24000) {
  const samples = Math.max(1, Math.round(seconds * rate));
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + samples * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(samples * 2, 40);
  return buf;
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a: section mixing, recording conversion and the voice reference, with the installed ffmpeg.
// Impact     : New module; fixed ffmpeg arguments, file paths come only from the studio (never from a request).
//              006 (2026-12-24): ffmpeg is exported so Animate can turn a depth map into a mask with the same checks.
//              007 (2026-12-24): ffmpeg takes an optional AbortSignal that kills it; callers without one are unchanged.
