import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { POST as upload } from "@/app/api/projects/[id]/media/route";
import { GET as stream } from "@/app/api/projects/[id]/media/[mediaId]/route";
import { db, schema } from "@/lib/db";
import { projectDir } from "@/lib/config";
import { MAX_UPLOAD_BYTES, validateUpload } from "@/lib/assets/media";
import { deleteProject } from "@/lib/projects";
import { projectWithAssets } from "./helpers";

async function send(id: string, file: File, ref = "S01-01") {
  const form = new FormData();
  form.set("file", file);
  form.set("role", "final");
  form.set("ref", ref);
  const res = await upload(new Request("http://test/api", { method: "POST", body: form }), { params: Promise.resolve({ id }) } as never);
  return { status: res.status, json: (await res.json()) as { mediaId?: string; error?: string } };
}

async function get(id: string, mediaId: string, headers: Record<string, string> = {}) {
  return stream(new Request("http://test/api", { headers }), { params: Promise.resolve({ id, mediaId }) } as never);
}

const png = () => new File([Buffer.from("89504e470d0a1a0a", "hex")], "shot.png", { type: "image/png" });

describe("media files", () => {
  it("R11: accepts only image or video files under the size limit, under a generated name", async () => {
    const id = await projectWithAssets();
    const ok = await send(id, png());
    expect(ok.status).toBe(200);
    const row = db.select().from(schema.media).all().find((m) => m.id === ok.json.mediaId)!;
    expect(row).toMatchObject({ projectId: id, kind: "image", role: "final", ref: "S01-01", source: "upload", mime: "image/png" });
    expect(row.path).toMatch(/^media\/[\w-]+\.png$/); // generated, the client's file name is not used
    expect(fs.existsSync(path.join(projectDir(id), row.path))).toBe(true);

    const video = await send(id, new File(["x"], "clip.mp4", { type: "video/mp4" }));
    expect(video.status).toBe(200);

    for (const bad of [
      new File(["x"], "run.exe", { type: "application/octet-stream" }),
      new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" }),
      new File(["<html>"], "page.png", { type: "text/html" }), // type does not match the extension
      new File(["x"], "clip.png", { type: "video/mp4" }),
    ]) {
      const r = await send(id, bad);
      expect(r.status, bad.name).toBe(400);
    }
    expect((await send(id, png(), "../../x")).status).toBe(400); // not a shot code
    expect((await send("nope", png())).status).toBe(404);
    // size limit: 2 GB, checked from the declared size
    expect(() => validateUpload({ name: "big.mp4", type: "video/mp4", size: MAX_UPLOAD_BYTES + 1 })).toThrow(/2 GB/);
    expect(() => validateUpload({ name: "ok.mp4", type: "video/mp4", size: MAX_UPLOAD_BYTES })).not.toThrow();
    const huge = await upload(new Request("http://test/api", { method: "POST", headers: { "content-length": String(MAX_UPLOAD_BYTES * 2) }, body: new FormData() }), { params: Promise.resolve({ id }) } as never);
    expect(huge.status).toBe(413);
    expect(db.select().from(schema.media).all().filter((m) => m.projectId === id)).toHaveLength(2);
  });

  it("R11: serves only files recorded for that project from inside its folder", async () => {
    const a = await projectWithAssets();
    const b = await projectWithAssets();
    const { json } = await send(a, png());
    const res = await get(a, json.mediaId!);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await res.arrayBuffer()).toString("hex")).toBe("89504e470d0a1a0a");
    const part = await get(a, json.mediaId!, { range: "bytes=0-3" });
    expect(part.status).toBe(206);
    expect((await part.arrayBuffer()).byteLength).toBe(4);

    expect((await get(b, json.mediaId!)).status).toBe(404); // another project's id
    expect((await get(a, "missing")).status).toBe(404);

    // a row that points outside the folder is never served, even if the file exists
    fs.writeFileSync(path.join(projectDir(b), "secret.txt"), "secret");
    const evil = (p: string, id = "evil" + Math.random()) => {
      db.insert(schema.media).values({ id, projectId: a, kind: "image", role: "final", ref: "S01-01", path: p, mime: "image/png", bytes: 1, source: "upload", createdAt: 1 }).run();
      return id;
    };
    expect((await get(a, evil(`../${b}/secret.txt`))).status).toBe(404);
    expect((await get(a, evil("../../studio.db"))).status).toBe(404);
    expect((await get(a, evil(path.join(projectDir(b), "secret.txt")))).status).toBe(404);
    fs.symlinkSync(path.join(projectDir(b), "secret.txt"), path.join(projectDir(a), "media", "link.png"));
    expect((await get(a, evil("media/link.png"))).status).toBe(404);

    deleteProject(a);
    expect(fs.existsSync(projectDir(b))).toBe(true);
    expect(fs.existsSync(path.join(process.env.DATA_DIR!, "projects", a))).toBe(false); // folder removed with the project
  });
});
