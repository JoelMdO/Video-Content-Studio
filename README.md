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

**Phase 3 (Visual assets)** adds the **Visual assets** step, unlocked once the storyboard is approved. It is visuals only: narration and audio belong to Phase 4 (post-production).

- **Start**: every shot gets a code from its section and shot number, such as `S03-02` (section 3, shot 2). Restarting keeps the work on shots whose code and visual did not change.
- **Slots**: each shot has a card with its asset type, brief (AI-written, editable), sketch prompt (AI draft, editable), a rough sketch and its final visual. **Generate brief + sketch prompt** writes both with the model chosen for "Shot brief" in Settings (**Generate all** does it for every shot). Edit the prompt (main subject first, English, no colours or text), then **Draw sketch** makes the image with ComfyUI; **Cancel** stops it. **Draw remaining sketches** draws, one at a time, every shot that has a prompt but no sketch, final file or clip yet (with **Stop**; shots without a prompt are skipped and named, and it stops after two failures in a row). Click an image to open it large and zoom. Animated template shots get a brief only.
- **Checklist**: at the top, the shots that still have no final file or rendered clip. Approval is refused while any is left, and the message names the shots.
- **Drop folder**: finished Blender or Figma exports go in `DATA_DIR/projects/<project id>/drop/` (the exact path is shown on the board). A file whose name starts with a shot code, like `S03-02_title.png` or `S03-02.mov`, is moved into the project's media and linked to that shot within a few seconds while the board is open. A file is linked only if it was modified after the shot's current final; a copy that keeps an old modification time (Finder copy, `cp -p`) is listed as a duplicate, so re-export or re-save it. Other files are left alone and listed as "not matched". Only images and videos are accepted. You can also use **Upload final** on a card.
- **Animated templates**: for shots of type "Animated template", pick a template (title card, quote, list, stat), edit its text (prefilled from the shot) and click **Render clip**. The clip is ProRes 4444 with alpha, as long as the shot, ready to drop on a DaVinci track. It is rendered by Remotion on your machine; the first render downloads a headless Chrome (a few hundred MB) and takes longer. Chrome cannot run from inside `~/Documents`, so the first render copies Remotion's Chrome to `~/Library/Caches/content-studio/chrome-headless-shell/` and runs it from there; delete that folder to reset it. Browsers often cannot play ProRes: open the file in QuickTime or DaVinci.
- **ComfyUI (sketches)**: download an SDXL checkpoint (for example `sd_xl_base_1.0.safetensors`, about 7 GB) into your ComfyUI folder's `models/checkpoints` (default folder: `~/ComfyUI-Installs/Comfy/ComfyUI`). On the Assets board, **Start ComfyUI** runs it for you (its own `.venv` Python, `main.py` on the port of `COMFYUI_URL`, log in `DATA_DIR/logs/comfyui.log`); **Stop ComfyUI** frees its memory (about 10 GB) and only stops a ComfyUI the studio started. **Draw sketch** and **Draw remaining sketches** wait until ComfyUI runs with the model. Sketches are drafts at 1024x576 with 15 steps; a sketch is cancelled in ComfyUI after 15 minutes or when you press Stop. Optional in `.env.local`: `COMFYUI_URL` (another address; the studio starts ComfyUI only on this Mac), `COMFYUI_CHECKPOINT` (another model file name) and `COMFYUI_DIR` (another ComfyUI folder, the one holding `main.py` and `.venv`). Without ComfyUI the brief still works and you can upload the final file; the error names ComfyUI. With `AI_PROVIDER=mock` a placeholder image is used instead.
- Rendering also needs `ffprobe` (installed with ffmpeg, for example `brew install ffmpeg`), which checks the finished clip.

**Phase 4a (Postproduction)** adds two steps, unlocked once the visual assets are approved:

