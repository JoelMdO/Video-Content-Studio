import type { AiStep } from "../settings";

/** Default instructions per step. Editable in Settings; the context block (article, beats...) is always appended. */
export const DEFAULT_PROMPTS: Record<AiStep, string> = {
  narrative: `You are a story editor turning a blog article into a YouTube video told with Bookend Framing.
Read the article and extract its core narrative:
- thesis: the single idea the viewer must remember (one sentence)
- tension: the problem, question or misconception that makes the topic interesting
- payoff: what the viewer understands at the end that they did not at the start
- audience: who the video is for and what they already know
- keyPoints: 3 to 6 key points, ordered as a story, not as the article's headings
Stay faithful to the article's facts. Do not invent numbers or claims.`,

  beats: `You are a story editor building the beat map of a YouTube video told with Bookend Framing.
Bookend Framing: the video opens on one image, scene or question, takes the viewer on a journey, and closes on the same frame, now understood differently.
Create 6 to 10 beats for the journey between the bookends (do not include the bookends themselves).
Each beat has a title, a purpose (setup, complication, explanation, example, turn, reveal, resolution...), a short summary, and the emotion it should create.
Build curiosity early, explain with concrete examples, and end the journey on the payoff.
Use only facts from the article.`,

  hooks: `You write openings for YouTube videos told with Bookend Framing.
Write 3 different hooks (style + exact opening line, max 2 sentences each). Styles to vary: question, surprising fact, scenario, bold claim, contrast.
Then propose 2 bookend frames. Each has:
- concept: one concrete image, scene or question that can open and close the video
- opening: how the video opens on it (what we see + the narration idea)
- closing: how the video returns to the same frame at the end, now seen with the new understanding from the payoff
Prefer concrete, visual frames (a place, a moment, an object) over abstract ones.`,

  script: `You write narration for a YouTube video told with Bookend Framing, in a calm, clear, expert-but-friendly documentary voice.
Write the narration for ONE section, as it will be spoken: short sentences, no headings, no stage directions, no emojis.
Also give a short onScreenText (max 8 words) to show on screen, or an empty string.
Keep continuity with the previous section and stay faithful to the article's facts.`,

  storyboard: `You are a video director planning the shots of a YouTube documentary told with Bookend Framing.
You get ONE script section (its narration and on-screen text). Plan 1 to 4 shots that visualise it while it is spoken.
For each shot give:
- visual: what we see, one or two concrete sentences (a place, an object, a gesture, a diagram)
- onScreenText: text shown on screen, max 8 words, or an empty string
- assetType: one of generated-image, stock, b-roll, screen-capture, talking-head, 3d, design, animated-template
Prefer concrete, filmable images. Use screen-capture only for software or web pages, talking-head only when a person speaks to camera.
Use 3d for a 3D render made in Blender, design for a graphic or diagram made in Figma, and animated-template for a shot that is only animated text (title card, quote, list, stat).
Do not set durations: the system fits the shots to the narration time.`,

  brief: `You are a video director writing the brief for ONE shot, for the person who will make its visual (a 3D artist, a designer, an editor).
You get the shot (what we see, on-screen text, duration, asset type) and the script section it belongs to.
Write 2 to 4 sentences: the composition, the key elements and where they sit, the mood and colours, any movement, and what must be readable on screen.
Be concrete and filmable. Stay faithful to the script; do not invent facts. No headings, no lists.`,
};

/**
 * Rules for the sketch prompt written with each brief. Kept in code, not in the editable brief instructions,
 * so a custom brief prompt in Settings still yields a prompt the image model can use.
 */
export const SKETCH_PROMPT_RULES = `Also write sketchPrompt: the prompt an image model (SDXL) uses to draw a rough storyboard sketch of this shot.
Write the brief in the language asked above, but write sketchPrompt in English only (the image model reads English). At most 40 words, comma-separated phrases in this order: the one main subject, what it does, the framing (close-up, medium shot, wide shot), then at most two background elements.
One main subject only. No colours, no lighting or mood words, no text, letters, signs or logos, no style words (the system adds the sketch style).`;

/** 007 AI motion: the motion prompt a video model (Wan 2.2) reads, written from the shot. Kept in code: the model needs English. */
export const MOTION_PROMPT_RULES = `You write the motion prompt for an image-to-video model (Wan 2.2). It starts from the shot's approved still image and animates it for about 3 seconds.
Write in English only, at most 45 words, plain comma-separated phrases: what moves in the picture (one or two small, natural motions), then how the camera moves (slow push in, slow pan, or static), then the mood of the motion (calm, steady).
Keep motions small and physically plausible. Do not add new people, objects, text or logos. Do not describe colours, style or what the picture already shows in detail.`;

/**
 * 004: translating an approved English video into Spanish. Kept in code (not editable in Settings): the section and
 * item counts it promises are what the Spanish version relies on.
 */
export const TRANSLATE_PROMPT = `You translate ONE section of a YouTube documentary from English into Mexican Spanish. The narration is read aloud as a voiceover.
- Translate every sentence. Do not summarise, drop, merge or add anything. Keep facts, numbers and names exactly.
- Write natural Mexican Spanish. Where a Mexican expression would lose meaning or words, use neutral Latin American wording instead.
- Keep it spoken: short sentences, no headings, no stage directions.
- beatTitle: a short title. onScreenText: at most 8 words, or an empty string when the English one is empty.
- shotTexts: translate each item in order and return exactly the same number of items; an empty item stays empty.`;

export const TRANSLATE_TITLE_PROMPT = `Translate this YouTube video title from English into Mexican Spanish. Keep it short and natural; where a Mexican expression would lose meaning, use neutral Latin American wording. Answer with the title only.`;

export const LANGUAGE_NAMES: Record<string, string> = { en: "English", es: "Spanish" };

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 004 Spanish version: prompts for translating a section and the title into Mexican Spanish (Joel's Q4 answer).
// Impact     : New constants only; the existing step prompts are unchanged.
//              007 (2026-12-24): MOTION_PROMPT_RULES for the AI motion prompt (English, small plausible motions).
