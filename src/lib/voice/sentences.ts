import { wordCount } from "../pipeline";

const MAX_SENTENCE_CHARS = 400; // the engine is steadier on short inputs; long ones split at commas

/**
 * Splits narration into sentences (Intl.Segmenter, so "e.g." and decimals stay whole). Fragments of one word join
 * the sentence before them; a sentence over 400 characters splits at its commas.
 */
export function splitSentences(text: string, language = "en"): string[] {
  const seg = new Intl.Segmenter(language, { granularity: "sentence" });
  const out: string[] = [];
  for (const { segment } of seg.segment(text.replace(/\s+/g, " ").trim())) {
    const s = segment.trim();
    if (!s) continue;
    if (out.length && wordCount(s) < 2) out[out.length - 1] += ` ${s}`;
    else out.push(s);
  }
  return out.flatMap((s) => (s.length <= MAX_SENTENCE_CHARS ? [s] : splitLong(s)));
}

function splitLong(s: string) {
  const parts: string[] = [];
  let cur = "";
  for (const piece of s.split(/(?<=,)\s+/)) {
    if (cur && (cur + " " + piece).length > MAX_SENTENCE_CHARS) { parts.push(cur); cur = piece; }
    else cur = cur ? `${cur} ${piece}` : piece;
  }
  if (cur) parts.push(cur);
  return parts;
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R3: one take per sentence.
// Impact     : New pure module.
