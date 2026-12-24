import { connection } from "next/server";
import { z } from "zod";
import { comfyStatus, startComfy, stopComfy } from "@/lib/assets/comfyLauncher";
import { aiJobs } from "@/lib/animate/job";
import { errorResponse, fromStudioOnThisMac } from "../_util";

const Action = z.object({ action: z.enum(["start", "stop"]) });

export async function GET() {
  await connection();
  try {
    const job = aiJobs.current;
    return Response.json({ ...(await comfyStatus()), aiMotion: job ? { code: job.code, step: job.step, total: job.total } : null });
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
//              Review F22/F27: GET errors are JSON; POST also requires a loopback Host (check now shared in _util).
// Impact     : New route. GET returns ComfyUI status; POST {action: "start"|"stop"} runs the fixed launcher, same-origin on localhost only.
//              007 (2026-12-25): GET also says which AI motion job holds ComfyUI (aiMotion), for the panel's note.
