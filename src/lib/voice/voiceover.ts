import path from "node:path";
import { STEP_SCHEMAS, type VoiceSection, type Voiceover } from "../pipeline";
import { getProject, getStep, getSteps, requireApprovedAssets, saveStep } from "../projects";
import { MAX_AUDIO_BYTES, getMedia, mediaFolder, newMediaName, resolveMediaPath, storeBuffer, storeExisting, storeStream, validateAudioUpload } from "../assets/media";
import { durationOf, mixSection, normaliseRecording } from "./audio";
import { splitSentences } from "./sentences";
import { pickReference } from "./settings";
import { speak } from "./tts";

const ref = (index: number) => `VO-${String(index + 1).padStart(2, "0")}`;

/** The voiceover of a project; refused (like every voiceover action) until the visual assets are approved. */
export function requireVoiceover(projectId: string) {
  requireApprovedAssets(projectId);
  const cur = getStep(projectId, "voiceover");
  if (!cur) throw new Error("Start the voiceover first.");
  return cur;
}

function requireDraft(projectId: string) {
  const cur = requireVoiceover(projectId);
  if (cur.status === "approved") throw new Error("The voiceover is approved: reopen it to change it.");
  return cur;
}

function sectionOf(vo: Voiceover, index: number) {
  const s = vo.sections.find((x) => x.index === index);
  if (!s) throw new Error(`Unknown section ${index + 1}.`);
  return s;
}

/**
 * Changes one section of the latest version and saves a new version. Reads the latest data right before writing
 * (no await in between), so a slow take never overwrites a change made meanwhile.
 */
function updateSection(projectId: string, index: number, patch: (s: VoiceSection) => VoiceSection, source: "ai" | "edit", model?: string) {
  const { data } = requireDraft(projectId);
  sectionOf(data, index);
  saveStep(projectId, "voiceover", { ...data, sections: data.sections.map((s) => (s.index === index ? patch(s) : s)) }, source, { model });
}

/** One voiceover section per script section, one sentence per sentence. Takes of unchanged sentences are kept. */
export function startVoiceover(projectId: string) {
  requireApprovedAssets(projectId);
  const project = getProject(projectId)!;
  const scriptStep = getSteps(projectId).script;
  if (scriptStep?.status !== "approved") throw new Error("Approve the script first: the voiceover speaks the approved script.");
  const script = STEP_SCHEMAS.script.parse(scriptStep.data);
  const prev = getStep(projectId, "voiceover");
  if (prev?.status === "approved") throw new Error("The voiceover is approved: reopen it to rebuild it.");
  const sections: VoiceSection[] = script.sections.map((sec, index) => {
    const texts = splitSentences(sec.narration, project.language);
    const old = prev?.data.sections.find((x) => x.index === index);
    const same = !!old && old.sentences.length === texts.length && old.sentences.every((s, k) => s.text === texts[k]);
    if (old && same) return { ...old, title: sec.beatTitle };
    const takes = new Map((old?.sentences ?? []).filter((s) => s.takeId).map((s) => [s.text, s]));
    return {
      index, title: sec.beatTitle,
      sentences: texts.map((text) => ({ text, takeId: takes.get(text)?.takeId, durationSec: takes.get(text)?.durationSec })),
      // an upload is Joel's own recording: kept; a mix of changed takes is not
      uploadId: old?.uploadId, audioId: old?.uploadId ? old.audioId : undefined, durationSec: old?.uploadId ? old.durationSec : undefined,
    };
  });
  saveStep(projectId, "voiceover", { gapSec: prev?.data.gapSec ?? 0.3, referenceLang: prev?.data.referenceLang, sections, fitted: {} }, "edit");
}

/** R7: which language's voice reference the next takes use (Joel may pick English for a Spanish video). Takes already made stay. */
export function setReferenceLang(projectId: string, lang: "en" | "es") {
  const { data } = requireDraft(projectId);
  saveStep(projectId, "voiceover", { ...data, referenceLang: lang }, "edit");
}

function fileOf(projectId: string, mediaId: string) {
  const row = getMedia(projectId, mediaId);
  const file = row ? resolveMediaPath(row) : null;
  if (!file) throw new Error(`The audio file ${mediaId} is missing.`);
  return file;
}

/** Mixes the section's takes into one file (when every sentence has one); the upload, if any, stays in charge. */
async function mixTakes(projectId: string, index: number) {
  const { data } = requireDraft(projectId);
  const section = sectionOf(data, index);
  if (section.uploadId || section.sentences.some((s) => !s.takeId)) return;
  const out = path.join(mediaFolder(projectId), newMediaName(".wav"));
  await mixSection(section.sentences.map((s) => fileOf(projectId, s.takeId!)), data.gapSec, out);
  const durationSec = await durationOf(out);
  const audioId = storeExisting({ projectId, role: "voice-section", ref: ref(index), source: "mix", ext: ".wav" }, out, "audio/wav", "audio");
  const takes = section.sentences.map((s) => s.takeId).join(",");
  // only if the takes did not change while mixing
  updateSection(projectId, index, (s) => (s.uploadId || s.sentences.map((x) => x.takeId).join(",") !== takes ? s : { ...s, audioId, durationSec }), "edit");
}

/**
 * R3: speaks the section's sentences that have no take yet (all of them with `redo`), one at a time, then mixes the
 * section. R7: when the engine fails, the takes made so far are kept and the error names the voice engine.
 */
