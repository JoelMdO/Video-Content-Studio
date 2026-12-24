import { connection } from "next/server";
import { z } from "zod";
import { deleteProject, getProject, getSteps, updateProject } from "@/lib/projects";
import { linkedProjects } from "@/lib/translate";
import { errorResponse } from "../../_util";

export async function GET(_req: Request, ctx: RouteContext<"/api/projects/[id]">) {
  await connection();
  const { id } = await ctx.params;
  const project = getProject(id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ project, steps: getSteps(id), linked: linkedProjects(id) });
}

export async function PATCH(req: Request, ctx: RouteContext<"/api/projects/[id]">) {
  try {
    const { id } = await ctx.params;
    const body = z.object({ title: z.string().optional(), language: z.enum(["en", "es"]).optional() }).parse(await req.json());
    updateProject(id, body);
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(_req: Request, ctx: RouteContext<"/api/projects/[id]">) {
  try {
    const { id } = await ctx.params;
    deleteProject(id);
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e, 500);
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 004 R10: GET also answers the linked projects (the English original, or the Spanish version).
// Impact     : New "linked" field; existing fields unchanged.
