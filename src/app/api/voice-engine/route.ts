import { connection } from "next/server";
import { z } from "zod";
import { installVoiceEngine, startVoiceEngine, stopVoiceEngine, voiceEngineStatus } from "@/lib/voice/engine";
import { errorResponse, fromStudioOnThisMac } from "../_util";

const Action = z.object({ action: z.enum(["install", "start", "stop"]) });

export async function GET() {
  await connection();
  try {
    return Response.json(await voiceEngineStatus());
  } catch (e) {
    return errorResponse(e, 500);
  }
}

export async function POST(req: Request) {
  try {
    if (!fromStudioOnThisMac(req)) {
      return Response.json({ error: "Refused: install, start or stop the voice engine from the studio opened on this Mac (http://localhost)." }, { status: 403 });
    }
    const { action } = Action.parse(await req.json());
    const run = { install: installVoiceEngine, start: startVoiceEngine, stop: stopVoiceEngine }[action];
    return Response.json(await run());
  } catch (e) {
    return errorResponse(e);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a R14: install, start and stop the local voice engine from the studio.
// Impact     : New route; same-origin on localhost only, like the ComfyUI route.
