"use client";
import { useEffect, useState } from "react";
import { api } from "./api";

type Voice = { exaggeration: number; cfgWeight: number; watermark: boolean; referenceName?: string; referenceSec?: number };

/** R2: the voice reference (Joel's 15-30 s recording) and the voice style. */
export function VoiceSettings() {
  const [v, setV] = useState<Voice | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [refKey, setRefKey] = useState(0); // reloads the player after a new reference

  useEffect(() => {
    api<{ voice: Voice }>("/api/voice").then((d) => setV(d.voice), (e) => setMsg((e as Error).message));
  }, []);

  if (!v) return msg ? <p className="text-sm text-red-800">{msg}</p> : null;

  async function upload(file: File) {
    setMsg("");
    setBusy(true);
    try {
      const res = await fetch(`/api/voice/reference?name=${encodeURIComponent(file.name)}`, {
        method: "POST", body: file, headers: { "Content-Type": file.type || "application/octet-stream" },
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `Upload failed (${res.status})`);
      setV(d.voice);
      setRefKey((k) => k + 1);
      setMsg("Voice reference saved.");
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setMsg("");
    try {
      const d = await api<{ voice: Voice }>("/api/voice", { method: "PUT", json: { exaggeration: v!.exaggeration, cfgWeight: v!.cfgWeight, watermark: v!.watermark } });
      setV(d.voice);
      setMsg("Saved.");
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <div className="card space-y-4" data-testid="voice-settings">
      <div>
        <h2 className="text-lg font-semibold">Voice</h2>
        <p className="text-sm text-stone-600">The voiceover is spoken in your voice, cloned from a short recording.</p>
      </div>
      <div className="space-y-2 text-sm">
        <div className="font-medium">Voice reference</div>
        {v.referenceName ? (
          <div className="flex flex-wrap items-center gap-3">
            <span data-testid="voice-reference">{v.referenceName} · {v.referenceSec} s</span>
            <audio key={refKey} controls preload="none" src={`/api/voice/reference?v=${refKey}`} className="h-8" />
          </div>
        ) : (
          <div className="text-amber-800">No reference yet: record 15 to 30 seconds of yourself reading naturally, in a quiet room.</div>
        )}
        <label className="btn-secondary inline-block cursor-pointer">
          {busy ? "Uploading…" : v.referenceName ? "Replace recording" : "Upload recording"}
          <input type="file" accept=".wav,.mp3,.m4a,.aac,.flac,audio/*" className="hidden" disabled={busy}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} data-testid="voice-reference-input" />
        </label>
        <div className="text-xs text-stone-500">5 to 60 seconds; wav, mp3, m4a, aac or flac.</div>
      </div>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <label className="space-y-1">
          <span className="font-medium">Expressiveness: {v.exaggeration.toFixed(2)}</span>
          <input type="range" min={0} max={1} step={0.05} value={v.exaggeration} className="w-full" onChange={(e) => setV({ ...v, exaggeration: Number(e.target.value) })} />
          <span className="block text-xs text-stone-500">Higher is more dramatic; 0.5 is natural.</span>
        </label>
        <label className="space-y-1">
          <span className="font-medium">Pace guidance: {v.cfgWeight.toFixed(2)}</span>
          <input type="range" min={0} max={1} step={0.05} value={v.cfgWeight} className="w-full" onChange={(e) => setV({ ...v, cfgWeight: Number(e.target.value) })} />
          <span className="block text-xs text-stone-500">Lower is slower and more deliberate; 0.5 is natural.</span>
        </label>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={v.watermark} onChange={(e) => setV({ ...v, watermark: e.target.checked })} className="mt-1" />
        <span>
          <span className="font-medium">Watermark the takes</span>
          <span className="block text-xs text-stone-500">An inaudible mark that says the audio was made by AI. It does not change how it sounds.</span>
        </span>
      </label>
      <div className="flex items-center gap-3">
        <button className="btn-primary" onClick={save}>Save voice</button>
        {msg && <span className="text-sm text-stone-600" data-testid="voice-settings-msg">{msg}</span>}
      </div>
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R2: voice reference upload and voice style in Settings.
// Impact     : New component, shown at the end of the Settings page; calls /api/voice and /api/voice/reference.
