/** 007: the one AI motion job that may run on this Mac (ComfyUI and 16 GB allow no more), shared by Animate, sketches and the ComfyUI panel. */
export type AiJob = { projectId: string; code: string; startedAt: number; step: number; total: number; phase: "generating" | "building" };

// on globalThis, so every route of the running server sees the same job
export const aiJobs = ((globalThis as Record<string, unknown>).__aiMotionJob ??= { current: null }) as { current: AiJob | null };

export const aiJobOf = (projectId: string) => (aiJobs.current?.projectId === projectId ? { ...aiJobs.current } : null);

/** ComfyUI is taken while AI motion runs: other ComfyUI jobs are refused at once instead of timing out in its queue. */
export function requireNoAiJob(what: string) {
  if (aiJobs.current) throw new Error(`ComfyUI is busy with the AI motion of ${aiJobs.current.code}: ${what} can start when it ends (or stop it on the Animate board).`);
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-25
// Reason     : 007 spike T0: a sketch queued silently behind a long AI motion job. One shared record of that job.
// Impact     : New module; used by src/lib/animate/index.ts, src/lib/assets/index.ts (sketches) and /api/comfy (panel note).
