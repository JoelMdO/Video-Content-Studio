import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { DATA_DIR, ensureDir } from "../config";
import { db, schema } from "../db";
import { durationOf, toReference } from "./audio";

/** The languages a voice reference can be saved for. */
export const REFERENCE_LANGS = ["en", "es"] as const;
export type ReferenceLang = (typeof REFERENCE_LANGS)[number];
const ReferenceInfo = z.object({ name: z.string().max(200), sec: z.number() });

/** Voice settings, stored apart from the model settings (settings key "voice"). */
export const VoiceSettingsSchema = z.object({
  exaggeration: z.number().min(0).max(1).default(0.5), // how expressive the voice is
  cfgWeight: z.number().min(0).max(1).default(0.5), // lower is slower and more deliberate
  watermark: z.boolean().default(true), // Resemble's inaudible Perth watermark: on by default (Joel confirmed 2026-12-23)
  references: z.object({ en: ReferenceInfo.optional(), es: ReferenceInfo.optional() }).default({}),
});
export type VoiceSettings = z.infer<typeof VoiceSettingsSchema>;

export const MIN_REFERENCE_SEC = 5;
export const MAX_REFERENCE_SEC = 60;
const LEGACY_REFERENCE = () => path.join(DATA_DIR, "voice", "reference.wav"); // Phase 4a kept one reference: it is the English one

/** Where the reference of a language is saved. */
export const referencePath = (lang: ReferenceLang = "en") => path.join(DATA_DIR, "voice", `reference-${lang}.wav`);

/** The saved reference file of a language, or null when there is none. */
export function referenceFile(lang: ReferenceLang) {
  if (fs.existsSync(referencePath(lang))) return referencePath(lang);
  return lang === "en" && fs.existsSync(LEGACY_REFERENCE()) ? LEGACY_REFERENCE() : null;
}

/**
 * R7: the reference used for a voiceover that wants `wanted`: that one when it is saved, else the other language's
 * (fallback: true, so the board can say the accent may differ), else null.
 */
export function pickReference(wanted: ReferenceLang): { lang: ReferenceLang; file: string; fallback: boolean } | null {
  const own = referenceFile(wanted);
  if (own) return { lang: wanted, file: own, fallback: false };
  const other = REFERENCE_LANGS.find((l) => l !== wanted)!;
  const file = referenceFile(other);
  return file ? { lang: other, file, fallback: true } : null;
}

export function getVoiceSettings(): VoiceSettings {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, "voice")).get();
  const raw = row ? (JSON.parse(row.value) as Record<string, unknown>) : {};
  const parsed = VoiceSettingsSchema.safeParse(raw);
  const s = parsed.success ? parsed.data : VoiceSettingsSchema.parse({});
  // a Phase 4a reference (referenceName / referenceSec) is the English one
  if (!s.references.en && typeof raw.referenceName === "string" && typeof raw.referenceSec === "number") {
    s.references = { ...s.references, en: { name: raw.referenceName, sec: raw.referenceSec } };
  }
  // the recording is the truth: settings without the file mean no reference
  const references: VoiceSettings["references"] = {};
  for (const lang of REFERENCE_LANGS) if (s.references[lang] && referenceFile(lang)) references[lang] = s.references[lang];
  return { ...s, references };
}

export function saveVoiceSettings(s: VoiceSettings) {
  const value = JSON.stringify(VoiceSettingsSchema.parse(s));
  db.insert(schema.settings).values({ key: "voice", value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } }).run();
}

/** R2, R8: turns an uploaded recording (already saved at `upload`) into the reference of `lang`, if it is 5 to 60 s long. */
export async function setReference(upload: string, name: string, lang: ReferenceLang = "en") {
  const sec = await durationOf(upload).catch(() => NaN);
  if (!Number.isFinite(sec)) throw new Error(`"${name}" could not be read as audio.`);
  if (sec < MIN_REFERENCE_SEC || sec > MAX_REFERENCE_SEC) {
    throw new Error(`The voice reference must be ${MIN_REFERENCE_SEC} to ${MAX_REFERENCE_SEC} seconds long; "${name}" is ${sec.toFixed(1)} s. Trim it to 15-30 s and upload it again.`);
  }
  ensureDir(path.dirname(referencePath(lang)));
  const tmp = `${referencePath(lang)}.tmp.wav`;
  await toReference(upload, tmp);
  fs.renameSync(tmp, referencePath(lang));
  if (lang === "en") fs.rmSync(LEGACY_REFERENCE(), { force: true }); // the new English file replaces the Phase 4a one
  const cur = getVoiceSettings();
  saveVoiceSettings({ ...cur, references: { ...cur.references, [lang]: { name: name.slice(0, 200), sec: Math.round(sec * 10) / 10 } } });
  console.log("[voiceSettings] %s reference saved, %ss", lang, sec.toFixed(1));
  return getVoiceSettings();
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R2: the voice reference recording and voice style settings.
// Impact     : New module; the reference lives at DATA_DIR/voice/reference.wav (24 kHz mono, at most 60 s).
//              004 (R7, R8): one reference per language (reference-en.wav, reference-es.wav); the Phase 4a reference.wav is
//              read as the English one; pickReference falls back to the other language with fallback: true.
