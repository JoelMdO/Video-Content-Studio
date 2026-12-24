"use client";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { ALL_STEPS, LATER_PHASES, PHASE1_STEPS, PHASE2_STEPS, PHASE3_STEPS, PHASE4_STEPS, type Animate, type Assets, type Exports, type StepKey, type Voiceover } from "@/lib/pipeline";
import { StoryboardBoard } from "./StoryboardBoard";
import { AssetsBoard } from "./AssetsBoard";
import { VoiceoverBoard } from "./VoiceoverBoard";
import { ExportPanel } from "./ExportPanel";
import { AnimateBoard } from "./AnimateBoard";
import { ArticleEditor, BeatsEditor, HooksEditor, NarrativeEditor, ScriptEditor } from "./editors";

type StepState = {
  step: StepKey; version: number; status: "draft" | "approved"; data: unknown;
  source: string; model: string | null; createdAt: number; stale: boolean;
};
type Project = { id: string; title: string; sourceUrl: string | null; language: string };
type Steps = Partial<Record<StepKey, StepState>>;
type Linked = { source: { id: string; title: string } | null; spanish: { id: string; title: string } | null };

/** Steps with their own board: no "Save edits", their data changes through the board. */
const BOARD_STEPS: StepKey[] = ["assets", "voiceover", "animate", "export"];

