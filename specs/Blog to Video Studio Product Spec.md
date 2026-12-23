# Blog to Video Studio: Product Spec

Dec 12, 2026 · @Joel

Source: https://claude.ai/artifact/TShMzagZfydYgKYgPREB8F (Claude Doc, rev 33)

## Problem statement

Joel has a library of published blog articles but no repeatable way to turn them into YouTube videos. Each video today would mean redoing the same work by hand: finding the story inside the article, writing a script with a hook, planning shots, making assets and editing. Without a guided pipeline, articles stay text-only and the channel grows slowly or not at all.

The Studio is a personal app that walks one article through four phases (Narrative, Visual planning, Production, Post-production), using AI through cloud APIs and local LLMs at each step, and saving every artifact so a video can be picked up where it was left. Videos use **Bookend Framing**: the video opens and closes on the same image, scene or question, and the article's content is the journey between them.

## Goals and non-goals

**Goals**

1. Go from a blog article URL to an approved script with hook, beat map and bookend in under 1 hour of Joel's time.
2. Go from approved script to a storyboard with a shot list per beat in under 30 minutes.
3. Produce a publishable first cut (voiceover, visuals, music, captions) from one article in under 1 working day.
4. Keep every step editable: AI drafts, Joel approves or rewrites before the next phase unlocks.
5. Let each AI step run on either a cloud API or a local model, chosen per step, so cost and privacy stay under Joel's control.

**Non-goals for v1**

- **Multi-user, teams or sharing.** It is a personal tool; auth can be a single login.
- **A full video editor in the browser.** The app prepares every piece and hands off to DaVinci Resolve, where final editing, color and mix happen.
- **Automatic YouTube upload and analytics.** Useful later, but publishing by hand is fine while the pipeline is proven.
- **Other video styles than Bookend Framing.** The narrative prompts are built for one style first; the data model leaves room for more.
- **A native Mac app in Flutter.** Next.js covers the workflow and talks to local models over HTTP; a desktop wrapper can come later if needed.

## User stories

One persona: Joel as creator, working through one video project at a time.

**Phase 1: Narrative**

- As the creator, I want to paste an article URL and have the text, title and images imported so that I never copy and paste from my blog.
- As the creator, I want the core narrative extracted (thesis, tension, payoff) so that I know what the video is really about before writing.
- As the creator, I want a beat map of the story so that I can see and reorder the structure before any script exists.
- As the creator, I want several hook options and a bookend (opening image or question and how it returns at the end) so that I can pick the strongest one.
- As the creator, I want a storytelling script generated from the approved beats so that I start from a draft, not a blank page.

**Phase 2: Visual planning**

- As the creator, I want each script beat turned into storyboard shots (visual, on-screen text, duration, asset type) so that production has a clear shot list.
- As the creator, I want rough frame previews per shot so that I can judge the visual flow before spending on final assets.

**Phase 3: Production and assets**

- As the creator, I want to generate voiceover per beat, or upload my own recording, so that narration matches the script.
- As the creator, I want each shot's asset type chosen by the story (image, B-roll, 3D scene or animated text template) so that the visual fits the beat.
- As the creator, I want animated presentation templates (HTML, CSS and GSAP) filled with the beat's text and rendered to video clips so that key ideas, quotes, lists and numbers appear as motion graphics.
- As the creator, I want an AI sketch and a written brief for each 3D or design shot so that I can build the final asset in Blender or Figma and drop it back into the shot.
- As the creator, I want to see which shots are missing assets so that nothing is forgotten.

**Phase 4: Post-production**

- As the creator, I want a rough cut assembled from the storyboard order, voiceover and assets so that I can preview the whole video.
- As the creator, I want captions, a title, a description and thumbnail ideas generated so that the video is ready to publish.
- As the creator, I want to export the video file and an editor-friendly timeline so that I can finish it in my NLE.

**Edge cases**

- As the creator, I want to regenerate one step without losing later work I already approved, and see what would change.
- As the creator, I want a clear error and a retry when an AI provider or local model is down, so that one failure doesn't stall the project.

## Requirements

**P0: must have for v1**

