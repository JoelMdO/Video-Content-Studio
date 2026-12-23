import { describe, expect, it } from "vitest";
import { splitSentences } from "@/lib/voice/sentences";
import { FPS, fitShots } from "@/lib/voice/fit";
import { MAX_LINE, MAX_LINES, buildCues, cueTexts, toSrt } from "@/lib/voice/captions";
import { buildFcpxml } from "@/lib/export/fcpxml";
import { engineView, type VoiceEngineStatus } from "@/lib/voice/engineView";

describe("sentences (R3)", () => {
  it("splits narration into sentences, keeps abbreviations and decimals, joins one-word fragments", () => {
    expect(splitSentences("The plane climbed to 3.5 km. Then it stopped! Why? Nobody knew, e.g. the pilot.", "en"))
      .toEqual(["The plane climbed to 3.5 km.", "Then it stopped! Why?", "Nobody knew, e.g. the pilot."]);
    expect(splitSentences("  Hola mundo.   ¿Qué pasa aquí?  ", "es")).toEqual(["Hola mundo.", "¿Qué pasa aquí?"]);
    expect(splitSentences("", "en")).toEqual([]);
  });

  it("splits a sentence over 400 characters at its commas", () => {
    const long = Array.from({ length: 30 }, (_, i) => `clause number ${i} goes here`).join(", ") + ".";
    const parts = splitSentences(long, "en");
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 400)).toBe(true);
    expect(parts.join(" ")).toBe(long);
  });
});

describe("shot fitting (R9)", () => {
  it("scales each section's shots to its audio in whole frames, keeping proportions and the exact total", () => {
    const shots = [
      { code: "S01-01", sectionIndex: 0, durationSec: 2 },
      { code: "S01-02", sectionIndex: 0, durationSec: 6 },
      { code: "S02-01", sectionIndex: 1, durationSec: 3 },
      { code: "S03-01", sectionIndex: 2, durationSec: 3 }, // section without audio: not fitted
    ];
    const fitted = fitShots(shots, { sections: [{ index: 0, title: "", sentences: [], durationSec: 10.01 }, { index: 1, title: "", sentences: [], durationSec: 1.5 }, { index: 2, title: "", sentences: [] }] });
    expect(fitted["S01-01"] + fitted["S01-02"]).toBeCloseTo(Math.round(10.01 * FPS) / FPS, 9);
    expect(fitted["S01-02"] / fitted["S01-01"]).toBeCloseTo(3, 1);
    expect(fitted["S02-01"]).toBe(1.5);
    for (const v of Object.values(fitted)) expect(Number.isInteger(Math.round(v * FPS * 1e6) / 1e6)).toBe(true);
    expect(fitted["S03-01"]).toBeUndefined();
  });
});

describe("captions (R12)", () => {
  it("breaks text into lines of at most 42 characters and cues of at most 2 lines", () => {
    const sentence = "This is a fairly long sentence that has to be broken into several caption lines for the viewer to read comfortably.";
    const cues = cueTexts(sentence);
    expect(cues.length).toBeGreaterThan(1);
    for (const c of cues) {
      const lines = c.split("\n");
      expect(lines.length).toBeLessThanOrEqual(MAX_LINES);
      for (const l of lines) expect(l.length).toBeLessThanOrEqual(MAX_LINE);
    }
    expect(cues.join(" ").replace(/\n/g, " ")).toBe(sentence);
  });

  it("times cues from the sentence takes plus the gap, sections back to back; uploads spread by word count", () => {
    const cues = buildCues({
      gapSec: 0.3,
      sections: [
        { index: 0, title: "", durationSec: 3.6, sentences: [{ text: "One two three.", takeId: "a", durationSec: 1.5 }, { text: "Four five.", takeId: "b", durationSec: 1.5 }] },
        { index: 1, title: "", durationSec: 4, uploadId: "u", sentences: [{ text: "One.", takeId: "x", durationSec: 9 }, { text: "Two three four.", }] },
      ],
    });
    expect(cues.map((c) => [c.start, c.end, c.text])).toEqual([
      [0, 1.5, "One two three."],
      [1.8, 3.3, "Four five."],
      [3.6, 4.6, "One."],
      [4.6, 7.6, "Two three four."],
    ]);
    expect(toSrt(cues.slice(0, 2))).toBe("1\n00:00:00,000 --> 00:00:01,500\nOne two three.\n\n2\n00:00:01,800 --> 00:00:03,300\nFour five.\n");
  });
});

describe("FCPXML (R11)", () => {
  it("places every shot on lane 1 and every section's voiceover on lane -1 at its start and length, in frames", () => {
    const xml = buildFcpxml({
      title: "A & B <test>",
      shots: [
        { code: "S01-01", file: "/x/media/S01-01.png", kind: "image", start: 0, frames: 45 },
        { code: "S01-02", file: "/x/media/S01-02.mp4", kind: "video", start: 45, frames: 60, sourceFrames: 90 },
      ],
      audio: [{ name: "VO-01", file: "/x/audio/VO 01.wav", start: 0, frames: 105 }],
    });
    expect(xml).toContain('<fcpxml version="1.10">');
    expect(xml).toContain('frameDuration="1/30s" width="1920" height="1080"');
    expect(xml).toContain('<sequence format="r1" duration="105/30s"');
    expect(xml).toContain('<asset id="r2" name="S01-01" start="0s" duration="0s" hasVideo="1"'); // a still has no length
    expect(xml).toContain('<asset id="r3" name="S01-02" start="0s" duration="90/30s" hasVideo="1"');
    expect(xml).toContain('<asset-clip ref="r2" lane="1" name="S01-01" offset="0s" start="0s" duration="45/30s"/>');
    expect(xml).toContain('<asset-clip ref="r3" lane="1" name="S01-02" offset="45/30s" start="0s" duration="60/30s"/>');
    expect(xml).toContain('<asset-clip ref="r4" lane="-1" name="VO-01" offset="0s" start="0s" duration="105/30s"/>');
    expect(xml).toContain('src="file:///x/audio/VO%2001.wav"');
    expect(xml).toContain('<event name="A &amp; B &lt;test&gt;">');
    expect(xml.indexOf("S01-01")).toBeLessThan(xml.indexOf("S01-02"));
  });
});

describe("voice engine panel (R14)", () => {
  const base: VoiceEngineStatus = {
    mocked: false, url: "http://127.0.0.1:8189", local: true, installDir: "/d", installed: true, installing: false, installError: null,
    running: false, ready: false, error: null, startedByApp: false, starting: false, exited: null, logPath: "/l", comfyRunning: false, comfyStartedByApp: false,
  };
  it("offers install, then start, shows loading, and only lets takes run once the model is ready", () => {
    expect(engineView(null)).toEqual({ view: "hidden", ready: false });
    expect(engineView({ ...base, mocked: true })).toEqual({ view: "hidden", ready: true });
    expect(engineView({ ...base, installed: false }).view).toBe("install");
    expect(engineView({ ...base, installed: false }, "install").view).toBe("installing");
    expect(engineView({ ...base, installing: true }).view).toBe("installing");
    expect(engineView(base)).toEqual({ view: "start", ready: false });
    expect(engineView(base, "start").view).toBe("starting");
    expect(engineView({ ...base, running: true })).toEqual({ view: "starting", ready: false });
    expect(engineView({ ...base, running: true, error: "out of memory" }).view).toBe("failed");
    expect(engineView({ ...base, running: true, ready: true })).toEqual({ view: "ready", ready: true });
    expect(engineView({ ...base, local: false }).view).toBe("remote");
  });
});
