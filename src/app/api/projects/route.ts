import { connection } from "next/server";
import { z } from "zod";
import { createProject, listProjects } from "@/lib/projects";
import { importArticle } from "@/lib/importer";
import { errorResponse } from "../_util";

export async function GET() {
  await connection();
  return Response.json({ projects: listProjects() });
}

const Body = z.object({
  url: z.string().url().optional(),
  title: z.string().optional(),
  text: z.string().optional(),
  language: z.enum(["en", "es"]).optional(),
});

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    if (body.url && !body.text) {
      const { article, language } = await importArticle(body.url);
      const id = createProject({ title: article.title, sourceUrl: body.url, language: body.language || language, article });
      return Response.json({ id });
    }
    if (!body.text || body.text.trim().length < 100) throw new Error("Give an article URL, or paste at least a paragraph of text.");
    const title = body.title?.trim() || body.text.trim().split("\n")[0].slice(0, 80);
    const id = createProject({
      title, sourceUrl: body.url, language: body.language || "en",
      article: { title, byline: "", excerpt: "", text: body.text.trim(), images: [] },
    });
    return Response.json({ id });
  } catch (e) {
    return errorResponse(e);
  }
}
