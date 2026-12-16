import { z } from "zod";
import { OLLAMA_BASE_URL } from "../config";

const NUM_CTX = Number(process.env.OLLAMA_NUM_CTX || 16384);
const STALL_MS = Number(process.env.OLLAMA_STALL_SECONDS || 180) * 1000;

/**
 * Structured generation through Ollama's native API.
 * - stream: true, so response headers arrive at once (no fetch "Headers Timeout" on long generations)
 * - think: false by default (set OLLAMA_THINK=1 to let Qwen reason first: better but much slower)
 * - num_ctx raised so a whole article fits (Ollama's default context is small)
 * - the JSON schema is enforced by Ollama's `format`
 */
export async function ollamaStructured<S extends z.ZodType>(model: string, schema: S, system: string, prompt: string): Promise<z.infer<S>> {
  const jsonSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  delete jsonSchema.$schema;
  const fullSystem = `${system}\n\nAnswer with JSON only, matching this schema:\n${JSON.stringify(jsonSchema)}`;

  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const raw = await chat(model, fullSystem, prompt, jsonSchema, process.env.OLLAMA_THINK === "1");
      return schema.parse(JSON.parse(extractJson(raw)));
    } catch (e) {
      lastError = e;
      if (e instanceof OllamaConnectionError) break; // retrying will not help
    }
  }
  const msg = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Local model failed: ${msg}`);
}

class OllamaConnectionError extends Error {}

async function chat(model: string, system: string, prompt: string, format: unknown, think: boolean): Promise<string> {
  const controller = new AbortController();
  let stall = setTimeout(() => controller.abort(), STALL_MS);
  const bump = () => { clearTimeout(stall); stall = setTimeout(() => controller.abort(), STALL_MS); };

  let res: Response;
  try {
    res = await fetch(`${OLLAMA_BASE_URL.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: true,
        think,
        format,
        keep_alive: "30m",
        options: { num_ctx: NUM_CTX, temperature: 0.6 },
        messages: [
          { role: "system", content: system },
          { role: "user", content: prompt },
        ],
      }),
    });
  } catch (e) {
    clearTimeout(stall);
    throw new OllamaConnectionError(`Cannot reach Ollama at ${OLLAMA_BASE_URL}. Is the Ollama app running? (${(e as Error).message})`);
  }

  if (!res.ok || !res.body) {
    clearTimeout(stall);
    const text = await res.text().catch(() => "");
    if (/not found/i.test(text)) throw new OllamaConnectionError(`Model "${model}" is not downloaded. Run: ollama pull ${model}`);
    throw new Error(`Ollama error ${res.status}: ${text.slice(0, 300)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let content = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bump();
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as { message?: { content?: string }; error?: string; done?: boolean };
        if (msg.error) throw new Error(msg.error);
        content += msg.message?.content || "";
      }
    }
  } catch (e) {
    if (controller.signal.aborted) throw new Error(`no output from the model for ${STALL_MS / 1000}s`);
    throw e;
  } finally {
    clearTimeout(stall);
  }
  if (!content.trim()) throw new Error("the model returned an empty answer");
  return content;
}

function extractJson(s: string) {
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  return start >= 0 && end > start ? s.slice(start, end + 1) : s;
}
