import { z } from "zod";

/** Pure template definitions: used by the board (forms, defaults), the server (validation) and Remotion (props). */
export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;

export const TEMPLATE_NAMES = ["title-card", "quote", "list", "stat"] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

export type FieldDef = { key: string; label: string; required: boolean; multiline?: boolean };

export const TEMPLATES: Record<TemplateName, { label: string; fields: FieldDef[] }> = {
  "title-card": { label: "Title card", fields: [{ key: "title", label: "Title", required: true }, { key: "subtitle", label: "Subtitle", required: false }] },
  quote: { label: "Quote", fields: [{ key: "quote", label: "Quote", required: true, multiline: true }, { key: "attribution", label: "Attribution", required: false }] },
  list: { label: "List", fields: [{ key: "heading", label: "Heading", required: false }, { key: "items", label: "Items (one per line, 1 to 6)", required: true, multiline: true }] },
  stat: { label: "Stat", fields: [{ key: "value", label: "Value", required: true }, { key: "label", label: "Label", required: true }, { key: "context", label: "Context", required: false }] },
};

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).optional().default("");

const FIELD_SCHEMAS = {
  "title-card": z.object({ title: text(120), subtitle: optText(160) }),
  quote: z.object({ quote: text(400), attribution: optText(120) }),
  list: z.object({
    heading: optText(120),
    items: z.string().transform((s) => s.split("\n").map((x) => x.trim()).filter(Boolean)).pipe(z.array(z.string().max(120)).min(1, "Add at least one item").max(6, "A list takes at most 6 items")),
  }),
  stat: z.object({ value: text(30), label: text(120), context: optText(160) }),
} as const;

export function isTemplateName(n: string): n is TemplateName {
  return (TEMPLATE_NAMES as readonly string[]).includes(n);
}

/** Checks Joel's fields for a template and returns them cleaned (list items as an array). Throws a readable message. */
export function parseFields(name: string, fields: Record<string, string>) {
  if (!isTemplateName(name)) throw new Error(`Unknown template "${name}". Use one of: ${TEMPLATE_NAMES.join(", ")}.`);
  const r = FIELD_SCHEMAS[name].safeParse(fields);
  if (!r.success) throw new Error(`Template "${name}": ${r.error.issues.map((i) => `${i.path.join(".") || "fields"} ${i.message}`).join("; ")}`);
  return r.data as Record<string, string | string[]>;
}

/** Fields prefilled from the shot's on-screen text and visual. */
export function defaultFields(name: TemplateName, shot: { onScreenText: string; visual: string }): Record<string, string> {
  const t = shot.onScreenText.trim();
  const v = shot.visual.trim();
  const first = (v.split(/(?<=[.!?])\s+/)[0] || v).slice(0, 100);
  switch (name) {
    case "title-card": return { title: t || first, subtitle: t ? first : "" };
    case "quote": return { quote: t || v.slice(0, 300), attribution: "" };
    case "list": {
      const parts = t.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
      return { heading: "", items: (parts.length ? parts : [t || first]).slice(0, 6).join("\n") };
    }
    case "stat": {
      const m = /\d[\d.,]*\s?(?:%|[a-zA-Z]{1,4})?/.exec(t);
      if (!m) return { value: t || "0", label: first, context: "" };
      return { value: m[0].trim(), label: t.replace(m[0], "").replace(/\s+/g, " ").trim() || first, context: "" };
    }
  }
}

export function framesFor(durationSec: number) {
  return Math.max(1, Math.round(durationSec * FPS));
}