| # | Requirement | Acceptance criteria |
| --- | --- | --- |
| P0.1 | Project workspace with a phase stepper | A project holds one article and shows Phases 1 to 4; a phase unlocks only after the previous one is approved; all outputs persist between sessions. |
| P0.2 | Article import from URL | Given a blog post URL, the app stores clean text, headings, title and image URLs; on failure Joel can paste the text by hand. |
| P0.3 | Narrative extraction and beat map | AI returns thesis, tension, payoff and 6 to 12 beats; Joel can edit, add, delete and reorder beats before approving. |
| P0.4 | Hook and bookend options | At least 3 hooks and 2 bookend concepts generated; Joel picks or rewrites one of each. |
| P0.5 | Script generation | Script is generated beat by beat with the bookend at both ends; inline editing; estimated duration shown (words / 150 per minute). |
| P0.6 | Storyboard | Each beat gets 1 or more shots with visual description, on-screen text, duration and asset type (generated image, stock, B-roll, screen capture, talking head). |
| P0.7 | Voiceover | Per-beat narration in Joel's cloned voice (local Chatterbox), with re-take per sentence, or upload of a real recording; audio plays inside the beat. |
| P0.8 | Asset slots | Each shot has a type (image, B-roll, 3D, design, or animated template), an AI sketch and a written brief. Joel's finished file from Blender, Figma or elsewhere replaces the sketch; templates render to ProRes clips with alpha. A checklist shows shots still on sketch. |
| P0.9 | Model router | Each AI step can be set to a cloud provider or a local model (Ollama or LM Studio at a configurable URL); prompts are stored as editable templates. |
| P0.10 | DaVinci Resolve handoff | Exports a DaVinci-ready package: a folder of named media (voiceover, clips, images, renders), an SRT caption file, and a timeline (FCPXML or OpenTimelineIO) that Resolve imports with every clip placed in storyboard order. A low-res MP4 preview is optional. |

**P1: fast follow**

- Thumbnail concepts and generation, plus title and description variants with SEO keywords from the article.
- Background music selection and auto-ducking under voiceover.
- A template library: reusable GSAP templates (title card, quote, list, stat, comparison, bookend open and close) with a live preview, plus AI that picks a template and fills it from the beat.
- Storyboard frame previews using a cheap image model.
- Version history per step, with a compare view when regenerating.

**P2: design for, don't build**

- Direct YouTube upload and scheduling through the YouTube Data API.
- More narrative styles beyond Bookend Framing (as prompt template packs).
- Shorts and vertical cut-downs from the same storyboard.
- AI video clips and automated Blender 3D renders as asset types.
- Batch mode: queue several articles at once.

## Proposed architecture and stack

Recommendation: a Next.js web app that runs locally on Joel's Windows laptop (Acer Predator Triton 300), next to the local models and DaVinci Resolve. It can be deployed to Vercel later.

| Layer | Choice | Why |
| --- | --- | --- |
| App | Next.js (App Router, TypeScript), Tailwind, shadcn/ui, run locally (Mac M3 now, Windows later) | One codebase for UI and API routes; same stack as Joel's blog. |
| Data | SQLite with Drizzle ORM; media in a local project folder | Zero setup for one user; the folder doubles as the DaVinci media pool. |
| AI text: quality steps | Claude API (narrative, hooks, bookend, script) | Best writing quality where it matters most. |
| AI text: drafts and cheap steps | Ollama: Qwen 3.5 4B on the Mac M3 now; on Windows, Qwen 3 8B for an 8 GB GPU or Qwen 3.5 4B for 6 GB; Gemma 4 E4B to read article images | Free, private, good enough for summaries, shot lists and metadata. Same AI SDK code path as Claude. |
| Voice | Chatterbox Multilingual, local, cloned from a reference recording of Joel | Joel's own voice in English or Spanish, no per-minute cost. |
| Storyboard sketches | Local ComfyUI with SDXL in a sketch style, or a cloud image API | Fast rough frames per shot; final art is Joel's. |
| Animated templates | HTML + CSS + GSAP templates rendered with Remotion to ProRes 4444 with alpha | Motion-graphics text, quotes, lists and stats as clips for a DaVinci track. |
| Finished assets | Joel's files from Blender, Figma and others, dropped into a watched folder per shot | The app links each file to its shot and marks it done. |
| Captions | Local Whisper (whisper.cpp or faster-whisper) on the voiceover | Word-timed SRT for DaVinci subtitles. |
| Handoff | FCPXML or OpenTimelineIO timeline + media folder | DaVinci Resolve free imports the cut with clips placed in order. |
| Article import | Fetch the post URL and extract the article body (Readability) | The blog's pages are server-rendered; works without an API. |

Data model in short: **Project** (one article) → **Narrative** (thesis, hooks, bookend) → **Beats** → **Script sections** → **Shots** → **Assets** (audio, image, video) → **Renders**. Each AI output stores the prompt, model and version used.

## Success metrics

**Leading (first 2 to 4 weeks of use)**

- Time from article URL to approved script: target under 60 minutes, stretch 30.
- Share of AI drafts approved with light edits only: target 60% of beats and scripts.
- Pipeline completion: 3 articles taken from import to exported rough cut.
- AI step failure rate: under 5% of runs need a manual retry.

**Lagging (2 to 3 months)**

