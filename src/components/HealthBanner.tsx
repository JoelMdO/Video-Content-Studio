"use client";
import { useEffect, useState } from "react";
import { api } from "./api";

type Health = { dataDir: string; ollama: { running: boolean; missing: string[] }; usesOllama: boolean };

export function HealthBanner() {
  const [h, setH] = useState<Health | null>(null);
  useEffect(() => {
    api<Health>("/api/health").then(setH).catch(() => {});
  }, []);
  if (!h || !h.usesOllama) return null;
  if (!h.ollama.running)
    return <Banner>Ollama is not running. Start it (open the Ollama app or run <code>ollama serve</code>) to use the local model.</Banner>;
  if (h.ollama.missing.length)
    return <Banner>Model not downloaded yet: run <code>ollama pull {h.ollama.missing[0]}</code> in Terminal.</Banner>;
  return null;
}

function Banner({ children }: { children: React.ReactNode }) {
  return <div className="border-b border-amber-200 bg-amber-50 px-6 py-2 text-center text-sm text-amber-900">{children}</div>;
}
