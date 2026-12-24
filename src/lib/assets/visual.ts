import type { AssetShot } from "../pipeline";

/**
 * The visual that counts for a shot: whichever of its final file and rendered clip was made last.
 * Later phases read the shot's visual through this, not through finalId or renderId directly.
 */
export function currentVisual(shot: Pick<AssetShot, "finalId" | "renderId">, created: Record<string, number>) {
  const f = shot.finalId ? { source: "final" as const, mediaId: shot.finalId, at: created[shot.finalId] ?? 0 } : undefined;
  const r = shot.renderId ? { source: "render" as const, mediaId: shot.renderId, at: created[shot.renderId] ?? 0 } : undefined;
  const pick = f && r ? (r.at > f.at ? r : f) : f ?? r;
  return pick ? { source: pick.source, mediaId: pick.mediaId } : null;
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 006: moved here from assets/index.ts unchanged, so projects.ts (Animate approval) can use it without an import cycle.
// Impact     : Same function; assets/index.ts re-exports it.