export async function generateSection(projectId: string, index: number, opts: { redo?: boolean; signal?: AbortSignal } = {}) {
  const { data } = requireDraft(projectId);
  const section = sectionOf(data, index);
  const language = getProject(projectId)!.language;
  const made: Record<number, { takeId: string; durationSec: number; text: string }> = {};
  let model = "";
  const save = () => {
    if (Object.keys(made).length === 0) return;
    updateSection(projectId, index, (s) => ({
      ...s,
      sentences: s.sentences.map((x, k) => (made[k] && made[k].text === x.text ? { ...x, takeId: made[k].takeId, durationSec: made[k].durationSec } : x)),
      audioId: s.uploadId ? s.audioId : undefined, durationSec: s.uploadId ? s.durationSec : undefined,
    }), "ai", model);
  };
  try {
    for (const [k, sentence] of section.sentences.entries()) {
      if (sentence.takeId && !opts.redo) continue;
      if (opts.signal?.aborted) throw new Error("Stopped: the voiceover was cancelled.");
      const take = await speak(sentence.text, language, opts.signal, data.referenceLang);
      model = take.model;
      const takeId = storeBuffer({ projectId, role: "voice-take", ref: `${ref(index)}-${String(k + 1).padStart(2, "0")}`, source: "ai", ext: ".wav", model: take.model, prompt: sentence.text }, take.data, "audio/wav", "audio");
      made[k] = { takeId, durationSec: take.durationSec, text: sentence.text };
    }
  } catch (e) {
    try { save(); } catch (saveError) { console.error("[voiceover] partial takes not saved: %s", (saveError as Error).message); }
    throw e; // the engine's own error, not a later save refusal
  }
  save(); // keep what was made, even when a later sentence failed
  await mixTakes(projectId, index);
}

/** R4: a new take of one sentence; the section is mixed again. */
export async function retakeSentence(projectId: string, index: number, sentence: number, signal?: AbortSignal) {
  const { data } = requireDraft(projectId);
  const s = sectionOf(data, index).sentences[sentence];
  if (!s) throw new Error(`Unknown sentence ${sentence + 1} in section ${index + 1}.`);
  const take = await speak(s.text, getProject(projectId)!.language, signal, data.referenceLang);
  const takeId = storeBuffer({ projectId, role: "voice-take", ref: `${ref(index)}-${String(sentence + 1).padStart(2, "0")}`, source: "ai", ext: ".wav", model: take.model, prompt: s.text }, take.data, "audio/wav", "audio");
  updateSection(projectId, index, (sec) => ({
    ...sec,
    sentences: sec.sentences.map((x, k) => (k === sentence && x.text === s.text ? { ...x, takeId, durationSec: take.durationSec } : x)),
    audioId: sec.uploadId ? sec.audioId : undefined, durationSec: sec.uploadId ? sec.durationSec : undefined,
  }), "ai", take.model);
  await mixTakes(projectId, index);
}

/** R5: Joel's own recording for a section; it is used instead of the takes until he removes it. */
export async function uploadSection(projectId: string, index: number, body: ReadableStream<Uint8Array>, file: { name: string; type: string; size: number }) {
  const { data } = requireDraft(projectId);
  sectionOf(data, index);
  const type = validateAudioUpload(file);
  const uploadId = await storeStream({ projectId, role: "voice-upload", ref: ref(index), source: "upload", ext: path.extname(file.name).toLowerCase() }, body, type, MAX_AUDIO_BYTES);
  const out = path.join(mediaFolder(projectId), newMediaName(".wav"));
  await normaliseRecording(fileOf(projectId, uploadId), out);
  const durationSec = await durationOf(out);
  const audioId = storeExisting({ projectId, role: "voice-section", ref: ref(index), source: "mix", ext: ".wav" }, out, "audio/wav", "audio");
  updateSection(projectId, index, (s) => ({ ...s, uploadId, audioId, durationSec }), "edit");
}

/** Back to the generated takes for a section. */
export async function clearUpload(projectId: string, index: number) {
  updateSection(projectId, index, (s) => ({ ...s, uploadId: undefined, audioId: undefined, durationSec: undefined }), "edit");
  await mixTakes(projectId, index);
}

/** What the voiceover board shows: every step (the voiceover among them). */
export function voiceoverView(projectId: string) {
  requireVoiceover(projectId);
  return { steps: getSteps(projectId) };
}

/** R7: the reference the next takes will use, for the board's note. Null when no reference is saved at all. */
export function referenceInUse(projectId: string) {
  const project = getProject(projectId);
  const vo = getStep(projectId, "voiceover");
  const wanted = vo?.data.referenceLang ?? (project?.language === "es" ? "es" : "en");
  const picked = pickReference(wanted);
  return { wanted, using: picked?.lang ?? null, fallback: picked?.fallback ?? false };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a voiceover: sentence takes in Joel's cloned voice, re-takes, uploads, section mixes (R3-R5, R7).
// Impact     : New module. Writes the "voiceover" step and audio media rows; refused until the assets are approved
//              and while the voiceover is approved.
//              004 R7: the voiceover keeps referenceLang (setReferenceLang); takes are cloned from that language's reference;
//              referenceInUse tells the board which reference is used and whether it is a fallback.