- Publishing cadence: 1 video per week from existing articles, sustained for 8 weeks.
- Total hands-on time per video: under 1 working day.
- AI cost per video: tracked per step, target under a budget Joel sets (see open questions).
- Audience signal: average view duration on Bookend videos compared with Joel's channel baseline.

## Open questions

**Decided (Joel, Dec 13)**

| Topic | Decision | What it means for the build |
| --- | --- | --- |
| Blog | [decodingaviation.com](https://www.decodingaviation.com/en/blog), a Next.js site in English and Spanish | No RSS feed; article pages are server-rendered, so import by URL works. Spanish versions can feed Spanish videos later. |
| Narration | A clone of Joel's own voice | Local voice cloning with Chatterbox Multilingual (MIT license, English and Spanish) from a short reference recording. |
| Hardware | Development on a Mac M3 with data on an external 2 TB SSD; later the Windows laptop, Acer Predator Triton 300 | App, Ollama, Chatterbox and Whisper all run on Windows with an NVIDIA GPU. Model sizes depend on its GPU (6 or 8 GB VRAM). |
| AI accounts | Claude and Codex | No API keys yet: every step starts on local Qwen 3.5 4B (Ollama). Claude can be switched on per step once a key exists. |
| Division of work | AI makes the sketch; Joel finishes in Blender, Figma and other tools | The app plans, sketches and briefs each shot, then tracks Joel's finished files. It does not automate 3D. |
| Editor | DaVinci Resolve (free) | Handoff by timeline file and media folder, which the free version imports. No reliance on Studio-only features. |
| Code and tooling (Dec 15) | Local repository in VS Code with a GitHub remote; pnpm, not npm | Development continues in that repository; this spec stays the product reference. |
| Local model runtime (Dec 15) | Ollama native API, streamed, thinking off by default, 16k context | Avoids timeouts on long generations; OLLAMA\_THINK=1 trades speed for reasoning. |

**Still open (Joel)**

- [ ] Which Triton 300 model and GPU? In Windows: Task Manager, Performance, GPU shows the name and dedicated memory.
- [ ] Are the blog articles stored in a repo (Markdown or MDX) or a CMS? Reading the source is cleaner than scraping the page.
- [ ] Target video length: 5 to 8 minutes, or longer explainers?
- [ ] A reference video or creator whose Bookend style you want to match?

## Build plan

Four steps, each ending in something Joel can use and review before the next starts. Step 1 is done; steps 2 to 4 are built in Joel's local repository.

1. **Foundation and Phase 1 (Narrative).** Scaffold the Next.js app, SQLite data model, project stepper and model router (cloud + Ollama). Ship article import, narrative extraction, beat map, hooks, bookend and script. Done when one real article becomes an approved script inside the app. Status: **Done** (built Dec 15, 2026; confirmed working by Joel on Dec 16, 2026). Covers P0.1 to P0.5 and P0.9.
2. **Phase 2 (Visual planning).** Turn approved beats into a storyboard of shots with visual, on-screen text, duration and asset type, editable in a board view. Done when the script has a complete shot list. Covers P0.6. Status: **Done** (merged as PR #1), see changes/001-storyboard/design.json.
3. **Phase 3 (Visual assets).** AI sketches and briefs per shot, animated GSAP templates rendered to ProRes 4444 clips with alpha, and a drop folder that links Joel's Blender and Figma files to their shots, plus a checklist of shots that still have no final visual. Visuals only: no audio in this phase. Done when every shot has a final file or rendered clip. Covers P0.8. Status: **Done** (merged as PR #3, Dec 23, 2026), see changes/002-production/design.json.
4. **Phase 4 (Post-production).** Voiceover: per-beat narration in Joel's cloned voice (P0.7, moved from Phase 3 by Joel, Dec 22, 2026), then Whisper captions and the DaVinci Resolve package (media folder, SRT, timeline file); then P1 items (template library, thumbnail, title and description, music) in priority order. Done when the first video is exported and published. Covers P0.7, P0.10 and P1. Built in two parts: 4a (voiceover, captions, DaVinci package; changes/003-postproduction/design.json) and 4b (P1 items). Status: 4a in design (Dec 23, 2026).

## Sources

- [Chatterbox model card (Resemble AI)](https://huggingface.co/ResembleAI/chatterbox/blob/main/README.md): MIT license, voice cloning, 23 languages
- [Best AI models for 8 GB VRAM (ModelFit, Sep 2026)](https://modelfit.io/blog/best-ai-models-for-8gb-vram/)
- [Acer Predator Triton 300 PT315-53 configurations (LaptopMedia)](https://laptopmedia.com/series/acer-predator-triton-300-pt315-53/)
- [Decoding Aviation blog](https://www.decodingaviation.com/en/blog)
