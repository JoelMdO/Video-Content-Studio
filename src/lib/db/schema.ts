import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  sourceUrl: text("source_url"),
  language: text("language").notNull().default("en"),
  sourceProjectId: text("source_project_id"), // set on a Spanish version: the English project it was made from
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

/**
 * Every output of every pipeline step, versioned. The latest version of a step is the current one.
 * status: "draft" (AI or edited, not yet approved) | "approved"
 */
export const stepVersions = sqliteTable("step_versions", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  step: text("step").notNull(),
  version: integer("version").notNull(),
  status: text("status").notNull().default("draft"),
  data: text("data").notNull(), // JSON
  source: text("source").notNull().default("ai"), // ai | edit | import
  model: text("model"),
  prompt: text("prompt"),
  createdAt: integer("created_at").notNull(),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(), // JSON
});

/**
 * Files of a project (images, videos; audio later). `path` is relative to the project folder.
 * role: sketch | final | render. ref: the shot code the file belongs to (e.g. S03-02).
 * source: ai | upload | drop | render.
 */
export const media = sqliteTable("media", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  kind: text("kind").notNull(), // image | video
  role: text("role").notNull(),
  ref: text("ref").notNull(),
  path: text("path").notNull(),
  mime: text("mime").notNull(),
  bytes: integer("bytes").notNull(),
  source: text("source").notNull(),
  model: text("model"),
  prompt: text("prompt"),
  createdAt: integer("created_at").notNull(),
});

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 004 Spanish version: projects.sourceProjectId (nullable).
// Impact     : Added by src/lib/db/index.ts on start; null for every project that is not a Spanish version.
