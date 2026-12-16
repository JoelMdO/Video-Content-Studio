"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "./api";

type Project = { id: string; title: string; sourceUrl: string | null; language: string; updatedAt: number };

export function ProjectsHome() {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [mode, setMode] = useState<"url" | "text">("url");
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [language, setLanguage] = useState<"" | "en" | "es">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ projects: Project[] }>("/api/projects").then((d) => setProjects(d.projects)).catch((e) => setError(e.message));
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const body = mode === "url" ? { url, language: language || undefined } : { title, text, language: language || "en" };
      const { id } = await api<{ id: string }>("/api/projects", { method: "POST", json: body });
      router.push(`/projects/${id}`);
    } catch (err) {
      setError((err as Error).message);
      if (mode === "url") setMode("text");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-8 md:grid-cols-[1fr_1.2fr]">
      <section>
        <h1 className="mb-1 text-2xl font-semibold tracking-tight">New video</h1>
        <p className="mb-4 text-sm text-stone-600">Start from a blog article. The narrative, beats, hooks and script are built from it step by step.</p>
        <form onSubmit={create} className="card space-y-3">
          <div className="flex gap-1 text-sm">
            <button type="button" onClick={() => setMode("url")} className={mode === "url" ? "btn-primary" : "btn-ghost"}>From URL</button>
            <button type="button" onClick={() => setMode("text")} className={mode === "text" ? "btn-primary" : "btn-ghost"}>Paste text</button>
          </div>
          {mode === "url" ? (
            <div>
              <label className="label">Article URL</label>
              <input className="field" required type="url" placeholder="https://www.decodingaviation.com/en/blog/articles/..." value={url} onChange={(e) => setUrl(e.target.value)} />
            </div>
          ) : (
            <>
              <div>
                <label className="label">Title</label>
                <input className="field" value={title} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div>
                <label className="label">Article text</label>
                <textarea className="field h-48" required value={text} onChange={(e) => setText(e.target.value)} />
              </div>
            </>
          )}
          <div>
            <label className="label">Video language</label>
            <select className="field" value={language} onChange={(e) => setLanguage(e.target.value as "" | "en" | "es")}>
              <option value="">{mode === "url" ? "Same as the article" : "English"}</option>
              <option value="en">English</option>
              <option value="es">Spanish</option>
            </select>
          </div>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <button className="btn-primary" disabled={busy}>{busy ? "Importing…" : "Create project"}</button>
        </form>
      </section>

      <section>
        <h2 className="mb-4 text-lg font-semibold">Projects</h2>
        {projects === null ? (
          <p className="text-sm text-stone-500">Loading…</p>
        ) : projects.length === 0 ? (
          <p className="text-sm text-stone-500">No projects yet.</p>
        ) : (
          <ul className="space-y-2">
            {projects.map((p) => (
              <li key={p.id}>
                <Link href={`/projects/${p.id}`} className="card block hover:border-stone-400">
                  <div className="font-medium">{p.title}</div>
                  <div className="mt-1 text-xs text-stone-500">
                    {p.language.toUpperCase()} · updated {new Date(p.updatedAt).toLocaleString()}
                    {p.sourceUrl && <> · {new URL(p.sourceUrl).hostname}</>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
