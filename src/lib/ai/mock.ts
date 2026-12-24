import type { AiStep } from "../settings";

let briefTakes = 0; // each mock brief differs, so tests can tell a new brief from an old one

let motionTakes = 0;

/** Canned outputs so the whole flow can be clicked through without a model (AI_PROVIDER=mock). */
export function mockOutput(step: AiStep | "translate" | "translate-title" | "motion", prompt: string): unknown {
  switch (step) {
    case "motion": {
      const m = prompt.match(/Shot (S\d{2}-\d{2})/);
      return { motionPrompt: `mock motion for shot ${m?.[1] ?? "?"}: the subject turns slowly, the camera drifts forward (take ${++motionTakes})` };
    }
    case "translate": {
      // the source section travels as JSON in the prompt; "[es]" marks every translated text
      const src = JSON.parse(/<source>([\s\S]*)<\/source>/.exec(prompt)![1]) as { beatTitle: string; narration: string; onScreenText: string; shotTexts: string[] };
      const es = (t: string) => (t ? `[es] ${t}` : "");
      // a narration containing [[no-translation]] comes back empty, so tests can try a failed section (R4)
      const narration = src.narration.includes("[[no-translation]]") ? "" : es(src.narration);
      return { beatTitle: es(src.beatTitle), narration, onScreenText: es(src.onScreenText), shotTexts: src.shotTexts.map(es) };
    }
    case "translate-title":
      return { title: `[es] ${/<title>([\s\S]*)<\/title>/.exec(prompt)![1]}` };
    case "narrative":
      return {
        thesis: "Airport slots and PPRs exist because runway and apron capacity is finite.",
        tension: "Why can't a pilot simply fly to any airport whenever they want?",
        payoff: "Slots and PPRs are the booking system that keeps busy airfields safe and predictable.",
        audience: "Aviation enthusiasts and new pilots who know the basics of flight planning.",
        keyPoints: ["Capacity is limited", "Airports are graded by coordination level", "Slots manage scheduled traffic", "PPR manages private and GA access"],
      };
    case "beats":
      return {
        beats: [
          { title: "The closed door", purpose: "setup", summary: "A pilot is ready to go but the airport says no.", emotion: "curiosity" },
          { title: "Finite runways", purpose: "explanation", summary: "Every airfield has a hard capacity limit.", emotion: "understanding" },
          { title: "Levels of coordination", purpose: "explanation", summary: "IATA levels 1 to 3 decide how strict access is.", emotion: "clarity" },
          { title: "Slots", purpose: "example", summary: "Airlines book time windows months ahead.", emotion: "insight" },
          { title: "PPR", purpose: "turn", summary: "Smaller users ask permission in advance.", emotion: "relief" },
          { title: "Putting it together", purpose: "resolution", summary: "Both tools keep the airfield predictable.", emotion: "confidence" },
        ],
      };
    case "hooks":
      return {
        hooks: [
          { style: "question", text: "What if your flight plan is perfect, and the airport still says no?" },
          { style: "surprising fact", text: "At the busiest airports, the right to land is booked months in advance." },
          { style: "scenario", text: "Engines ready, fuel loaded, weather perfect. And you are not allowed to come." },
        ],
        bookends: [
          { concept: "A pilot looking at a closed gate at the edge of an apron", opening: "We open on the closed gate and a pilot checking their watch.", closing: "The gate opens: the pilot now holds a slot confirmation." },
          { concept: "A departure board full of flights", opening: "A busy board and the question: who decides these times?", closing: "Back to the board, now every line reads as a booked slot." },
        ],
      };
    case "script": {
      const m = prompt.match(/Section (\d+) of (\d+)/);
      return {
        narration: `Mock narration for section ${m?.[1] ?? "?"}. Replace the mock provider with Ollama to get real text.`,
        onScreenText: `Section ${m?.[1] ?? "?"}`,
      };
    }
    case "brief": {
      const m = prompt.match(/Shot (S\d{2}-\d{2})/);
      const take = ++briefTakes;
      return {
        brief: `Mock brief for shot ${m?.[1] ?? "?"} (take ${take}): a clean composition with the key subject centred, calm colours and room for the on-screen text.`,
        sketchPrompt: `mock subject of shot ${m?.[1] ?? "?"}, centred, medium shot (take ${take})`,
      };
    }
    case "storyboard": {
      const m = prompt.match(/Section (\d+) of (\d+)/);
      const n = m?.[1] ?? "?";
      return {
        shots: [
          { visual: `Mock wide shot that opens section ${n}.`, onScreenText: `Section ${n}`, assetType: "b-roll" },
          { visual: `Mock close-up that supports section ${n}.`, onScreenText: "", assetType: "generated-image" },
        ],
      };
    }
  }
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : The mock brief also returns a sketch prompt. 007 (2026-12-24): a mock motion prompt (AI motion draft).
// Impact     : Tests and e2e only.
//              004: canned translations ("[es] " + the English text) for the Spanish version.
