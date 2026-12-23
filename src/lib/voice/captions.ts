import { wordCount, type Voiceover } from "../pipeline";

export const MAX_LINE = 42;
export const MAX_LINES = 2;
export type Cue = { start: number; end: number; text: string };

/** Breaks a sentence into caption cues of at most 2 lines of at most 42 characters (longer words stand alone). */
export function cueTexts(sentence: string): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of sentence.split(/\s+/).filter(Boolean)) {
    if (line && (line + " " + word).length > MAX_LINE) { lines.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  const cues: string[] = [];
  for (let i = 0; i < lines.length; i += MAX_LINES) cues.push(lines.slice(i, i + MAX_LINES).join("\n"));
  return cues;
}

/**
 * R12: caption cues for the whole video. Sections follow each other; inside a section with generated takes each
 * sentence starts after the takes and gaps before it. For an uploaded recording the sentences are spread over it by
 * word count. Inside a sentence the cues share its time by length. `startSec` gives the timeline start of each section
 * (whole frames), so the captions follow the FCPXML exactly.
 */
export function buildCues(vo: Pick<Voiceover, "sections" | "gapSec">, startSec: Record<number, number> = {}): Cue[] {
  const cues: Cue[] = [];
  let sectionStart = 0;
  for (const section of vo.sections) {
    const total = section.durationSec ?? 0;
    const timed = !section.uploadId && section.sentences.every((s) => s.durationSec !== undefined);
    const words = section.sentences.reduce((t, s) => t + Math.max(1, wordCount(s.text)), 0);
    if (startSec[section.index] !== undefined) sectionStart = startSec[section.index]; // the timeline's own (frame) start
    let at = sectionStart;
    for (const s of section.sentences) {
      const length = timed ? s.durationSec! : (total * Math.max(1, wordCount(s.text))) / Math.max(1, words);
      const parts = cueTexts(s.text);
      const chars = parts.reduce((t, p) => t + p.length, 0) || 1;
      let t = at;
      for (const p of parts) {
        const d = (length * p.length) / chars;
        cues.push({ start: t, end: t + d, text: p });
        t += d;
      }
      at += length + (timed ? vo.gapSec : 0);
    }
    sectionStart += total;
  }
  return cues;
}

const stamp = (sec: number) => {
  const ms = Math.max(0, Math.round(sec * 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(ms / 3_600_000))}:${two(Math.floor(ms / 60_000) % 60)}:${two(Math.floor(ms / 1000) % 60)},${String(ms % 1000).padStart(3, "0")}`;
};

export function toSrt(cues: Cue[]) {
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join("\n");
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R12: SRT captions timed from the sentence takes (word count for uploads; Whisper later, Q2).
// Impact     : New pure module.
