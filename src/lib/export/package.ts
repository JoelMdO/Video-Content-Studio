import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { inArray } from "drizzle-orm";
import { db, schema } from "../db";
import { projectDir } from "../config";
import { getAssetsStep, getProject, getStep, getSteps, requireApprovedAssets, requireApprovedVoiceover, saveStep } from "../projects";
import { currentVisual } from "../assets";
import { resolveMediaPath } from "../assets/media";
import { FPS } from "../voice/fit";
import { durationOf } from "../voice/audio";
import { buildCues, toSrt } from "../voice/captions";
import { buildFcpxml, type TimelineAudio, type TimelineShot } from "./fcpxml";

export const exportRoot = (projectId: string) => path.join(projectDir(projectId), "export");

const stampOf = (d: Date) => {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
};

/** A hard link costs no space on the same disk; across disks it is a copy. */
function place(from: string, to: string) {
  try {
    fs.linkSync(from, to);
  } catch {
    fs.copyFileSync(from, to);
  }
}

/**
 * R10, R11, R13: writes the DaVinci Resolve package of an approved voiceover into export/<date_time>/: media/<shot
 * code><ext> per shot, audio/VO-NN.wav per section, captions.srt, timeline.fcpxml and report.txt. Records it in the
 * "export" step and returns the folder and the report lines.
 */
