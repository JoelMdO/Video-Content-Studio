import path from "node:path";
import fs from "node:fs";

/**
 * Where all project data lives: the SQLite database and every media file.
 * Point DATA_DIR at the external SSD, e.g. /Volumes/StudioSSD/content-studio-data
 */
export const DATA_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.DATA_DIR || path.join(process.cwd(), "data"));

export function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function projectDir(projectId: string) {
  return ensureDir(path.join(DATA_DIR, "projects", projectId));
}

export const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || "http://localhost:11434";
export const DEFAULT_LOCAL_MODEL = process.env.OLLAMA_MODEL || "qwen3.5:4b";
export const DEFAULT_CLAUDE_MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";

