import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ffmpeg } from "../voice/audio";
import { WAN_FPS, WAN_SIZE } from "../assets/comfy";
import { FPS } from "../../remotion/templates";

/** 007 R6 (Q1): how much the picture pushes in, from the last generated frame to the end of the clip. Subtle on purpose. */
export const AI_PUSH = 0.05;

const COVER = (w: number, h: number) => `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${w}:${h},setsar=1`;

/** Frames written to a folder as 00001.png, 00002.png... (what ffmpeg reads with a pattern). */
export function writeFrames(frames: Buffer[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-motion-"));
  frames.forEach((f, i) => fs.writeFileSync(path.join(dir, `${String(i + 1).padStart(5, "0")}.png`), f));
  return dir;
}

/** How many clip frames (at 30 fps) the generated motion covers. */
export const aiFramesAt30 = (count: number, fps: number) => Math.max(1, Math.round((count / fps) * FPS));

/**
 * 007 R5, R6: the generated frames as a 1920x1080, 30 fps ProRes 422 HQ clip of exactly `total` frames. Shorter motion
 * continues from its last frame with an eased, centred push in (no frozen picture, no slow motion).
 */
export async function framesToClip(dir: string, count: number, fps: number, total: number, out: string, signal?: AbortSignal) {
  const ai = aiFramesAt30(count, fps);
  const prores = ["-c:v", "prores_ks", "-profile:v", "3", "-vendor", "apl0", "-pix_fmt", "yuv422p10le", "-r", String(FPS), "-frames:v", String(total), out];
  const input = ["-framerate", String(fps), "-start_number", "1", "-i", path.join(dir, "%05d.png")];
  // trim to the clip, and clone the last frame if fps conversion came up a frame short
  const motion = `[0:v]fps=${FPS},${COVER(1920, 1080)},trim=end_frame=${Math.min(ai, total)},setpts=PTS-STARTPTS`;
  if (ai >= total) {
    await ffmpeg([...input, "-filter_complex", `${motion},tpad=stop_mode=clone:stop=${total}[v]`, "-map", "[v]", ...prores], signal);
    return;
  }
  const rest = total - ai;
  const last = path.join(dir, `${String(count).padStart(5, "0")}.png`);
  const t = `(on/${rest})`;
  const zoom = `1+${AI_PUSH}*(3*pow(${t},2)-2*pow(${t},3))`;
  // zoompan works on a 4K copy so the slow push does not jitter, and outputs exactly `rest` frames
  const push = `[1:v]${COVER(3840, 2160)},zoompan=z='${zoom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${rest}:s=1920x1080:fps=${FPS},setsar=1`;
  await ffmpeg([
    ...input, "-i", last,
    "-filter_complex", `${motion}[a];${push}[b];[a][b]concat=n=2:v=1:a=0,tpad=stop_mode=clone:stop=${total}[v]`,
    "-map", "[v]", ...prores,
  ], signal);
}

/** 007 R12: a small H.264 file of the clip that the browser can play (Chrome does not play ProRes). */
export async function makePreview(clip: string, out: string, signal?: AbortSignal) {
  await ffmpeg(["-i", clip, "-vf", "scale=1280:-2:flags=lanczos", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", out], signal);
}

/** Stand-in frames for AI_PROVIDER=mock: the still at the draft size, gently zooming, at Wan's frame rate. */
export async function mockFrames(stillFile: string, count = 12) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-motion-mock-"));
  try {
    await ffmpeg([
      "-i", stillFile, "-vf", `${COVER(WAN_SIZE.width * 2, WAN_SIZE.height * 2)},zoompan=z='1+0.002*on':d=${count}:s=${WAN_SIZE.width}x${WAN_SIZE.height}:fps=${WAN_FPS}`,
      "-frames:v", String(count), path.join(dir, "%05d.png"),
    ]);
    return fs.readdirSync(dir).filter((f) => f.endsWith(".png")).sort().map((f) => fs.readFileSync(path.join(dir, f)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 007 AI motion R5, R6, R12: Wan frames become the same ProRes 422 HQ clip Animate makes, continued with a
//              subtle push in when the shot is longer than the motion (Joel's Q1), plus an H.264 preview for the board.
// Impact     : New module, used by the Animate service only. Needs ffmpeg with prores_ks and libx264 (Homebrew's has both).
//              Review F99: clip and preview take the job's AbortSignal, so Stop kills ffmpeg.
