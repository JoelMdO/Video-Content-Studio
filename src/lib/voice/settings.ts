import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { DATA_DIR, ensureDir } from "../config";
import { db, schema } from "../db";
import { durationOf, toReference } from "./audio";

/** Voice settings, stored apart from the model settings (settings key "voice"). */
export const VoiceSettingsSchema = z.object({
  exaggeration: z.number().min(0).max(1).default(0.5), // how expressive the voice is
  cfgWeight: z.number().min(0).max(1).default(0.5), // lower is slower and more deliberate
  watermark: z.boolean().default(true), // Resemble's inaudible Perth watermark: on by default (Joel confirmed 2026-12-23)
  referenceName: z.string().max(200).optional(),
  referenceSec: z.number().optional(),
});
export type VoiceSettings = z.infer<typeof VoiceSettingsSchema>;

export const MIN_REFERENCE_SEC = 5;
export const MAX_REFERENCE_SEC = 60;
export const referencePath = () => path.join(DATA_DIR, "voice", "reference.wav");

export function getVoiceSettings(): VoiceSettings {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, "voice")).get();
  const parsed = VoiceSettingsSchema.safeParse(row ? JSON.parse(row.value) : {});
  const s = parsed.success ? parsed.data : VoiceSettingsSchema.parse({});
  // the recording is the truth: settings without the file mean no reference
  return fs.existsSync(referencePath()) ? s : { ...s, referenceName: undefined, referenceSec: undefined };
}

export function saveVoiceSettings(s: VoiceSettings) {
  const value = JSON.stringify(VoiceSettingsSchema.parse(s));
  db.insert(schema.settings).values({ key: "voice", value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } }).run();
}

/** R2: turns an uploaded recording (already saved at `upload`) into the voice reference, if it is 5 to 60 s long. */
export async function setReference(upload: string, name: string) {
  const sec = await durationOf(upload).catch(() => NaN);
  if (!Number.isFinite(sec)) throw new Error(`"${name}" could not be read as audio.`);
  if (sec < MIN_REFERENCE_SEC || sec > MAX_REFERENCE_SEC) {
    throw new Error(`The voice reference must be ${MIN_REFERENCE_SEC} to ${MAX_REFERENCE_SEC} seconds long; "${name}" is ${sec.toFixed(1)} s.`);
  }
  ensureDir(path.dirname(referencePath()));
  const tmp = `${referencePath()}.tmp.wav`;
  await toReference(upload, tmp);
  fs.renameSync(tmp, referencePath());
  saveVoiceSettings({ ...getVoiceSettings(), referenceName: name.slice(0, 200), referenceSec: Math.round(sec * 10) / 10 });
  console.log("[voiceSettings] reference saved, %ss", sec.toFixed(1));
  return getVoiceSettings();
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R2: the voice reference recording and voice style settings.
// Impact     : New module; the reference lives at DATA_DIR/voice/reference.wav (24 kHz mono, at most 60 s).
