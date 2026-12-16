import { connection } from "next/server";
import { checkOllama } from "@/lib/ai/router";
import { getSettings } from "@/lib/settings";
import { DATA_DIR } from "@/lib/config";

export async function GET() {
  await connection();
  const s = getSettings();
  const localModels = Array.from(new Set(Object.values(s.models).filter((m) => m.provider === "ollama").map((m) => m.model)));
  const ollama = await checkOllama(localModels[0] || "qwen3.5:4b");
  const missing = localModels.filter((m) => !ollama.models.some((x) => x === m || x === `${m}:latest`));
  return Response.json({ dataDir: DATA_DIR, ollama: { running: ollama.running, missing }, usesOllama: localModels.length > 0 });
}
