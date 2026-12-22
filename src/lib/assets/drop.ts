import fs from "node:fs";
import path from "node:path";
import { codeFromFileName, missingCodes, type AssetShot } from "../pipeline";
import { dropFolder, mediaTypeOf, storeMoved } from "./media";
import { requireAssets, updateShots } from "./store";

/** A file still being copied changes all the time; wait until it has been quiet this long. */
export const DROP_SETTLE_MS = 2000;

export type Unmatched = { name: string; reason: string };

/** Files in the drop folder that no shot of this project claims (settled or not), with the reason. */
export function listUnmatched(projectId: string): Unmatched[] {
  const codes = new Set(requireAssets(projectId).data.shots.map((s) => s.code));
  const out: Unmatched[] = [];
  for (const entry of fs.readdirSync(dropFolder(projectId), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    const code = codeFromFileName(entry.name);
    if (!code || !codes.has(code)) out.push({ name: entry.name, reason: code ? `no shot ${code} in this project` : "the name does not start with a shot code like S03-02" });
    else if (!mediaTypeOf(entry.name)) out.push({ name: entry.name, reason: "not an image or video file" });
  }
  return out;
}

/**
 * Picks up the project's drop folder: a file whose name starts with one of this project's shot codes
 * is moved into media/, recorded as that shot's final file and linked. Everything else is left where
 * it is and listed. Safe to call often.
 */
export function scanDrop(projectId: string) {
  const { data } = requireAssets(projectId);
  const codes = new Set(data.shots.map((s) => s.code));
  const dir = dropFolder(projectId);
  const linked: Record<string, string> = {}; // code -> media id (the last file wins)

  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    const code = codeFromFileName(entry.name);
    const type = mediaTypeOf(entry.name);
    if (!code || !codes.has(code) || !type) continue;
    if (Date.now() - fs.statSync(full).mtimeMs < DROP_SETTLE_MS) continue; // still being copied
    try {
      linked[code] = storeMoved({ projectId, role: "final", ref: code, source: "drop", ext: path.extname(entry.name).toLowerCase() }, full, type);
    } catch {
      // the file vanished or is locked; the next scan tries again
    }
  }

  const patches = Object.fromEntries(Object.entries(linked).map(([code, mediaId]) => [code, (s: AssetShot) => ({ ...s, finalId: mediaId })]));
  if (Object.keys(patches).length) updateShots(projectId, patches);
  return { linked: Object.keys(linked), unmatched: listUnmatched(projectId), checklist: missingCodes(requireAssets(projectId).data) };
}
