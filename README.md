# Content Studio

Turns blog articles into YouTube videos told with **Bookend Framing**. This is step 1 of the build: the app shell and **Phase 1 (Narrative)**:

1. **Article**: import a post by URL (or paste text), clean it up
2. **Core narrative**: thesis, tension, payoff, audience, key points
3. **Beat map**: the story between the bookends, reorderable
4. **Hook & bookend**: 3 hook options and 2 bookend frames, pick or write your own
5. **Script**: narration section by section, bookend to bookend, with word count, duration and `.md` export

Every step is AI-drafted, editable, and must be approved before the next unlocks. Every save keeps a version. If an earlier step changes, later steps are flagged as out of date.

**Phase 2 (Visual planning)** adds the **Storyboard** step, unlocked once the script is approved:

- **Generate**: the model plans 1 to 4 shots for every script section (bookends included), one call per section. Each shot has a visual, on-screen text, a duration in seconds and an asset type (generated image, stock, B-roll, screen capture, talking head). Durations are set by the app so each section's shots add up to its narration time at 150 words per minute. If the model gives nothing for a section, one shot is built from the script and flagged on the board.
- **Board**: one column per section (scroll sideways). Edit, add, delete and move shots up or down. Each column shows "shots Xs / narration Ys". **Save edits** keeps a new version; earlier ones are kept.
- **Approve**: refused while any section has no shot, and the message names that section. If the script is approved again later, the storyboard is flagged as out of date.
- **Settings**: the storyboard has its own model choice and editable instructions, like the Phase 1 steps.

Phases 3 and 4 (voice clone and assets, DaVinci package) come in the next steps.

## Run it on the Mac (development)

Requirements: Node.js 22 or newer, and [Ollama](https://ollama.com/download).

```bash
# 1. Local model
ollama pull qwen3.5:4b

# 2. App
cd /Volumes/<YOUR_SSD>/content-studio
cp .env.example .env.local      # then set DATA_DIR (see below)
npm install
npm run dev
```

Open http://localhost:3000.

### Store the data on the SSD

All projects (database + future media) go to `DATA_DIR`. Set it in `.env.local`, for example:

```
DATA_DIR=/Volumes/StudioSSD/content-studio-data
```

If it is not set, data goes to `./data` inside the app folder.

### Tips for the local model

- Give Ollama a bigger context window so long articles fit. Quit the Ollama app and run in Terminal:
  `OLLAMA_CONTEXT_LENGTH=16384 ollama serve`
- Qwen 3.5 "thinks" before answering. That helps quality but is slower. For faster drafts set `OLLAMA_DISABLE_THINKING=1` in `.env.local`.
- The script and the storyboard each make one model call per section, so a 10-beat video is about 12 calls per step.

### Click through without a model

Set `AI_PROVIDER=mock` in `.env.local` (or pick "Mock" per step in Settings) to test the flow with canned text.

### Adding Claude later

Put `ANTHROPIC_API_KEY=...` in `.env.local`, restart, then in **Settings** switch any step to "Claude API". Each step can use a different model, and every step's instructions can be edited there.

### Tests

```bash
pnpm test        # unit + integration (temp data folder, mock provider, no network, no env file)
pnpm exec playwright install chromium   # once
pnpm test:e2e    # browser journey for the storyboard board (starts its own dev server on port 3107; stop other `next dev` servers first)
```

## Moving to the Windows laptop later

Same steps on Windows: install Node.js and Ollama for Windows, copy the folder, set `DATA_DIR` (for example `D:\content-studio-data`), run `npm install` (this rebuilds the SQLite driver for Windows) and `npm run dev`. Use `qwen3:8b` if the GPU has 8 GB.

## Code map

- `src/lib/pipeline.ts`: steps and their data schemas
- `src/lib/ai/prompts.ts`: default instructions per step (Bookend Framing)
- `src/lib/ai/generate.ts`: generation per step (structured output via the AI SDK)
- `src/lib/ai/router.ts`: Ollama / Claude model routing
- `src/lib/importer.ts`: article import (Readability)
- `src/lib/projects.ts`: versions, approval, gating, stale detection
- `src/lib/db/`: SQLite (Drizzle), tables are created on first run
- `src/components/`: UI (workspace, step editors, storyboard board, settings)
- `tests/`, `src/lib/*.test.ts`, `e2e/`: Vitest and Playwright tests
