import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensureChromeCopy } from "@/lib/assets/render";

describe("Chrome copy", () => {
  it("R8: concurrent calls share one copy, and a finished copy is never replaced", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-copy-"));
    const src = path.join(root, "src");
    fs.mkdirSync(path.join(src, "sub"), { recursive: true });
    fs.writeFileSync(path.join(src, "chrome"), "binary");
    fs.writeFileSync(path.join(src, "sub", "data.bin"), "data");
    const dest = path.join(root, "cache", "v1", "shell");

    const [a, b, c] = await Promise.all([1, 2, 3].map(() => ensureChromeCopy(src, "chrome", dest)));
    expect(new Set([a, b, c])).toEqual(new Set([path.join(dest, "chrome")]));
    expect(fs.readFileSync(path.join(dest, "sub", "data.bin"), "utf8")).toBe("data");
    expect(fs.statSync(path.join(dest, "chrome")).mode & 0o111).not.toBe(0); // still executable
    expect(fs.readdirSync(path.dirname(dest))).toEqual(["shell"]); // no partial folders left

    // a render is running from the finished copy: asking again must not delete or rewrite it
    const before = fs.statSync(path.join(dest, "chrome")).ino;
    fs.writeFileSync(path.join(dest, "in-use.txt"), "x");
    await ensureChromeCopy(src, "chrome", dest);
    expect(fs.statSync(path.join(dest, "chrome")).ino).toBe(before);
    expect(fs.existsSync(path.join(dest, "in-use.txt"))).toBe(true);

    // another process finishes the copy while ours runs: ours is dropped, theirs stays
    const dest2 = path.join(root, "cache", "v1", "shell2");
    const first = ensureChromeCopy(src, "chrome", dest2);
    fs.mkdirSync(dest2, { recursive: true });
    fs.writeFileSync(path.join(dest2, "chrome"), "theirs");
    fs.writeFileSync(path.join(dest2, ".copy-complete"), "done");
    await first;
    expect(fs.readFileSync(path.join(dest2, "chrome"), "utf8")).toBe("theirs");
    expect(fs.readdirSync(path.dirname(dest2)).filter((n) => n.includes("partial"))).toEqual([]);
  });
});