export async function exportPackage(projectId: string) {
  requireApprovedAssets(projectId);
  requireApprovedVoiceover(projectId);
  // R1: the assets were approved again after the voiceover: the fitted lengths may no longer match the shots
  if (getSteps(projectId).voiceover?.stale) throw new Error("The visual assets changed after the voiceover was approved: reopen the voiceover and approve it again to refit the shots.");
  // 006 R10: the camera moves of an approved Animate replace their stills; until Animate is approved the stills are used
  const anim = getStep(projectId, "animate");
  const animApproved = anim?.status === "approved";
  if (animApproved && getSteps(projectId).animate?.stale) throw new Error("The voiceover was approved again after Animate: reopen Animate, rebuild it from the assets and approve it again.");
  const clips = new Map(animApproved ? anim.data.shots.filter((e) => e.preset !== "none" && e.clipId).map((e) => [e.code, e.clipId!]) : []);
  const project = getProject(projectId)!;
  const vo = getStep(projectId, "voiceover")!.data;
  const shots = getAssetsStep(projectId)!.data.shots;
  const orphans = shots.filter((s) => !vo.sections.some((x) => x.index === s.sectionIndex)).map((s) => s.code);
  if (orphans.length) throw new Error(`Shots ${orphans.join(", ")} have no voiceover section: rebuild the voiceover from the script.`);

  const ids = [...shots.flatMap((s) => [s.finalId, s.renderId]), ...clips.values(), ...vo.sections.map((s) => s.audioId)].filter((x): x is string => !!x);
  const rows = ids.length ? db.select().from(schema.media).where(inArray(schema.media.id, ids)).all() : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const created = Object.fromEntries(rows.map((r) => [r.id, r.createdAt]));

  let folder = path.join(exportRoot(projectId), stampOf(new Date()));
  for (let k = 2; fs.existsSync(folder); k++) folder = path.join(exportRoot(projectId), `${stampOf(new Date())}-${k}`);
  fs.mkdirSync(path.join(folder, "media"), { recursive: true });
  fs.mkdirSync(path.join(folder, "audio"), { recursive: true });

  const report: string[] = [];
  const sketchFinals: string[] = []; // 008 R7
  if (anim && !animApproved) report.push("Animate is not approved yet: every shot uses its still. Approve Animate and export again to use the clips.");
  const timelineShots: TimelineShot[] = [];
  const timelineAudio: TimelineAudio[] = [];
  let sectionStart = 0;
  const startSec: Record<number, number> = {}; // where each section starts on the timeline, for the captions
  for (const section of [...vo.sections].sort((a, b) => a.index - b.index)) {
    const name = `VO-${String(section.index + 1).padStart(2, "0")}`;
    const audioRow = section.audioId ? byId.get(section.audioId) : undefined;
    const audioFile = audioRow ? resolveMediaPath(audioRow) : null;
    if (!audioFile) throw new Error(`The voiceover of section ${section.index + 1} is missing its audio file. Generate it again.`);
    const audioOut = path.join(folder, "audio", `${name}.wav`);
    place(audioFile, audioOut);
    startSec[section.index] = sectionStart / FPS;
    const audioFrames = Math.max(1, Math.floor((section.durationSec ?? 0) * FPS)); // never longer than the WAV
    timelineAudio.push({ name, file: audioOut, start: sectionStart, frames: audioFrames });

    let at = sectionStart;
    const own = shots.filter((s) => s.sectionIndex === section.index).sort((a, b) => a.shotIndex - b.shotIndex);
    for (const shot of own) {
      const frames = Math.max(1, Math.round((vo.fitted[shot.code] ?? shot.durationSec) * FPS));
      const clip = clips.get(shot.code);
      const visual = clip ? { mediaId: clip } : currentVisual(shot, created);
      const row = visual ? byId.get(visual.mediaId) : undefined;
      // the shot's own final decides, also when a camera-move clip made from it is placed (review F107)
      const own = currentVisual(shot, created);
      if (own && byId.get(own.mediaId)?.source === "sketch") sketchFinals.push(shot.code);
      const file = row ? resolveMediaPath(row) : null;
      if (!row || !file) {
        report.push(`${shot.code}: no visual file; the slot is left empty on the timeline.`);
      } else {
        const out = path.join(folder, "media", `${shot.code}${path.extname(file).toLowerCase()}`);
        place(file, out);
        const kind = row.kind === "video" ? "video" : "image";
        let sourceFrames: number | undefined;
        let length = frames;
        if (kind === "video") {
          const sec = await durationOf(file).catch(() => NaN);
          sourceFrames = Number.isFinite(sec) ? Math.floor(sec * FPS) : undefined;
          if (sourceFrames !== undefined && sourceFrames < frames) {
            report.push(`${shot.code}: the video is ${(sourceFrames / FPS).toFixed(2)} s but its slot is ${(frames / FPS).toFixed(2)} s; extend or slow it in Resolve.`);
            length = Math.max(1, sourceFrames);
          }
        }
        timelineShots.push({ code: shot.code, file: out, kind, start: at, frames: length, sourceFrames });
      }
      at += frames;
    }
    sectionStart = Math.max(sectionStart + audioFrames, at);
  }

  if (sketchFinals.length) report.push(`${sketchFinals.join(", ")}: the final is the pencil sketch; replace it with a real final where you want one.`);
  fs.writeFileSync(path.join(folder, "captions.srt"), toSrt(buildCues(vo, startSec)));
  fs.writeFileSync(path.join(folder, "timeline.fcpxml"), buildFcpxml({ title: project.title, shots: timelineShots, audio: timelineAudio }));
  const lines = [
    `${project.title}`,
    `Exported ${new Date().toISOString()}: 1920x1080, ${FPS} fps, ${(sectionStart / FPS).toFixed(1)} s.`,
    `In DaVinci Resolve: File > Import > Timeline, choose timeline.fcpxml; then import captions.srt on a subtitle track.`,
    "",
    report.length ? "To check:" : "Nothing to check: every shot fills its slot.",
    ...report.map((r) => `- ${r}`),
  ];
  fs.writeFileSync(path.join(folder, "report.txt"), lines.join("\n") + "\n");

  const prev = getStep(projectId, "export")?.data.exports ?? [];
  saveStep(projectId, "export", { exports: [...prev, { at: Date.now(), folder, report }].slice(-500) }, "edit");
  console.log("[export] project=%s shots=%d sections=%d report=%d", projectId, timelineShots.length, timelineAudio.length, report.length);
  return { folder, report, steps: getSteps(projectId) };
}

/** Shows the newest package in Finder. The folder comes from the saved export, never from the request. */
export function revealPackage(projectId: string) {
  const last = getStep(projectId, "export")?.data.exports.at(-1);
  if (!last) throw new Error("Export the package first.");
  const root = path.resolve(exportRoot(projectId));
  const folder = path.resolve(last.folder);
  if (!folder.startsWith(root + path.sep) || !fs.existsSync(folder)) throw new Error("The package folder is gone. Export it again.");
  if (process.env.AI_PROVIDER === "mock") return { folder, opened: false }; // tests never open Finder
  execFile("/usr/bin/open", [folder], (e) => e && console.error("[export] open failed:", e.message));
  return { folder, opened: true };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R10, R11, R13: the DaVinci Resolve package and "Show in Finder".
// Impact     : New module. Writes only inside the project's export/ folder; records the "export" step.
//              006 (2026-12-24) R10: with Animate approved (and up to date) a shot with a move uses its clip (it runs 1 s past
//              the slot, the timeline takes the slot's length); shots on "None", and every shot before Animate is approved, keep
//              their still (the report says so when Animate is in progress).
//              008 (2026-12-25): the report names the shots whose final is the sketch (also when an Animate clip of it is used).
