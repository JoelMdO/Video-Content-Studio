import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";

// Every test file gets its own throwaway data folder and the built-in mock provider.
// No env file and no network are needed.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-"));
process.env.AI_PROVIDER = "mock";
process.env.OLLAMA_BASE_URL = "http://127.0.0.1:9"; // closed port: never reaches a real model

process.env.COMFYUI_URL = "http://127.0.0.1:9"; // closed port: never reaches a real image service

// Route handlers call connection() from next/server, which only works inside a Next request.
vi.mock("next/server", () => ({ connection: async () => {} }));
