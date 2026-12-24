import { connection } from "next/server";
import { z } from "zod";
import { getVoiceSettings, saveVoiceSettings } from "@/lib/voice/settings";
import { errorResponse, fromStudioOnThisMac } from "../_util";

export async function GET() {
  await connection();
  return Response.json({ voice: getVoiceSettings() });
}

const Body = z.object({ exaggeration: z.number().min(0).max(1), cfgWeight: z.number().min(0).max(1), watermark: z.boolean() });

export async function PUT(req: Request) {
  try {
    if (!fromStudioOnThisMac(req)) return Response.json({ error: "Refused: change your voice from the studio opened on this Mac (http://localhost)." }, { status: 403 });
    const body = Body.parse(await req.json());
    saveVoiceSettings({ ...getVoiceSettings(), ...body });
    return Response.json({ voice: getVoiceSettings() });
  } catch (e) {
    return errorResponse(e);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Phase 4a: voice style settings (expressiveness, pace, watermark).
// Impact     : New route; the reference recording has its own route. Review F52: saved only from the studio's own page.
