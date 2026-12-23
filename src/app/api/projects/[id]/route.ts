import { connection } from "next/server";
import { z } from "zod";
import { deleteProject, getProject, getSteps, updateProject } from "@/lib/projects";
import { errorResponse } from "../../_util";

export async function GET(_req: Request, ctx: RouteContext<"/api/projects/[id]">) {
  await connection();
  const { id } = await ctx.params;
  const project = getProject(id);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ project, steps: getSteps(id) });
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