export function Workspace() {
  // Cache Components keep this page mounted (hidden) after leaving it, and the hidden page sees no route params:
  // keep the last project id so its players do not ask for /api/projects/undefined/... (seen on the Settings page)
  const params = useParams<{ id?: string }>();
  const [id, setId] = useState(params.id ?? "");
  if (params.id && params.id !== id) setId(params.id);
  const router = useRouter();
  const [project, setProject] = useState<Project | null>(null);
  const [steps, setSteps] = useState<Steps>({});
  const [linked, setLinked] = useState<Linked>({ source: null, spanish: null });
  const [active, setActive] = useState<StepKey>("article");
  const [edits, setEdits] = useState<{ key: string; data: unknown } | null>(null);
  const [busy, setBusy] = useState<"" | "generate" | "save" | "approve" | "translate">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [retranslating, setRetranslating] = useState<number | null>(null);
  const [started, setStarted] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    api<{ project: Project; steps: Steps; linked?: Linked }>(`/api/projects/${id}`)
      .then((d) => {
        if (cancelled) return;
        setProject(d.project);
        setLinked(d.linked ?? { source: null, spanish: null });
        setSteps(d.steps);
        // open the first step that is not approved yet
        const next = ALL_STEPS.find((x) => d.steps[x.key]?.status !== "approved");
        setActive(next?.key || "export");
      })
      .catch((e) => !cancelled && setError(e.message));
    return () => { cancelled = true; };
  }, [id]);

  const current = steps[active];
  // Local edits belong to one step version; switching step or loading a new version drops them.
  const editKey = current ? `${active}:${current.version}` : "";
  const dirty = !!edits && edits.key === editKey;
  const draft = dirty ? edits!.data : current?.data ?? null;

  useEffect(() => {
    if (!started) return;
    const t = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(t);
  }, [started]);

  const idx = ALL_STEPS.findIndex((s) => s.key === active);
  // 006: Animate is optional, so the package unlocks from the approved voiceover
  const prevKey = active === "export" ? "voiceover" : idx > 0 ? ALL_STEPS[idx - 1].key : null;
  const unlocked = !prevKey || steps[prevKey]?.status === "approved";
  const meta = ALL_STEPS[idx];

  async function act(action: "generate" | "save" | "approve" | "unapprove") {
    setError("");
    setNotice("");
    setBusy(action === "unapprove" ? "approve" : action);
    if (action === "generate") { setElapsed(0); setStarted(Date.now()); }
    try {
      if (action === "approve" && dirty) {
        await api(`/api/projects/${id}/steps/${active}`, { method: "POST", json: { action: "save", data: draft } });
      }
      const d = await api<{ steps: Steps; note?: string }>(`/api/projects/${id}/steps/${active}`, {
        method: "POST",
        json: action === "save" ? { action, data: draft } : { action },
      });
      setSteps(d.steps);
      if (d.note) setNotice(d.note);
      setEdits(null);
      if (action === "approve") {
        const next = ALL_STEPS[idx + 1];
        if (next) setActive(next.key);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
      setStarted(null);
    }
  }

  /** R11: a new translation of one section; unsaved edits are saved first so they are not lost. */
  async function retranslate(index: number) {
    if (!confirm(`Replace section ${index + 1} with a new translation of the English section? Your changes to this section are lost.`)) return;
    setError("");
    setNotice("");
    setRetranslating(index);
    setBusy("translate"); // F73: Save and Approve wait, and the editor is read-only, until the new translation is in
    try {
      if (dirty) await api(`/api/projects/${id}/steps/script`, { method: "POST", json: { action: "save", data: draft } });
      const d = await api<{ steps: Steps }>(`/api/projects/${id}/translate`, { method: "POST", json: { action: "retranslate", section: index } });
      setSteps(d.steps);
      setEdits(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRetranslating(null);
      setBusy("");
    }
  }
  const canRetranslate = !!linked.source && active === "script" && current?.status === "draft" && (!busy || busy === "translate");

  function onChange(d: unknown) {
    setEdits({ key: editKey, data: d });
  }

  async function remove() {
    if (!confirm("Delete this project and all its versions?")) return;
    await api(`/api/projects/${id}`, { method: "DELETE" });
    router.push("/");
  }

  const editor = useMemo(() => {
    if (!draft) return null;
    const props = { value: draft as never, onChange };
    switch (active) {
      case "article": return <ArticleEditor {...props} />;
      case "narrative": return <NarrativeEditor {...props} />;
      case "beats": return <BeatsEditor {...props} />;
      case "hooks": return <HooksEditor {...props} />;
      case "script": return <ScriptEditor {...props} title={project?.title || "script"} retranslate={canRetranslate ? retranslate : undefined} retranslating={retranslating} />;
      case "storyboard": return <StoryboardBoard {...props} />;
      case "assets": case "voiceover": case "export": return null; // own boards, rendered below
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, draft, editKey, project?.title, canRetranslate, retranslating]);

  if (!project) return <p className="text-sm text-stone-500">{error || "Loading project…"}</p>;

  return (
    <div className="grid gap-8 md:grid-cols-[230px_1fr]">
      <aside className="space-y-6 text-sm">
        {[
          { label: "Phase 1: Narrative", steps: PHASE1_STEPS },
          { label: "Phase 2: Visual planning", steps: PHASE2_STEPS },
          { label: "Phase 3: Visual assets", steps: PHASE3_STEPS },
          { label: "Phase 4a: Postproduction", steps: PHASE4_STEPS },
        ].map((group) => (
          <div key={group.label}>
            <div className="label">{group.label}</div>
            <ol className="space-y-1">
              {group.steps.map((s) => {
                const st = steps[s.key];
                const i = ALL_STEPS.findIndex((x) => x.key === s.key);
                const prev = s.key === "export" ? steps.voiceover : i > 0 ? steps[ALL_STEPS[i - 1].key] : undefined;
                const open = i === 0 || prev?.status === "approved";
                return (
                  <li key={s.key}>
                    <button
                      onClick={() => setActive(s.key)}
                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left ${active === s.key ? "bg-stone-900 text-white" : open ? "hover:bg-stone-200/60" : "text-stone-400"}`}
                    >
                      <StatusDot status={st?.status} stale={st?.stale} />
                      <span>{s.label}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
        {LATER_PHASES.map((p) => (
          <div key={p.label} className="text-stone-400">
            <div className="label !text-stone-400">{p.label}</div>
            <ul className="space-y-1 px-2">{p.items.map((i) => <li key={i}>{i} <span className="text-xs">(soon)</span></li>)}</ul>
          </div>
        ))}
        <button onClick={remove} className="btn-ghost text-red-700">Delete project</button>
      </aside>

      <section className="min-w-0">
        <div className="mb-1 text-xs text-stone-500">
          {project.title} · {project.language.toUpperCase()}
          {project.sourceUrl && <> · <a className="underline" href={project.sourceUrl} target="_blank" rel="noreferrer">source</a></>}
          {linked.source && <> · <a className="underline" href={`/projects/${linked.source.id}`} data-testid="linked-source">Spanish version of “{linked.source.title}”</a></>}
          {linked.spanish && <> · <a className="underline" href={`/projects/${linked.spanish.id}`} data-testid="linked-spanish">Spanish version</a></>}
        </div>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{meta.label}</h1>
            <p className="text-sm text-stone-600">{meta.description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {meta.ai && unlocked && (
              <button className={current ? "btn-secondary" : "btn-primary"} disabled={!!busy} onClick={() => act("generate")}>
                {busy === "generate" ? `Generating… ${elapsed}s` : current ? "Regenerate" : "Generate with AI"}
              </button>
            )}
            {current && !BOARD_STEPS.includes(active) && (
              <button className="btn-secondary" disabled={!dirty || !!busy} onClick={() => act("save")}>
                {busy === "save" ? "Saving…" : "Save edits"}
              </button>
            )}
            {current && active !== "export" && (current.status !== "approved" || dirty || current.stale) && (
              <button className="btn-approve" disabled={!!busy || !unlocked} onClick={() => act("approve")}>Approve & continue</button>
            )}
            {current?.status === "approved" && !dirty && !current.stale && (
              <span className="flex items-center gap-2 text-sm text-emerald-700">
                Approved <button className="btn-ghost" onClick={() => act("unapprove")}>Reopen</button>
              </span>
            )}
          </div>
        </div>

        {current && (
          <p className="mb-4 text-xs text-stone-500">
            Version {current.version} · {current.source === "ai" ? `AI (${current.model})` : current.source}
            {dirty && <span className="ml-2 text-amber-700">Unsaved edits</span>}
          </p>
        )}
        {current?.stale && (
          <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            The previous step changed after this was made. Regenerate, or check it still fits, before approving.
          </div>
        )}
        {error && <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
        {notice && <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="step-notice">{notice}</div>}

        {!unlocked ? (
          <div className="card text-sm text-stone-600">Approve the previous step to unlock this one.</div>
        ) : active === "assets" ? (
          <AssetsBoard projectId={id} data={current?.data as Assets | undefined} stale={current?.stale} onSteps={setSteps as (s: Steps) => void} />
        ) : active === "voiceover" ? (
          <VoiceoverBoard projectId={id} data={current?.data as Voiceover | undefined} approved={current?.status === "approved"} stale={current?.stale} onSteps={setSteps as (s: Steps) => void} />
        ) : active === "animate" ? (
          <AnimateBoard projectId={id} data={current?.data as Animate | undefined} approved={current?.status === "approved"} stale={current?.stale} onSteps={setSteps as (s: Steps) => void} />
        ) : active === "export" ? (
          <ExportPanel projectId={id} data={current?.data as Exports | undefined} onSteps={setSteps as (s: Steps) => void} language={project.language} linked={linked}
            translateBlocker={steps.script?.status !== "approved" ? "Approve the script first: the Spanish version is translated from the approved script." : steps.assets?.status !== "approved" ? "Approve the visual assets first: the Spanish version reuses them." : ""} />
        ) : !current ? (
          <div className="card text-sm text-stone-600">
            {busy === "generate"
              ? "Working… A small local model can take a minute or more; the script and storyboard make one call per section."
              : "Nothing here yet. Click Generate with AI to draft this step."}
          </div>
        ) : (
          <fieldset disabled={retranslating !== null} className="min-w-0">{editor}</fieldset>
        )}
      </section>
    </div>
  );
}

function StatusDot({ status, stale }: { status?: string; stale?: boolean }) {
  const cls = !status ? "border border-stone-400" : stale ? "bg-amber-500" : status === "approved" ? "bg-emerald-500" : "bg-sky-500";
  return <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${cls}`} />;
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a: the Voiceover board and the DaVinci package step in a Phase 4a group.
// Impact     : No "Save edits" on board steps; the package step has no Approve (it is exported).
//              004: keeps the last project id while hidden (fixes /api/projects/undefined/media requests from the Settings page).
//              Review F68: the package page is told why the Spanish version cannot be made yet; a note after approving is shown.
//              Review F73: while a section is retranslated the editor is read-only and Save / Approve wait.
//              004 R11: Retranslate on each section of a Spanish version's draft script (unsaved edits saved first).
//              004 R10: the header links a Spanish version and its English project; the package page gets the language and links.
//              006 (2026-12-24): the Animate step shows the Animate board (a board step: no Save edits); the package step
//              unlocks from the approved voiceover, as Animate is optional (review F86).
