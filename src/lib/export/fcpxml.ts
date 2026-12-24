import { pathToFileURL } from "node:url";
import { FPS } from "../voice/fit";

/** One shot on the video track: `frames` long at `start` (both in frames at FPS). */
export type TimelineShot = { code: string; file: string; kind: "image" | "video"; start: number; frames: number; sourceFrames?: number };
/** One section's voiceover on the audio track. */
export type TimelineAudio = { name: string; file: string; start: number; frames: number };

const time = (frames: number) => (frames === 0 ? "0s" : `${frames}/${FPS}s`);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const src = (file: string) => esc(pathToFileURL(file).href);

/**
 * R11: an FCPXML 1.10 timeline (1920x1080 at 30 fps) for DaVinci Resolve. The spine holds one gap as long as the
 * video; every shot is a clip connected to it on lane 1 and every section's voiceover a clip on lane -1, each at its
 * own start and length, so nothing shifts when a clip is missing. Times are whole frames (n/30s).
 */
export function buildFcpxml(opts: { title: string; shots: TimelineShot[]; audio: TimelineAudio[] }) {
  const total = Math.max(1, ...opts.shots.map((s) => s.start + s.frames), ...opts.audio.map((a) => a.start + a.frames));
  const assets: string[] = [];
  const clips: string[] = [];
  let n = 2;
  for (const s of opts.shots) {
    const id = `r${n++}`;
    // a still image has no length of its own (duration 0s); a video has its file's length
    const dur = s.kind === "image" ? "0s" : time(Math.max(s.frames, s.sourceFrames ?? s.frames));
    assets.push(`    <asset id="${id}" name="${esc(s.code)}" start="0s" duration="${dur}" hasVideo="1" format="r1" videoSources="1">\n      <media-rep kind="original-media" src="${src(s.file)}"/>\n    </asset>`);
    clips.push(`            <asset-clip ref="${id}" lane="1" name="${esc(s.code)}" offset="${time(s.start)}" start="0s" duration="${time(s.frames)}"/>`);
  }
  for (const a of opts.audio) {
    const id = `r${n++}`;
    assets.push(`    <asset id="${id}" name="${esc(a.name)}" start="0s" duration="${time(a.frames)}" hasAudio="1" audioSources="1" audioChannels="1" audioRate="48000">\n      <media-rep kind="original-media" src="${src(a.file)}"/>\n    </asset>`);
    clips.push(`            <asset-clip ref="${id}" lane="-1" name="${esc(a.name)}" offset="${time(a.start)}" start="0s" duration="${time(a.frames)}"/>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
    <format id="r1" name="FFVideoFormat1080p30" frameDuration="1/${FPS}s" width="1920" height="1080" colorSpace="1-1-1 (Rec. 709)"/>
${assets.join("\n")}
  </resources>
  <library>
    <event name="${esc(opts.title)}">
      <project name="${esc(opts.title)}">
        <sequence format="r1" duration="${time(total)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
          <spine>
            <gap name="Gap" offset="0s" start="0s" duration="${time(total)}">
${clips.join("\n")}
            </gap>
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R11: the DaVinci Resolve timeline of the package.
// Impact     : New pure module.