- **Voice references (once)**: in **Settings > Voice**, upload 15 to 30 seconds of yourself reading naturally in a quiet room (5 to 60 s; wav, mp3, m4a, aac or flac; a mono WAV at 44.1 or 48 kHz is ideal), one for **English** and one for **Spanish**. Takes are spoken in this cloned voice: a video uses the reference of its language, or the other one when its own is missing; without any they are refused. The same card sets expressiveness, pace and the watermark (an inaudible mark from Resemble AI that says the audio is AI-made; on by default, it does not change the sound).
- **Voice engine**: Chatterbox (MLX port, free, MIT licence) runs on this Mac. On the Voiceover board, **Install voice engine** creates its own Python in `~/Library/Application Support/content-studio/voice-engine/.venv-mlx` (needs [uv](https://docs.astral.sh/uv/), for example `brew install uv`; about 1 GB once, log in `DATA_DIR/logs/voice-install.log`). **Start voice engine** loads the model (the first start downloads about 8 GB of weights into the Hugging Face cache; then about a minute), **Stop** frees its memory (about 4 GB). With 16 GB, stop ComfyUI first: the panel offers to. Optional in `.env.local`: `VOICE_ENGINE_URL` (default `http://127.0.0.1:8189`; the studio starts the engine only on this Mac) and `VOICE_ENGINE_DIR` (another folder for its Python). With `AI_PROVIDER=mock` the takes are silent placeholders.
- **Voiceover**: **Start voiceover** splits each script section into sentences. **Generate takes** speaks a section one sentence at a time (**Generate all** does every section, with **Stop**), then mixes it into one file with 0.3 s between sentences, loudness-normalised, 48 kHz WAV. Play the section or any sentence; **Re-take** speaks one sentence again. **Upload recording** uses your own recording for a section instead (until you remove it). If the engine fails, the takes made so far are kept. **Rebuild from script** picks up script changes and keeps takes of unchanged sentences. Approval is refused while any section has no audio; on approval each section's shots are stretched or shrunk to the length of its audio, in whole frames.
- **Animate**: camera moves for still shots, rendered as clips. **Start Animate** makes one card per shot whose visual is a still (videos and template clips are listed as already moving); every shot starts on **None** and keeps its still. Pick a **Move** (push in, pull out, pan left or right, tilt up or down, or the depth moves parallax drift, orbit and dolly zoom), an **Intensity** (subtle, medium, strong) and click the picture to set the **focus point**. **Preview** plays the move over the still in the browser at the clip's length; **Render clip** (or **Render all**, with **Stop**) makes a 1920x1080, 30 fps ProRes 422 HQ clip that lasts the shot's fitted length plus 1 s for trimming. A change of move, still or length marks the clip out of date; approval waits until every shot with a move has an up-to-date clip. **Rebuild from assets** picks up new stills or lengths and keeps the moves of unchanged shots. Depth moves need a depth map, made by ComfyUI the first time you pick one: install the depth model once (below).
- **Depth model (for parallax, orbit and dolly zoom)**: in your ComfyUI folder, `cd custom_nodes && git clone https://github.com/kijai/ComfyUI-DepthAnythingV2`, then `../.venv/bin/python -m pip install -r ComfyUI-DepthAnythingV2/requirements.txt`, and restart ComfyUI (Stop and Start on the board). The first depth map downloads the small model (about 50 MB) into ComfyUI's own `models` folder on the Mac. Without it the board says so, and the other moves still work.
- **AI motion**: pick **AI motion** as a shot's Move to have Wan 2.2 (image-to-video, in ComfyUI) animate the still itself: people and things move, not just the camera. Write the **Motion prompt** in English (what moves, then the camera; small, natural motions) or click **Draft motion prompt** (the "Shot brief" model from Settings; it asks before replacing your own words). **Generate motion** shows the sampling step and time, and **Stop** cancels the job in ComfyUI and keeps the earlier clip. Wan makes about 2 s of motion (640x352, upscaled to 1080p); a longer shot continues from its last frame with a subtle push in. The clip is the same 1920x1080, 30 fps ProRes 422 HQ as camera moves, and the card plays a small preview. **New seed** gives another take; the same still, prompt and seed give the same take. AI motion changes the picture, so check faces, hands and on-screen text. It is not part of Render all, it is refused while the voice engine runs (16 GB is not enough for both: the board offers to stop it), and one clip takes several minutes; while it runs, sketches and depth maps wait (the ComfyUI panel says so).
- **AI motion models (once)**: ComfyUI needs the [ComfyUI-GGUF](https://github.com/city96/ComfyUI-GGUF) custom node (in your ComfyUI folder: `cd custom_nodes && git clone https://github.com/city96/ComfyUI-GGUF && ../.venv/bin/python -m pip install -r ComfyUI-GGUF/requirements.txt`) and three files: `Wan2_2-TI2V-5B-Turbo-Q4_K_M.gguf` (the Turbo version, 4 steps: [hum-ma](https://huggingface.co/hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF), about 3.4 GB) in `diffusion_models`, `umt5-xxl-encoder-Q4_K_M.gguf` in `text_encoders`, and `wan2.2_vae.safetensors` (Comfy-Org, about 1.4 GB) in `vae`. They can stay on the SSD: put them under `/Volumes/PSSD/AI-Models/ComfyUI/models/<folder>` and keep `extra_model_paths.yaml` in your ComfyUI folder pointing there (base_path `/Volumes/PSSD/AI-Models/ComfyUI/`, folders `models/diffusion_models/`, `models/text_encoders/`, `models/vae/`). Restart ComfyUI after any change. The board names any missing piece (and asks whether the SSD is connected). The Wan 2.1 T2V 1.3B model is text-to-video and is not used: it cannot start from a still.
- **DaVinci package**: after Animate is approved, **Export package** writes `DATA_DIR/projects/<project id>/export/<date_time>/` with `media/<shot code>.<ext>` for every shot (its Animate clip when it has a move), `audio/VO-01.wav` per section, `captions.srt` (lines of at most 42 characters, 2 lines per caption, timed from the takes; uploaded recordings are spread by word count), `timeline.fcpxml` (1920x1080, 30 fps) and `report.txt` (videos shorter than their slot). **Show in Finder** opens it. In DaVinci Resolve: **File > Import > Timeline**, pick `timeline.fcpxml`, then import `captions.srt` onto a subtitle track. Files on the same disk are hard links, so the package takes no extra space.

**Spanish version**: on an English project's **DaVinci package** page, **Make Spanish version** translates the approved script into Mexican Spanish (neutral Latin American wording where a Mexican expression would lose meaning) with the script's model from Settings, one call per section, and opens it as a new project titled with the translated title. Check and edit the translated script (**Retranslate** on a section translates just that one again; your other sections stay as they are), then approve it: the storyboard and every approved visual are carried over with their on-screen text translated (files are hard links, nothing is generated again). To change one shot (for example an image with English words), reopen the Spanish project's visual assets and replace only that shot. Its voiceover uses the Spanish voice reference by default; the board's **Voice reference** picker can switch to the English one, and says so when the Spanish one is missing. Each project links to the other in its header.

Phase 4b (thumbnail, title and description, music, template library) comes later.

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
pnpm test:e2e    # browser journeys (storyboard, assets, voiceover and package, Spanish version) (starts its own dev server on port 3107; stop other `next dev` servers first)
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
- `src/lib/assets/`: Phase 3 service (briefs, ComfyUI sketches, drop folder, media files, Remotion render)
- `src/lib/voice/`, `voice-engine/`: Phase 4a voiceover (engine launcher, takes, mix, captions) and the local Chatterbox server
- `src/lib/animate/`, `src/remotion/motion.ts`, `MoveFrame.tsx`, `Move.tsx`: Animate (camera-move maths shared by the preview and the render, depth masks, clips; `motion-ai.ts`: AI motion frames to ProRes clip and preview)
- `src/lib/export/`: the DaVinci package (FCPXML timeline)
- `src/lib/translate.ts`: the Spanish version (translation, carry-over of the storyboard and visual assets)
- `src/remotion/`: the four animated templates (Remotion + GSAP)
- `src/components/`: UI (workspace, step editors, storyboard board, assets board, settings)
- `tests/`, `src/lib/*.test.ts`, `e2e/`: Vitest and Playwright tests
