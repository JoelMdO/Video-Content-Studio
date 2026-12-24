"use client";
import { WORDS_PER_MINUTE, wordCount, type Article, type Beat, type Beats, type Hooks, type Narrative, type Script } from "@/lib/pipeline";

type P<T> = { value: T; onChange: (v: T) => void };

export function ArticleEditor({ value, onChange }: P<Article>) {
  return (
    <div className="space-y-4">
      <div>
        <label className="label">Title</label>
        <input className="field" value={value.title} onChange={(e) => onChange({ ...value, title: e.target.value })} />
      </div>
      <div>
        <label className="label">Article text · {wordCount(value.text)} words</label>
        <textarea className="field h-[28rem] font-mono text-xs leading-relaxed" value={value.text} onChange={(e) => onChange({ ...value, text: e.target.value })} />
        <p className="mt-1 text-xs text-stone-500">Trim anything that should not be in the video (author bio, calls to action) before approving.</p>
      </div>
      {value.images.length > 0 && (
        <div>
          <label className="label">Images found in the article · {value.images.length}</label>
          <div className="grid grid-cols-3 gap-2 md:grid-cols-5">
            {value.images.map((img) => (
              <figure key={img.src} className="overflow-hidden rounded border border-stone-200 bg-white">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={img.src} alt={img.alt} className="aspect-video w-full object-cover" />
                <figcaption className="truncate p-1 text-[10px] text-stone-500">{img.alt || "no alt text"}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function NarrativeEditor({ value, onChange }: P<Narrative>) {
  const set = (k: keyof Narrative, v: string) => onChange({ ...value, [k]: v });
  return (
    <div className="space-y-4">
      {(["thesis", "tension", "payoff", "audience"] as const).map((k) => (
        <div key={k}>
          <label className="label">{k}</label>
          <textarea className="field h-20" value={value[k]} onChange={(e) => set(k, e.target.value)} />
        </div>
      ))}
      <div>
        <label className="label">Key points (story order)</label>
        <ListEditor items={value.keyPoints} onChange={(keyPoints) => onChange({ ...value, keyPoints })} newItem="" render={(item, update) => (
          <input className="field" value={item} onChange={(e) => update(e.target.value)} />
        )} />
      </div>
    </div>
  );
}

export function BeatsEditor({ value, onChange }: P<Beats>) {
  return (
    <div>
      <p className="mb-3 text-sm text-stone-600">The journey between the opening and closing bookend. Reorder, merge or cut until it flows.</p>
      <ListEditor<Beat>
        items={value.beats}
        onChange={(beats) => onChange({ beats })}
        newItem={{ title: "New beat", purpose: "", summary: "", emotion: "" }}
        numbered
        render={(b, update) => (
          <div className="grid gap-2 md:grid-cols-[1fr_160px_140px]">
            <input className="field font-medium" value={b.title} onChange={(e) => update({ ...b, title: e.target.value })} placeholder="Title" />
            <input className="field" value={b.purpose} onChange={(e) => update({ ...b, purpose: e.target.value })} placeholder="Purpose" />
            <input className="field" value={b.emotion} onChange={(e) => update({ ...b, emotion: e.target.value })} placeholder="Emotion" />
            <textarea className="field h-16 md:col-span-3" value={b.summary} onChange={(e) => update({ ...b, summary: e.target.value })} placeholder="What happens in this beat" />
          </div>
        )}
      />
    </div>
  );
}

export function HooksEditor({ value, onChange }: P<Hooks>) {
  return (
    <div className="space-y-8">
      <div>
        <h3 className="mb-2 font-semibold">Hook <span className="text-sm font-normal text-stone-500">· the first line of the video</span></h3>
        <div className="space-y-2">
          {value.hooks.map((h, i) => (
            <label key={i} className={`card flex cursor-pointer gap-3 ${value.selectedHook === i ? "border-stone-900 ring-1 ring-stone-900" : ""}`}>
              <input type="radio" checked={value.selectedHook === i} onChange={() => onChange({ ...value, selectedHook: i })} className="mt-2" />
              <div className="flex-1 space-y-1">
                <input className="field !py-1 text-xs" value={h.style} onChange={(e) => onChange({ ...value, hooks: value.hooks.map((x, j) => (j === i ? { ...x, style: e.target.value } : x)) })} />
                <textarea className="field h-16" value={h.text} onChange={(e) => onChange({ ...value, hooks: value.hooks.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
              </div>
            </label>
          ))}
          <button className="btn-ghost" onClick={() => onChange({ ...value, hooks: [...value.hooks, { style: "my own", text: "" }] })}>+ Write my own hook</button>
        </div>
      </div>
      <div>
        <h3 className="mb-2 font-semibold">Bookend <span className="text-sm font-normal text-stone-500">· the frame that opens and closes the video</span></h3>
        <div className="space-y-2">
          {value.bookends.map((b, i) => {
            const upd = (k: "concept" | "opening" | "closing", v: string) =>
              onChange({ ...value, bookends: value.bookends.map((x, j) => (j === i ? { ...x, [k]: v } : x)) });
            return (
              <label key={i} className={`card flex cursor-pointer gap-3 ${value.selectedBookend === i ? "border-stone-900 ring-1 ring-stone-900" : ""}`}>
                <input type="radio" checked={value.selectedBookend === i} onChange={() => onChange({ ...value, selectedBookend: i })} className="mt-2" />
                <div className="grid flex-1 gap-2">
                  <div><span className="label">Frame</span><textarea className="field h-14" value={b.concept} onChange={(e) => upd("concept", e.target.value)} /></div>
                  <div className="grid gap-2 md:grid-cols-2">
                    <div><span className="label">Opens with</span><textarea className="field h-20" value={b.opening} onChange={(e) => upd("opening", e.target.value)} /></div>
                    <div><span className="label">Closes with</span><textarea className="field h-20" value={b.closing} onChange={(e) => upd("closing", e.target.value)} /></div>
                  </div>
                </div>
              </label>
            );
          })}
          <button className="btn-ghost" onClick={() => onChange({ ...value, bookends: [...value.bookends, { concept: "", opening: "", closing: "" }] })}>+ Write my own bookend</button>
        </div>
      </div>
    </div>
  );
}

/** retranslate: set on a Spanish version's draft script (R11); `retranslating` is the section being translated. */
export function ScriptEditor({ value, onChange, title, retranslate, retranslating }: P<Script> & { title: string; retranslate?: (index: number) => void; retranslating?: number | null }) {
  const words = value.sections.reduce((n, s) => n + wordCount(s.narration), 0);
  const minutes = words / WORDS_PER_MINUTE;
  function exportMd() {
    const md = [`# ${title}`, "", `~${words} words · ~${fmt(minutes)}`, ""]
      .concat(value.sections.flatMap((s, i) => [`## ${i + 1}. ${s.beatTitle}`, s.onScreenText ? `*On screen: ${s.onScreenText}*` : "", "", s.narration, ""]))
      .join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
    a.download = `${title.replace(/[^\w-]+/g, "-").toLowerCase()}-script.md`;
    a.click();
  }
  return (
    <div>
      <div className="mb-4 flex items-center justify-between rounded-md bg-stone-100 px-3 py-2 text-sm">
        <span>{value.sections.length} sections · {words} words · about <b>{fmt(minutes)}</b> at {WORDS_PER_MINUTE} words per minute</span>
        <button className="btn-secondary" onClick={exportMd}>Export .md</button>
      </div>
      <div className="space-y-3">
        {value.sections.map((s, i) => {
          const upd = (patch: Partial<typeof s>) => onChange({ sections: value.sections.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
          const bookend = s.kind !== "beat";
          return (
            <div key={i} className={`card ${bookend ? "border-l-4 border-l-amber-500" : ""}`}>
              <div className="mb-2 flex items-center justify-between text-sm">
                <span className="font-semibold">{i + 1}. {s.beatTitle}</span>
                <span className="flex items-center gap-2 text-xs text-stone-500">
                  {wordCount(s.narration)} words · {fmt(wordCount(s.narration) / WORDS_PER_MINUTE)}
                  {retranslate && (
                    <button className="btn-ghost text-xs" disabled={retranslating !== null && retranslating !== undefined} onClick={() => retranslate(i)} data-testid={`retranslate-${i}`}>
                      {retranslating === i ? "Translating…" : "Retranslate"}
                    </button>
                  )}
                </span>
              </div>
              <textarea className="field h-36 leading-relaxed" value={s.narration} onChange={(e) => upd({ narration: e.target.value })} />
              <input className="field mt-2 text-xs" placeholder="On-screen text" value={s.onScreenText} onChange={(e) => upd({ onScreenText: e.target.value })} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function fmt(minutes: number) {
  const s = Math.round(minutes * 60);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function ListEditor<T>({ items, onChange, render, newItem, numbered }: {
  items: T[]; onChange: (items: T[]) => void; render: (item: T, update: (v: T) => void) => React.ReactNode; newItem: T; numbered?: boolean;
}) {
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  return (
    <div className="space-y-2">
      {items.map((item, i) => (
        <div key={i} className="card flex gap-3 !p-3">
          {numbered && <span className="w-5 pt-2 text-right text-sm font-semibold text-stone-400">{i + 1}</span>}
          <div className="min-w-0 flex-1">{render(item, (v) => onChange(items.map((x, j) => (j === i ? v : x))))}</div>
          <div className="flex flex-col gap-1">
            <button className="btn-ghost !px-2 !py-0.5" title="Move up" onClick={() => move(i, -1)}>↑</button>
            <button className="btn-ghost !px-2 !py-0.5" title="Move down" onClick={() => move(i, 1)}>↓</button>
            <button className="btn-ghost !px-2 !py-0.5 text-red-700" title="Remove" onClick={() => onChange(items.filter((_, j) => j !== i))}>×</button>
          </div>
        </div>
      ))}
      <button className="btn-ghost" onClick={() => onChange([...items, structuredClone(newItem)])}>+ Add</button>
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 004 R11: a Retranslate button on each section of a Spanish version's draft script.
// Impact     : ScriptEditor takes optional retranslate / retranslating; without them it is unchanged.
