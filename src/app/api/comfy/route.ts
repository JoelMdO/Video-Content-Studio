import { connection } from "next/server";
import { z } from "zod";
import { comfyStatus, startComfy, stopComfy } from "@/lib/assets/comfyLauncher";
import { errorResponse } from "../_util";

const Action = z.object({ action: z.enum(["start", "stop"]) });

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Starting a program must come from the studio's own page opened on this Mac: the Origin must match the Host
 * exactly (no other website) and the Host must be a loopback name (no DNS rebinding, no other machine).
 */
function fromStudioOnThisMac(req: Request) {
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

export async function GET() {
  await connection();
  try {
    return Response.json(await comfyStatus());
  } catch (e) {
    return errorResponse(e, 500);
  }
}

export async function POST(req: Request) {
  try {
    if (!fromStudioOnThisMac(req)) {
      return Response.json({ error: "Refused: start or stop ComfyUI from the studio opened on this Mac (http://localhost)." }, { status: 403 });
    }
    const { action } = Action.parse(await req.json());
    return Response.json(action === "start" ? await startComfy() : await stopComfy());
  } catch (e) {
    return errorResponse(e);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Start/stop ComfyUI from the Assets board.
//              Review F22/F27: GET errors are JSON; POST also requires a loopback Host.
// Impact     : New route. GET returns ComfyUI status; POST {action: "start"|"stop"} runs the fixed launcher, same-origin on localhost only.
