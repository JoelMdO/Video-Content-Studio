"use client";
import { useState } from "react";
import { ASSET_TYPES, ASSET_TYPE_LABELS, type AssetType, type Shot, type Storyboard } from "@/lib/pipeline";

type Props = { value: Storyboard; onChange: (v: Storyboard) => void };

const NEW_SHOT: Shot = { visual: "", onScreenText: "", durationSec: 3, assetType: "b-roll" };

function fmt(sec: number) {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Keeps the raw text while typing; clamps to 1-120 when the field loses focus. */
function DurationInput({ value, onCommit }: { value: number; onCommit: (n: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = (raw: string) => {
    const n = Number(raw);
    if (raw.trim() !== "" && Number.isFinite(n)) onCommit(Math.min(120, Math.max(1, n)));
  };
  return (
    <input
      className="field text-xs" type="number" min={1} max={120} aria-label="Duration in seconds"
      value={text ?? value}
      onChange={(e) => { setText(e.target.value); commit(e.target.value); }}
      onBlur={() => setText(null)}
    />
  );
}

/** One column per script section, one card per shot. Shot time is shown next to the narration time. */
export function StoryboardBoard({ value, onChange }: Props) {
  const setShots = (i: number, shots: Shot[]) =>
    onChange({ sections: value.sections.map((s, j) => (j === i ? { ...s, shots } : s)) });
  const total = value.sections.reduce((n, s) => n + s.shots.reduce((m, x) => m + x.durationSec, 0), 0);
  const narration = value.sections.reduce((n, s) => n + s.narrationSeconds, 0);

  return (
    <div>
      <div className="mb-4 rounded-md bg-stone-100 px-3 py-2 text-sm">
        {value.sections.length} sections · shots {fmt(total)} / narration {fmt(narration)}
      </div>
      <div className="flex gap-4 overflow-x-auto pb-4" data-testid="board">
        {value.sections.map((sec, i) => {
          const shotSec = sec.shots.reduce((n, s) => n + s.durationSec, 0);
          const off = Math.round(shotSec) !== Math.round(sec.narrationSeconds);
          const empty = sec.shots.length === 0;
          const move = (k: number, d: number) => {
            const j = k + d;
            if (j < 0 || j >= sec.shots.length) return;
            const next = [...sec.shots];
            [next[k], next[j]] = [next[j], next[k]];
            setShots(i, next);
          };
          return (
            <section
              key={i}
              data-testid={`column-${i}`}
              aria-label={`Section ${i + 1}: ${sec.beatTitle}`}
              className={`w-72 shrink-0 space-y-3 rounded-lg bg-stone-100 p-3 ${sec.kind !== "beat" ? "border-t-4 border-t-amber-500" : ""}`}
            >
              <header>
                <div className="font-semibold">{i + 1}. {sec.beatTitle}</div>
                <div className={`text-xs ${off || empty ? "text-amber-700" : "text-stone-500"}`} data-testid={`time-${i}`}>
                  shots {shotSec}s / narration {sec.narrationSeconds}s
                </div>
                {empty && <div className="mt-1 text-xs text-red-700">No shots yet. Add one before approving.</div>}
              </header>
              {sec.shots.map((shot, k) => {
                const upd = (patch: Partial<Shot>) => setShots(i, sec.shots.map((x, j) => (j === k ? { ...x, ...patch } : x)));
                return (
                  <div key={k} className="card space-y-2 !p-3" data-testid={`shot-${i}-${k}`}>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-stone-500">Shot {k + 1}</span>
                      <div className="flex gap-1">
                        <button className="btn-ghost !px-2 !py-0.5" aria-label="Move shot up" title="Move up" onClick={() => move(k, -1)}>↑</button>
                        <button className="btn-ghost !px-2 !py-0.5" aria-label="Move shot down" title="Move down" onClick={() => move(k, 1)}>↓</button>
                        <button className="btn-ghost !px-2 !py-0.5 text-red-700" aria-label="Delete shot" title="Delete" onClick={() => setShots(i, sec.shots.filter((_, j) => j !== k))}>×</button>
                      </div>
                    </div>
                    {shot.continuation && (
                      <div className="rounded bg-sky-50 px-2 py-1 text-xs text-sky-900">Continues the previous shot so no shot runs over 120 s.</div>
                    )}
                    {shot.fallback && (
                      <div className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-900">Built from the script: the model gave no shot for this section.</div>
                    )}
                    <div>
                      <label className="label">Visual</label>
                      <textarea className="field h-20 text-xs" aria-label="Visual" value={shot.visual} onChange={(e) => upd({ visual: e.target.value, fallback: undefined })} />
                    </div>
                    <div>
                      <label className="label">On-screen text</label>
                      <input className="field text-xs" aria-label="On-screen text" value={shot.onScreenText} onChange={(e) => upd({ onScreenText: e.target.value })} />
                    </div>
                    <div className="grid grid-cols-[80px_1fr] gap-2">
                      <div>
                        <label className="label">Seconds</label>
                        <DurationInput value={shot.durationSec} onCommit={(n) => upd({ durationSec: n })} />
                      </div>
                      <div>
                        <label className="label">Asset</label>
                        <select className="field text-xs" aria-label="Asset type" value={shot.assetType} onChange={(e) => upd({ assetType: e.target.value as AssetType })}>
                          {ASSET_TYPES.map((t) => <option key={t} value={t}>{ASSET_TYPE_LABELS[t]}</option>)}
                        </select>
                      </div>
                    </div>
                  </div>
                );
              })}
              <button className="btn-ghost w-full" aria-label={`Add shot to section ${i + 1}`} onClick={() => setShots(i, [...sec.shots, { ...NEW_SHOT }])}>+ Add shot</button>
            </section>
          );
        })}
      </div>
    </div>
  );
}
