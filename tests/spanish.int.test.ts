import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { projectDir } from "@/lib/config";
import { silentWav } from "@/lib/voice/audio";
import { GET as refGet, POST as refPost } from "@/app/api/voice/reference/route";
import { POST as translatePost } from "@/app/api/projects/[id]/translate/route";
import { GET as projectGet } from "@/app/api/projects/[id]/route";
import { GET as voGet } from "@/app/api/projects/[id]/voiceover/route";
import { approveAnimate, exportAction, history, projectSteps, projectWithApprovedAssets, projectWithApprovedScript, setSettings, step, voiceover } from "./helpers";

const STUDIO = { origin: "http://localhost:3000", host: "localhost:3000" };
const FFMPEG = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find((f) => fs.existsSync(f)) ?? "ffmpeg";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "es-test-"));
const mock = { provider: "mock", model: "mock" };
const allMock = { narrative: mock, beats: mock, hooks: mock, script: mock, storyboard: mock, brief: mock };

function tone(name: string, sec: number) {
  const out = path.join(tmp, name);
  execFileSync(FFMPEG, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=440:duration=${sec}`, out]);
  return out;
}

async function translate(id: string, body: unknown = { language: "es" }, type = "application/json") {
  const res = await translatePost(new Request("http://localhost:3000/api", { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) } as never);
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function setRef(file: string, lang: string) {
  const res = await refPost(new Request(`http://localhost:3000/api?lang=${lang}&name=${encodeURIComponent(path.basename(file))}`, { method: "POST", headers: { "content-type": "audio/wav", ...STUDIO }, body: fs.readFileSync(file) }));
  return { status: res.status, json: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function project(id: string) {
  const res = await projectGet(new Request("http://test/api"), { params: Promise.resolve({ id }) } as never);
  return (await res.json()) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const versionsOf = (sourceId: string) => db.select().from(schema.projects).where(eq(schema.projects.sourceProjectId, sourceId)).all();
const mediaRow = (mediaId: string) => db.select().from(schema.media).where(eq(schema.media.id, mediaId)).get()!;
const removeRefs = () => { for (const f of ["reference.wav", "reference-en.wav", "reference-es.wav"]) fs.rmSync(path.join(process.env.DATA_DIR!, "voice", f), { force: true }); };

/** An approved English project and its Spanish version with the translated script approved. */
async function approvedSpanish() {
  const en = await projectWithApprovedAssets();
  const made = await translate(en);
  expect(made.status, made.json.error).toBe(200);
  const es = made.json.projectId as string;
  const ok = await step(es, "script", { action: "approve" });
  expect(ok.status, ok.json.error).toBe(200);
  return { en, es, steps: ok.json.steps };
}

const savedEnv = { ...process.env };
afterEach(async () => {
  for (const k of ["AI_PROVIDER", "VOICE_ENGINE_URL"]) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
  await setSettings(allMock);
});

describe("making the Spanish version (R1-R4)", () => {
  it("R1: is refused until the English script and visual assets are approved", async () => {
    const id = await projectWithApprovedScript();
    const r = await translate(id);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("Approve the visual assets first");
    await step(id, "script", { action: "unapprove" });
    expect((await translate(id)).json.error).toContain("Approve the script first");
    expect(versionsOf(id)).toHaveLength(0);
    expect((await translate(id, { language: "fr" })).status).toBe(400);
  });

  it("F71: refuses a body that is not sent as JSON (a plain form post from another site)", async () => {
    const en = await projectWithApprovedAssets();
    expect((await translate(en, { language: "es" }, "text/plain")).status).toBe(415);
    expect(versionsOf(en)).toHaveLength(0);
  });

  it("R2: makes a linked Spanish project with a translated title and a draft script with the same sections; the English project is unchanged", async () => {
    const en = await projectWithApprovedAssets();
    const before = await projectSteps(en);
    const r = await translate(en);
    expect(r.status, r.json.error).toBe(200);
    expect(r.json.created).toBe(true);
    const es = await project(r.json.projectId);
    expect(es.project).toMatchObject({ language: "es", sourceProjectId: en, title: "[es] Test article" });
    const enScript = before.script.data.sections;
    const script = es.steps.script;
    expect(script.status).toBe("draft");
    expect(script.source).toBe("ai");
    expect(script.data.sections).toHaveLength(enScript.length);
    script.data.sections.forEach((s: { kind: string; narration: string; beatTitle: string }, i: number) => {
      expect(s.kind).toBe(enScript[i].kind);
      expect(s.narration).toBe(`[es] ${enScript[i].narration}`);
      expect(s.beatTitle).toBe(`[es] ${enScript[i].beatTitle}`);
    });
    for (const k of ["article", "narrative", "beats", "hooks"]) {
      expect(es.steps[k].status).toBe("approved");
      expect(es.steps[k].stale).toBe(false);
    }
    expect(es.steps.storyboard).toBeUndefined(); // carried over only when the Spanish script is approved
    expect(es.linked).toEqual({ source: { id: en, title: "Test article" }, spanish: null });
    expect((await project(en)).linked).toEqual({ source: null, spanish: { id: r.json.projectId, title: "[es] Test article" } });
    const after = await projectSteps(en);
    for (const k of Object.keys(before)) expect(after[k].version).toBe(before[k].version);
  });

  it("R3: a second request opens the Spanish version instead of making another; a Spanish project cannot be translated again", async () => {
    const en = await projectWithApprovedAssets();
    const first = await translate(en);
    const again = await translate(en);
    expect(again.json).toEqual({ projectId: first.json.projectId, created: false });
    expect(versionsOf(en)).toHaveLength(1);
    expect((await translate(first.json.projectId)).json.error).toContain("already a Spanish version");
  });

  it("R4: when a section's translation fails or comes back empty, no project is made and the error names the section by number", async () => {
    const en = await projectWithApprovedAssets();
    await setSettings({ ...allMock, script: { provider: "ollama", model: "qwen3:8b" } }); // closed port in tests
    const r = await translate(en);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("failed to translate section 1");
    expect(versionsOf(en)).toHaveLength(0);

    await setSettings(allMock);
    const script = (await history(en, "script"))[0].data;
    script.sections[1].narration = "[[no-translation]] Secret beat text.";
    await step(en, "script", { action: "save", data: script });
    expect((await step(en, "script", { action: "approve" })).status).toBe(200);
    const empty = await translate(en);
    expect(empty.status).toBe(400);
    expect(empty.json.error).toContain("returned no translation for section 2");
    expect(empty.json.error).not.toContain(script.sections[1].beatTitle); // F65: the logged message carries no script text
    expect(versionsOf(en)).toHaveLength(0);
    const ids = new Set(db.select().from(schema.projects).all().map((p) => p.id));
    for (const folder of fs.readdirSync(path.join(process.env.DATA_DIR!, "projects"))) expect(ids.has(folder), folder).toBe(true); // no orphan folder
  });
});

describe("retranslating one section (R11)", () => {
  it("R11: replaces only that section with a new translation; other sections keep Joel's edits; refused once approved", async () => {
    const en = await projectWithApprovedAssets();
    const es = (await translate(en)).json.projectId as string;
    const enScript = (await projectSteps(en)).script.data.sections;
    const script = (await history(es, "script"))[0].data;
    script.sections[0].narration = "Mi propia versión.";
    script.sections[1].narration = "Una traducción floja.";
    await step(es, "script", { action: "save", data: script });
    const r = await translate(es, { action: "retranslate", section: 1 });
    expect(r.status, r.json.error).toBe(200);
    const after = r.json.steps.script;
    expect(after.status).toBe("draft");
    expect(after.source).toBe("ai");
    expect(after.data.sections[1]).toMatchObject({ kind: enScript[1].kind, narration: `[es] ${enScript[1].narration}` });
    expect(after.data.sections[0].narration).toBe("Mi propia versión.");
    expect(after.data.sections).toHaveLength(enScript.length);
    expect((await translate(es, { action: "retranslate", section: 99 })).json.error).toContain("Unknown section 100");
    expect((await translate(en, { action: "retranslate", section: 0 })).json.error).toContain("Spanish version only");
    await step(es, "script", { action: "approve" });
    expect((await translate(es, { action: "retranslate", section: 1 })).json.error).toContain("reopen it");
  });

  it("F74: refuses to retranslate when the Spanish sections no longer match the English ones", async () => {
    const en = await projectWithApprovedAssets();
    const es = (await translate(en)).json.projectId as string;
    const script = (await history(es, "script"))[0].data;
    await step(es, "script", { action: "save", data: { sections: script.sections.slice(1) } });
    const r = await translate(es, { action: "retranslate", section: 0 });
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("no longer match the English ones");
  });

  it("F72: after the carry-over, a retranslated section's shot texts reach the storyboard at the next approval", async () => {
    const { es } = await approvedSpanish();
    const board = (await history(es, "storyboard"))[0].data;
    const translated = board.sections[0].shots[0].onScreenText;
    board.sections[0].shots[0].onScreenText = "Texto viejo";
    await step(es, "storyboard", { action: "unapprove" });
    await step(es, "storyboard", { action: "save", data: board });
    expect((await step(es, "storyboard", { action: "approve" })).status).toBe(200);
    await step(es, "script", { action: "unapprove" });
    expect((await translate(es, { action: "retranslate", section: 0 })).status).toBe(200);
    const r = await step(es, "script", { action: "approve" });
    expect(r.status, r.json.error).toBe(200);
    expect(r.json.steps.storyboard.data.sections[0].shots[0].onScreenText).toBe(translated);
    expect(r.json.steps.assets.data.shots[0].onScreenText).toBe(translated);
    expect(JSON.parse(fs.readFileSync(path.join(projectDir(es), "translation.json"), "utf8")).pending).toEqual([]);
  });
});

describe("approving the Spanish script (R5, R6)", () => {
  it("R5: refuses a Spanish script whose sections differ from the English ones", async () => {
    const en = await projectWithApprovedAssets();
    const es = (await translate(en)).json.projectId as string;
    const script = (await history(es, "script"))[0].data;
    const removed = { sections: script.sections.slice(0, -1) };
    expect((await step(es, "script", { action: "save", data: removed })).status).toBe(200);
    const r = await step(es, "script", { action: "approve" });
    expect(r.status).toBe(400);
    expect(r.json.error).toContain(`the Spanish script has ${script.sections.length - 1} sections but the English one has ${script.sections.length}`);
    const swapped = { sections: script.sections.map((s: { kind: string }, i: number) => (i === 0 ? { ...s, kind: "beat" } : s)) };
    await step(es, "script", { action: "save", data: swapped });
    expect((await step(es, "script", { action: "approve" })).json.error).toContain("section 1 is a beat in Spanish but a bookend-open in English");
    expect((await projectSteps(es)).storyboard).toBeUndefined();
  });

  it("R6: the first approval brings in the storyboard and approved assets with Spanish text, reusing every file; nothing is stale", async () => {
    const { en, es, steps } = await approvedSpanish();
    const enSteps = await projectSteps(en);
    expect(steps.storyboard.status).toBe("approved");
    expect(steps.assets.status).toBe("approved");
    for (const k of ["article", "narrative", "beats", "hooks", "script", "storyboard", "assets"]) expect(steps[k].stale, k).toBe(false);
    const board = steps.storyboard.data.sections;
    expect(board[0].beatTitle).toBe(steps.script.data.sections[0].beatTitle);
    expect(board[0].shots[0].onScreenText).toBe(`[es] ${enSteps.storyboard.data.sections[0].shots[0].onScreenText}`);
    expect(board[0].shots[1].onScreenText).toBe(""); // an empty text stays empty
    const enShots = enSteps.assets.data.shots;
    const esShots = steps.assets.data.shots;
    expect(esShots.map((s: { code: string }) => s.code)).toEqual(enShots.map((s: { code: string }) => s.code));
    esShots.forEach((s: { finalId: string; code: string }, i: number) => {
      expect(s.finalId).toBeTruthy();
      expect(s.finalId).not.toBe(enShots[i].finalId);
      const mine = path.join(projectDir(es), mediaRow(s.finalId).path);
      const theirs = path.join(projectDir(en), mediaRow(enShots[i].finalId).path);
      expect(mediaRow(s.finalId).projectId).toBe(es);
      expect(fs.statSync(mine).ino).toBe(fs.statSync(theirs).ino); // hardlinked: the same file, no copy, no new image
    });
    // F63: a later approval does not copy again; it re-stamps the storyboard with the edited title, and nothing is stale
    await step(es, "script", { action: "unapprove" });
    const script = (await history(es, "script"))[0].data;
    script.sections[0].beatTitle = "Apertura";
    await step(es, "script", { action: "save", data: script });
    const again = await step(es, "script", { action: "approve" });
    expect(again.status, again.json.error).toBe(200);
    for (const k of ["script", "storyboard", "assets"]) expect(again.json.steps[k].stale, k).toBe(false);
    expect(again.json.steps.storyboard.data.sections[0].beatTitle).toBe("Apertura");
    expect(again.json.steps.assets.data.shots[0].sectionTitle).toBe("Apertura");
    expect(again.json.steps.assets.status).toBe("approved");
    expect(again.json.steps.assets.data.shots[0].finalId).toBe(esShots[0].finalId); // the same reused files
    expect(db.select().from(schema.media).where(eq(schema.media.projectId, es)).all()).toHaveLength(esShots.length);
    expect((await projectSteps(en)).assets.version).toBe(enSteps.assets.version);
  });

  it("F62: when the English storyboard is no longer approved, approving the Spanish script changes nothing", async () => {
    const en = await projectWithApprovedAssets();
    const es = (await translate(en)).json.projectId as string;
    await step(en, "storyboard", { action: "unapprove" });
    const r = await step(es, "script", { action: "approve" });
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("no longer has an approved storyboard");
    const steps = await projectSteps(es);
    expect(steps.script.status).toBe("draft");
    expect(steps.storyboard).toBeUndefined();
    expect(db.select().from(schema.media).where(eq(schema.media.projectId, es)).all()).toHaveLength(0);
  });

  it("F75: a failure inside the approval rolls everything back", async () => {
    const en = await projectWithApprovedAssets();
    const es = (await translate(en)).json.projectId as string;
    fs.writeFileSync(path.join(projectDir(es), "media"), "not a folder"); // the first file copy fails, after the approval was written
    const r = await step(es, "script", { action: "approve" });
    expect(r.status).toBe(400);
    const steps = await projectSteps(es);
    expect(steps.script.status).toBe("draft");
    expect(steps.storyboard).toBeUndefined();
    expect(steps.assets).toBeUndefined();
    expect(db.select().from(schema.media).where(eq(schema.media.projectId, es)).all()).toHaveLength(0);
    fs.rmSync(path.join(projectDir(es), "media"));
    expect((await step(es, "script", { action: "approve" })).json.steps.assets.status).toBe("approved"); // and it works once fixed
  });

  it("F69: when the English storyboard changed after the translation, the English on-screen texts are kept and Joel is told", async () => {
    const en = await projectWithApprovedAssets();
    const es = (await translate(en)).json.projectId as string;
    await step(en, "storyboard", { action: "unapprove" });
    expect((await step(en, "storyboard", { action: "approve" })).status).toBe(200); // a new approved version
    const r = await step(es, "script", { action: "approve" });
    expect(r.status, r.json.error).toBe(200);
    expect(r.json.note).toContain("kept in English");
    const enBoard = (await projectSteps(en)).storyboard.data;
    expect(r.json.steps.storyboard.data.sections[0].shots[0].onScreenText).toBe(enBoard.sections[0].shots[0].onScreenText);
  });
});

describe("Spanish voice and package (R7-R9)", () => {
  it("R8: a reference is saved per language without replacing the other", async () => {
    expect((await setRef(tone("en.wav", 6), "en")).status).toBe(200);
    const es = await setRef(tone("es.wav", 7), "es");
    expect(es.status, es.json.error).toBe(200);
    expect(es.json.voice.references).toEqual({ en: { name: "en.wav", sec: 6 }, es: { name: "es.wav", sec: 7 } });
    const play = await refGet(new Request("http://localhost:3000/api/voice/reference?lang=es", { headers: { host: "localhost:3000" } }));
    expect(play.status).toBe(200);
    expect((await refGet(new Request("http://localhost:3000/api/voice/reference?lang=fr", { headers: { host: "localhost:3000" } }))).status).toBe(400);
    expect((await setRef(tone("fr.wav", 6), "fr")).status).toBe(400);
  });

  it("F70: a Phase 4a reference (reference.wav) is read as the English one until an English recording replaces it", async () => {
    removeRefs();
    const voiceDir = path.join(process.env.DATA_DIR!, "voice");
    fs.mkdirSync(voiceDir, { recursive: true });
    fs.copyFileSync(tone("old.wav", 6), path.join(voiceDir, "reference.wav"));
    const value = JSON.stringify({ exaggeration: 0.5, cfgWeight: 0.5, watermark: true, referenceName: "old.wav", referenceSec: 6 });
    db.insert(schema.settings).values({ key: "voice", value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } }).run();
    const { getVoiceSettings, pickReference } = await import("@/lib/voice/settings");
    expect(getVoiceSettings().references).toEqual({ en: { name: "old.wav", sec: 6 } });
    expect(pickReference("en")!.file).toMatch(/voice\/reference\.wav$/);
    expect((await setRef(tone("new.wav", 6), "en")).status).toBe(200);
    expect(fs.existsSync(path.join(voiceDir, "reference.wav"))).toBe(false);
    expect(getVoiceSettings().references.en).toEqual({ name: "new.wav", sec: 6 });
  });

  it("R7: Spanish takes use the Spanish reference, English when Joel picks it, and English with a note when there is no Spanish one", async () => {
    const { es } = await approvedSpanish();
    expect((await voiceover(es, { action: "start" })).status).toBe(200);
    removeRefs();
    expect((await setRef(tone("en2.wav", 6), "en")).status).toBe(200);
    expect((await setRef(tone("es2.wav", 6), "es")).status).toBe(200);
    const seen: { language: string; reference: string }[] = [];
    const engine = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        seen.push(JSON.parse(raw));
        res.writeHead(200, { "content-type": "audio/wav", "x-duration": "1" });
        res.end(silentWav(1));
      });
    });
    await new Promise<void>((r) => engine.listen(0, "127.0.0.1", r));
    process.env.VOICE_ENGINE_URL = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
    process.env.AI_PROVIDER = "ollama";
    try {
      const reference = async () => (await (await voGet(new Request("http://test/api"), { params: Promise.resolve({ id: es }) } as never)).json()).reference;
      expect(await reference()).toEqual({ wanted: "es", using: "es", fallback: false });
      expect((await voiceover(es, { action: "retake", section: 0, sentence: 0 })).status).toBe(200);
      expect(seen.at(-1)).toMatchObject({ language: "es" });
      expect(seen.at(-1)!.reference).toMatch(/reference-es\.wav$/);

      const picked = await voiceover(es, { action: "reference", lang: "en" });
      expect(picked.json.reference).toEqual({ wanted: "en", using: "en", fallback: false });
      await voiceover(es, { action: "retake", section: 0, sentence: 0 });
      expect(seen.at(-1)).toMatchObject({ language: "es" }); // still spoken in Spanish, in the English recording's voice
      expect(seen.at(-1)!.reference).toMatch(/reference-en\.wav$/);

      await voiceover(es, { action: "reference", lang: "es" });
      fs.rmSync(path.join(process.env.DATA_DIR!, "voice", "reference-es.wav"));
      expect(await reference()).toEqual({ wanted: "es", using: "en", fallback: true });
      await voiceover(es, { action: "retake", section: 0, sentence: 0 });
      expect(seen.at(-1)!.reference).toMatch(/reference-en\.wav$/);
    } finally {
      await new Promise((r) => engine.close(r));
    }
  });

  it("R9: the Spanish project exports its own complete package with Spanish captions", async () => {
    const { es } = await approvedSpanish();
    expect((await voiceover(es, { action: "start" })).status).toBe(200);
    for (const s of (await history(es, "voiceover"))[0].data.sections) {
      const r = await voiceover(es, { action: "generate", section: s.index });
      expect(r.status, r.json.error).toBe(200);
    }
    const ok = await voiceover(es, { action: "approve" });
    expect(ok.status, ok.json.error).toBe(200);
    await approveAnimate(es);
    const ex = await exportAction(es, "export");
    expect(ex.status, ex.json.error).toBe(200);
    const folder = ex.json.folder as string;
    expect(folder.startsWith(path.join(projectDir(es), "export") + path.sep)).toBe(true);
    const shots = (await history(es, "assets"))[0].data.shots as { code: string }[];
    expect(fs.readdirSync(path.join(folder, "media")).sort()).toEqual(shots.map((s) => `${s.code}.png`).sort());
    expect(fs.readFileSync(path.join(folder, "captions.srt"), "utf8")).toContain("[es] Mock narration for section 1.");
    expect(fs.existsSync(path.join(folder, "timeline.fcpxml"))).toBe(true);
  });
});
