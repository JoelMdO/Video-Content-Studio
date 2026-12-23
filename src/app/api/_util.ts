export function errorResponse(e: unknown, status = 400) {
  const message = e instanceof Error ? e.message : String(e);
  console.error("[studio]", message);
  return Response.json({ error: message }, { status });
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Starting a program or changing local files must come from the studio's own page opened on this Mac: the Origin
 * must match the Host exactly (no other website) and the Host must be a loopback name (no DNS rebinding).
 */
export function fromStudioOnThisMac(req: Request) {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return false;
  try {
    const o = new URL(origin);
    return o.host === host && LOOPBACK.has(o.hostname);
  } catch {
    return false;
  }
}

/** The request reached the studio by a loopback name (not from another machine on the network, not by DNS rebinding). */
export function onThisMac(req: Request) {
  const host = req.headers.get("host") ?? new URL(req.url).host;
  try {
    return LOOPBACK.has(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : fromStudioOnThisMac moved here from the ComfyUI route, shared with the voice engine and export routes.
// Impact     : Same check; the ComfyUI route imports it. Review F52: onThisMac (loopback Host) for reads of the voice sample.
