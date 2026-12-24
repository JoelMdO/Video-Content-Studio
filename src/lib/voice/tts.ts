import { wordCount } from "../pipeline";
import { silentWav } from "./audio";
import { voiceEngineUrl, voiceIsMocked } from "./engine";
import { getVoiceSettings, pickReference, type ReferenceLang } from "./settings";

const TAKE_TIMEOUT_MS = 3 * 60_000;
export const MOCK_WORDS_PER_SEC = 2.5; // 150 words per minute

export type Take = { data: Buffer; durationSec: number; model: string };

/**
 * One take of one sentence in Joel's cloned voice (only the local engine URL is called).
 * A silent take whose length follows the word count when AI_PROVIDER=mock.
 */
export async function speak(text: string, language: string, signal?: AbortSignal, referenceLang?: ReferenceLang): Promise<Take> {
  if (voiceIsMocked()) {
    const durationSec = Math.max(0.6, wordCount(text) / MOCK_WORDS_PER_SEC);
    return { data: silentWav(durationSec), durationSec, model: "mock" };
  }
  const base = voiceEngineUrl();
  const v = getVoiceSettings();
  // R7: the reference chosen for the voiceover (its own language by default), else the other language's
  const picked = pickReference(referenceLang ?? (language === "es" ? "es" : "en"));
  if (!picked) throw new Error("Add your voice reference in Settings first: takes are spoken in your cloned voice.");
  const reference = picked.file;
  let res: Response;
  try {
    res = await fetch(`${base}/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, language, reference, exaggeration: v.exaggeration, cfgWeight: v.cfgWeight, watermark: v.watermark }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TAKE_TIMEOUT_MS)]) : AbortSignal.timeout(TAKE_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (e) {
    if (signal?.aborted) throw new Error("Stopped: the take was cancelled.");
    const why = e instanceof Error && e.name === "TimeoutError" ? "it took longer than 3 minutes" : e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e);
    throw new Error(`Voice engine (${base}) is not reachable: ${why}. Start it on the Voiceover board.`);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(`Voice engine (${base}) could not speak the sentence (${res.status}): ${body.error || "no details"}.`);
  }
  const data = Buffer.from(await res.arrayBuffer());
  const durationSec = Number(res.headers.get("x-duration"));
  if (!data.length || !Number.isFinite(durationSec)) throw new Error(`Voice engine (${base}) returned no audio.`);
  return { data, durationSec, model: "chatterbox-mlx" };
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R3/R7: a take per sentence from the voice engine, with errors that name it.
// Impact     : New module; mock takes are silent WAVs so tests need no engine. Refused without a voice reference
//              (never the engine's default voice).
//              004 R7: the reference is picked per language (referenceLang, else the take's language), falling back to the other one.
