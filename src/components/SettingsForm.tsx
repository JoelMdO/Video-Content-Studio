"use client";
import { useEffect, useState } from "react";
import { api } from "./api";
import { VoiceSettings } from "./VoiceSettings";

type Provider = "ollama" | "anthropic" | "mock";
type Choice = { provider: Provider; model: string };
type AiStep = "narrative" | "beats" | "hooks" | "script" | "storyboard" | "brief";
type Settings = { models: Record<AiStep, Choice>; prompts: Partial<Record<AiStep, string>> };

const STEPS: { key: AiStep; label: string }[] = [
  { key: "narrative", label: "Core narrative" },
  { key: "beats", label: "Beat map" },
  { key: "hooks", label: "Hook & bookend" },
  { key: "script", label: "Script" },
  { key: "storyboard", label: "Storyboard" },
  { key: "brief", label: "Shot brief" },
];
const DEFAULT_MODEL: Record<Provider, string> = { ollama: "qwen3.5:4b", anthropic: "claude-sonnet-5-5", mock: "mock" };

export function SettingsForm() {
  const [s, setS] = useState<Settings | null>(null);
  const [defaults, setDefaults] = useState<Record<AiStep, string> | null>(null);
  const [hasClaudeKey, setHasClaudeKey] = useState(false);
  const [msg, setMsg] = useState("");
  const [open, setOpen] = useState<AiStep | null>(null);

  useEffect(() => {
    api<{ settings: Settings; defaults: Record<AiStep, string>; hasClaudeKey: boolean }>("/api/settings").then((d) => {
      setS(d.settings);
      setDefaults(d.defaults);
      setHasClaudeKey(d.hasClaudeKey);
    });
  }, []);

  if (!s || !defaults) return <p className="text-sm text-stone-500">Loading…</p>;

  const setModel = (k: AiStep, c: Choice) => setS({ ...s, models: { ...s.models, [k]: c } });

  async function save() {
    setMsg("");
    try {
      const d = await api<{ settings: Settings }>("/api/settings", { method: "PUT", json: { models: s!.models, prompts: s!.prompts } });
      setS(d.settings);
      setMsg("Saved.");
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-stone-600">Choose the model for each AI step and adjust its instructions.</p>
      </div>
      {!hasClaudeKey && (
        <p className="rounded-md bg-stone-100 p-3 text-sm text-stone-700">
          Claude is available once <code>ANTHROPIC_API_KEY</code> is set in <code>.env.local</code> and the app is restarted.
        </p>
      )}
      <div className="space-y-3">
        {STEPS.map((st) => {
          const c = s.models[st.key];
          const custom = s.prompts[st.key];
          return (
            <div key={st.key} className="card">
              <div className="flex flex-wrap items-center gap-3">
                <div className="w-40 font-medium">{st.label}</div>
                <select className="field !w-40" value={c.provider} onChange={(e) => {
                  const p = e.target.value as Provider;
                  setModel(st.key, { provider: p, model: DEFAULT_MODEL[p] });
                }}>
                  <option value="ollama">Local (Ollama)</option>
                  <option value="anthropic" disabled={!hasClaudeKey}>Claude API</option>
                  <option value="mock">Mock (no AI)</option>
                </select>
                <input className="field !w-56 font-mono text-xs" value={c.model} onChange={(e) => setModel(st.key, { ...c, model: e.target.value })} />
                <button className="btn-ghost ml-auto" onClick={() => setOpen(open === st.key ? null : st.key)}>
                  {open === st.key ? "Hide prompt" : custom ? "Edit prompt (custom)" : "Edit prompt"}
                </button>
              </div>
              {open === st.key && (
                <div className="mt-3">
                  <textarea
                    className="field h-56 font-mono text-xs"
                    value={custom ?? defaults[st.key]}
                    onChange={(e) => setS({ ...s, prompts: { ...s.prompts, [st.key]: e.target.value } })}
                  />
                  <button className="btn-ghost mt-1" onClick={() => {
                    const prompts = { ...s.prompts };
                    delete prompts[st.key];
                    setS({ ...s, prompts });
                  }}>Reset to default</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-3">
        <button className="btn-primary" onClick={save}>Save settings</button>
        {msg && <span className="text-sm text-stone-600">{msg}</span>}
      </div>
      <VoiceSettings />
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R2: the voice settings card at the end of Settings.
// Impact     : Model settings unchanged; the voice card saves on its own.
