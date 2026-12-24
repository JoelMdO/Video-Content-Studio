import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import path from "node:path";
import { DATA_DIR, ensureDir } from "../config";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as { __studioDb?: ReturnType<typeof create> };

function create() {
  ensureDir(DATA_DIR);
  const sqlite = new Database(path.join(DATA_DIR, "studio.db"));
  sqlite.pragma("journal_mode = WAL");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      source_url TEXT,
      language TEXT NOT NULL DEFAULT 'en',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS step_versions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      step TEXT NOT NULL,
      version INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      data TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'ai',
      model TEXT,
      prompt TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_step_versions ON step_versions(project_id, step, version);
    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      role TEXT NOT NULL,
      ref TEXT NOT NULL,
      path TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      source TEXT NOT NULL,
      model TEXT,
      prompt TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_media_project ON media(project_id, ref);
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  // 004: a Spanish version points at the project it was made from (added to databases made before it)
  const cols = sqlite.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "source_project_id")) sqlite.exec("ALTER TABLE projects ADD COLUMN source_project_id TEXT");
  return drizzle(sqlite, { schema });
}

export const db = globalForDb.__studioDb ?? (globalForDb.__studioDb = create());
export { schema };

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 004 Spanish version: projects.source_project_id links a Spanish version to its English project.
// Impact     : The column is added once to an existing database (nullable, existing projects get null).
