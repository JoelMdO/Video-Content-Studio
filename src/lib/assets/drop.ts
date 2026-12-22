import fs from "node:fs";
import path from "node:path";
import { codeFromFileName, missingCodes, type AssetShot } from "../pipeline";
import { dropFolder, mediaTypeOf, storeMoved } from "./media";
import { requireAssets, updateShots } from "./store";

export type Unmatched = { name: string; reason: string };

// A file counts as fully copied once two scans in a row saw the same size and modified time.
const seen = new Map<string, { size: number; mtimeMs: number; settled: boolean }>();

type DropFile = { name: string; full: string; code: string | null; typed: boolean };

function readDrop(projectId: string): DropFile[] {
  const dir = dropFolder(projectId);
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => ({ name: e.name, full: path.join(dir, e.name), code: codeFromFileName(e.name), typed: !!mediaTypeOf(e.name) }));
}

/**
 * Files in the drop folder that were not linked, with the reason, and the names of matching files
 * that wait (still being copied, or assets are approved and must be reopened first).
 */
export function listDrop(projectId: string) {
  const { data, status } = requireAssets(projectId);
  const codes = new Set(data.shots.map((s) => s.code));
  const unmatched: Unmatched[] = [];
  const waiting: string[] = [];
  for (const f of readDrop(projectId)) {
    if (!f.code || !codes.has(f.code)) unmatched.push({ name: f.name, reason: f.code ? `no shot ${f.code} in this project` : "the name does not start with a shot code like S03-02" });
    else if (!f.typed) unmatched.push({ name: f.name, reason: "not an image or video file" });
    else if (status === "draft" && seen.get(f.full)?.settled) unmatched.push({ name: f.name, reason: `duplicate code: a newer file for ${f.code} was linked` });
    else waiting.push(f.name);
  }
  return { unmatched, waiting };
}

export const listUnmatched = (projectId: string) => listDrop(projectId).unmatched;

/**
 * Picks up the project's drop folder: a file whose name starts with one of this project's shot codes
 * is moved into media/, recorded as that shot's final file and linked. Everything else is left where
 * it is and listed. Does nothing while the assets are approved (reopen them first). With several
 * files for one code the newest is linked and the others stay, listed as duplicates.
 */
export function scanDrop(projectId: string) {
  const { data, status } = requireAssets(projectId);
  const codes = new Set(data.shots.map((s) => s.code));
  const files = readDrop(projectId).filter((f) => f.code && codes.has(f.code) && f.typed);

  const now = new Map<string, { size: number; mtimeMs: number; settled: boolean; mtime: number }>();
  for (const f of files) {
    let st: fs.Stats;
    try { st = fs.statSync(f.full); } catch { continue; }
    const prev = seen.get(f.full);
    now.set(f.full, { size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtimeMs, settled: !!prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs });
  }
  for (const k of [...seen.keys()]) if (k.startsWith(dropFolder(projectId) + path.sep) && !now.has(k)) seen.delete(k);
  for (const [k, v] of now) seen.set(k, { size: v.size, mtimeMs: v.mtimeMs, settled: v.settled });

  const linked: Record<string, string> = {};
  const sourceMtime: Record<string, number> = {};
  if (status === "draft") {
    const newest = new Map<string, DropFile>();
    for (const f of files) {
      const v = now.get(f.full);
      if (!v?.settled) continue;
      const cur = newest.get(f.code!);
      if (!cur || v.mtime > now.get(cur.full)!.mtime || (v.mtime === now.get(cur.full)!.mtime && f.name > cur.name)) newest.set(f.code!, f);
    }
    for (const [code, f] of newest) {
      // a file that is not newer than the one already linked from the drop folder is a duplicate: leave it
      const done = data.shots.find((x) => x.code === code)?.finalSourceMtime;
      const m = now.get(f.full)!.mtime;
      if (done !== undefined && m <= done) continue;
      try {
        linked[code] = storeMoved({ projectId, role: "final", ref: code, source: "drop", ext: path.extname(f.name).toLowerCase() }, f.full, mediaTypeOf(f.name)!);
        sourceMtime[code] = m;
        seen.delete(f.full);
      } catch {
        // the file vanished or is locked; the next scan tries again
      }
    }
  }

  
  if (Object.keys(linked).length) {
    const patches = Object.fromEntries(Object.entries(linked).map(([code, mediaId]) => [code, (s: AssetShot) => ({ ...s, finalId: mediaId, finalSourceMtime: sourceMtime[code] })]));
    updateShots(projectId, patches);
  }
  const { unmatched, waiting } = listDrop(projectId);
  return { linked: Object.keys(linked), unmatched, waiting, blocked: status === "approved" && files.length > 0, checklist: missingCodes(requireAssets(projectId).data) };
}
