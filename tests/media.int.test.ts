import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GET as stream } from "@/app/api/projects/[id]/media/[mediaId]/route";
import { db, schema } from "@/lib/db";
import { projectDir } from "@/lib/config";
import { MAX_UPLOAD_BYTES, setUploadLimit, validateUpload } from "@/lib/assets/media";
import { deleteProject } from "@/lib/projects";
import { projectWithAssets, uploadRaw } from "./helpers";

async function send(id: string, file: { name: string; type: string; body: BodyInit | ReadableStream<Uint8Array> }, ref = "S01-01") {
  return uploadRaw(id, file, ref);
}

async function get(id: string, mediaId: string, headers: Record<string, string> = {}) {
  return stream(new Request("http://test/api", { headers }), { params: Promise.resolve({ id, mediaId }) } as never);
}

const png = () => ({ name: "shot.png", type: "image/png", body: Buffer.from("89504e470d0a1a0a", "hex") });

describe("media files", () => {
  it("R11: accepts only image or video files under the size limit, under a generated name", async () => {
    const id = await projectWithAssets();
    const ok = await send(id, png());
    expect(ok.status).toBe(200);
    const row = db.select().from(schema.media).all().find((m) => m.id === ok.json.mediaId)!;
    expect(row).toMatchObject({ projectId: id, kind: "image", role: "final", ref: "S01-01", source: "upload", mime: "image/png" });
    expect(row.path).toMatch(/^media\/[\w-]+\.png$/); // generated, the client's file name is not used
    expect(fs.existsSync(path.join(projectDir(id), row.path))).toBe(true);

    const video = await send(id, { name: "clip.mp4", type: "video/mp4", body: "x" });
    expect(video.status).toBe(200);

    for (const bad of [
      { name: "run.exe", type: "application/octet-stream", body: "x" },
      { name: "logo.svg", type: "image/svg+xml", body: "<svg/>" },
      { name: "page.png", type: "text/html", body: "<html>" }, // type does not match the extension
      { name: "clip.png", type: "video/mp4", body: "x" },
    ]) {
      const r = await send(id, bad);
      expect(r.status, bad.name).toBe(400);
    }
    expect((await send(id, png(), "../../x")).status).toBe(400); // not a shot code
    expect((await send("nope", png())).status).toBe(404);
    // size limit: 2 GB, checked from the declared size
    expect(() => validateUpload({ name: "big.mp4", type: "video/mp4", size: MAX_UPLOAD_BYTES + 1 })).toThrow(/2 GB/);
    expect(() => validateUpload({ name: "ok.mp4", type: "video/mp4", size: MAX_UPLOAD_BYTES })).not.toThrow();
    // a declared size over the limit is refused before anything is written
    expect((await uploadRaw(id, { name: "big.mp4", type: "video/mp4", body: "x" }, "S01-01", { "content-length": String(MAX_UPLOAD_BYTES * 2) })).status).toBe(413);
    // a chunked body with no content-length is cut off at the limit and the partial file is deleted
    setUploadLimit(10);
    try {
      const chunks = ["12345", "67890", "abcde"];
      const body = new ReadableStream<Uint8Array>({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); } });
      const cut = await send(id, { name: "chunked.mp4", type: "video/mp4", body });
      expect(cut.status).toBe(413);
      const ok = await send(id, { name: "small.mp4", type: "video/mp4", body: "1234567890" });
      expect(ok.status).toBe(200);
    } finally {
      setUploadLimit(MAX_UPLOAD_BYTES);
    }
    expect(fs.readdirSync(path.join(projectDir(id), "media")).length).toBe(db.select().from(schema.media).all().filter((m) => m.projectId === id).length);
    expect(db.select().from(schema.media).all().filter((m) => m.projectId === id)).toHaveLength(3);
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

    const gone = db.select().from(schema.media).all().find((m) => m.id === json.mediaId)!;
    fs.rmSync(path.join(projectDir(a), gone.path)); // a recorded file that vanished is a 404, not an error
    expect((await get(a, json.mediaId!)).status).toBe(404);

    deleteProject(a);
    expect(fs.existsSync(projectDir(b))).toBe(true);
    expect(fs.existsSync(path.join(process.env.DATA_DIR!, "projects", a))).toBe(false); // folder removed with the project
  });
});
