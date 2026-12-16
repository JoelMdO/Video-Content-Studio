import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  sourceUrl: text("source_url"),
  language: text("language").notNull().default("en"),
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
