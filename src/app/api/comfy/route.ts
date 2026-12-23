import { connection } from "next/server";
import { z } from "zod";
import { comfyStatus, startComfy, stopComfy } from "@/lib/assets/comfyLauncher";
import { errorResponse } from "../_util";

const Action = z.object({ action: z.enum(["start", "stop"]) });

/** Starting a program must come from the studio's own page, not from another website (exact host match). */
function sameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function GET() {
  await connection();
  return Response.json(await comfyStatus());
}

export async function POST(req: Request) {
  try {
    if (!sameOrigin(req)) return Response.json({ error: "Refused: this request did not come from the studio." }, { status: 403 });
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
// Impact     : New route. GET returns ComfyUI status; POST {action: "start"|"stop"} runs the fixed launcher, same-origin only.
