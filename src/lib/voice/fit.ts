import type { AssetShot, Voiceover } from "../pipeline";

export const FPS = 30;

/**
 * R9: scales each section's shot lengths so they add up to the length of that section's audio, keeping
 * their proportions. Lengths are whole frames at FPS; the boundaries are rounded, so the section total is exact.
 */
export function fitShots(shots: Pick<AssetShot, "code" | "sectionIndex" | "durationSec">[], voiceover: Pick<Voiceover, "sections">) {
  const fitted: Record<string, number> = {};
  for (const section of voiceover.sections) {
    const own = shots.filter((s) => s.sectionIndex === section.index);
    if (own.length === 0 || !section.durationSec) continue;
    const planned = own.reduce((t, s) => t + Math.max(s.durationSec, 0.001), 0);
    const totalFrames = Math.max(own.length, Math.round(section.durationSec * FPS));
    let before = 0;
    let at = 0;
    own.forEach((s, k) => {
      at += Math.max(s.durationSec, 0.001);
      const edge = k === own.length - 1 ? totalFrames : Math.round((at / planned) * totalFrames);
      const frames = Math.max(1, edge - before);
      fitted[s.code] = frames / FPS;
      before += frames;
    });
  }
  return fitted;
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R9: shots follow the real length of the voiceover.
// Impact     : New pure function; used when the voiceover is approved.
