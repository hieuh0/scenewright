# Skills — Scenewright

Workflow skills for AI agents and humans. Each skill is a step-by-step recipe that
calls the local Scenewright server (`http://127.0.0.1:8787`). The server queues
generation work; the browser extension carries it out in the visible Google Flow
tab like a person would, one unit at a time, and stops the whole queue on any
Flow warning.

- API used by the skills: [reference/api.md](reference/api.md). `apps/server/test/skills.test.ts`
  checks every route a skill names against the routes the server registers, the
  frontmatter of every `sw-*` file, and that nothing of the old transport remains.
- Song templates for `/sw-gen-music`: [song-templates/](song-templates/). Point
  `SONG_TEMPLATES_DIR` at this directory, or copy it to `~/.scenewright/song-templates`.
- Every skill starts with YAML frontmatter (`name`, `description`) so tools can
  discover it. In Claude Code, invoke a skill as `/sw-<name>` once the file is
  installed as a command or skill; other tools read `skills/sw-<name>.md` directly.

## Before generating anything

1. Start the server and open Chrome with the Scenewright extension enabled.
   Pair the extension once: copy its id from `chrome://extensions` (Developer
   mode) and run `scenewright pair-extension <id>`, or start the server with
   `SCENEWRIGHT_EXTENSION_ID=<id>`. Until then the server refuses every
   extension, so no other extension can take over the queue.
2. Create the project in the Flow UI yourself and link it:
   `PUT /projects/<PID>/flow-project` (see `/sw-create-project`).
3. Keep that Flow project tab open. Check `GET /queue` shows
   `extension_connected: true` and no pause, and run `scenewright selfcheck`.
4. Set `credit_cost_estimates` for the model labels you use (`/sw-change-model`).
5. On any error, run `/sw-doctor`.

Image skills take `--driver agent|click` (default `agent`: one Flow Agent message
per batch of up to 10 images; `click`: one real click on Generate per image).
Videos, CONTINUATION edits and uploads always use `click`.

## Core production pipeline

| Skill | File | Description |
|---|---|---|
| `sw-research` | [sw-research.md](sw-research.md) | Fact-check and research real-world events with web searches before scripting documentary content, producing a verified fact sheet; run it before /sw-create-project for any documentary project. |
| `sw-scriptwriter` | [sw-scriptwriter.md](sw-scriptwriter.md) | Interactive director workflow and screenplay bible for writing Flow-ready episode scripts (beats, scene archetypes, video prompts, dialogue, narration math, quality gate) and ingesting them into Scenewright; use it to script an episode or series before generation. |
| `sw-create-project` | [sw-create-project.md](sw-create-project.md) | Create a Scenewright project with its entities, video and scenes, link it to a Flow project made in the Flow UI, and make it the active project; use at the start of every new film. |
| `sw-gen-refs` | [sw-gen-refs.md](sw-gen-refs.md) | Queue reference images for every entity of a project (characters, locations, props) in the linked Flow project and fix safety-filter failures; run after /sw-create-project and before /sw-gen-images. |
| `sw-gen-images` | [sw-gen-images.md](sw-gen-images.md) | Queue scene images for a video in the linked Flow project (ROOT and INSERT scenes with entity references, CONTINUATION scenes as edits of their parent) wave by wave; run after /sw-gen-refs and before /sw-gen-videos. |
| `sw-gen-videos` | [sw-gen-videos.md](sw-gen-videos.md) | Queue one video per scene of a video in the linked Flow project (image-to-video, Omni reference or text modes) with a chosen model, duration and resolution; run after /sw-gen-images. |
| `sw-review-video` | [sw-review-video.md](sw-review-video.md) | Score every scene video for quality with an AI CLI reviewer (or by hand from contact sheets), then fix weak scenes by healing their prompts and re-queuing them; use it after /sw-gen-videos and before the final film. |
| `sw-concat-fit-narrator` | [sw-concat-fit-narrator.md](sw-concat-fit-narrator.md) | Build the final film with each scene trimmed to its narration, narration mixed over the scene sound, text overlays burned and chains cross-dissolved, via the server's film endpoint; use it after /sw-gen-narrator. |
| `sw-concat` | [sw-concat.md](sw-concat.md) | Join all scene clips of a video into one film with their original sound, using the server's film endpoint in plain-concat mode; use it when you want every scene at full length without narration fitting. |
| `sw-pipeline` | [sw-pipeline.md](sw-pipeline.md) | Detect a project's state and run the remaining stages (references, scene images, videos, review, narration, final film) through the other sw skills, one gate at a time. |

## Cinematography, direction and choreography

| Skill | File | Description |
|---|---|---|
| `sw-camera-guide` | [sw-camera-guide.md](sw-camera-guide.md) | Reference for writing cinematic video prompts (shots, camera moves, lenses, lighting, native audio, negatives) for Veo and Omni clips that Scenewright generates in the Flow UI; use it whenever you write or review a scene's video_prompt. |
| `sw-action-choreography` | [sw-action-choreography.md](sw-action-choreography.md) | Physics-safe choreography rules and templates for combat, duels, pursuits and battle scenes in Veo and Omni video prompts; use it when writing action beats for Scenewright scenes. |
| `sw-cinematic-transitions` | [sw-cinematic-transitions.md](sw-cinematic-transitions.md) | Guide to in-camera transitions, match cuts, audio bridges, chapter bumpers and the film assembly options that join Scenewright scenes; use it when planning how scenes cut or chain into each other. |
| `sw-gen-chain-videos` | [sw-gen-chain-videos.md](sw-gen-chain-videos.md) | Queue chained scene videos in the linked Flow project where each scene runs from its own image into the next scene's image using transition_prompt, for seamless cuts; run after /sw-gen-images. |
| `sw-insert-scene` | [sw-insert-scene.md](sw-insert-scene.md) | Insert one or more INSERT scenes (close-ups, cutaways, extra angles) after an existing scene of a video, letting the server shift later scenes; use when a story moment needs more shots. |
| `sw-creative-mix` | [sw-creative-mix.md](sw-creative-mix.md) | Analyze a video's scenes and plan creative enhancements (chaining, multi-angle breakdowns, reference videos, dual orientation, branching, image refinement), then apply the approved ones through Scenewright's pipelines; use it after scene images exist and before the final film. |

## Character and world consistency

| Skill | File | Description |
|---|---|---|
| `sw-character-bible` | [sw-character-bible.md](sw-character-bible.md) | Standards for locking character faces, wardrobe states, signature props and locations across multi-episode Scenewright films through entities and reference images; use it before scripting a series or adding recurring characters. |
| `sw-add-material` | [sw-add-material.md](sw-add-material.md) | List, create or delete image materials (named visual styles applied to entity reference prompts and scene prompts) and pick one for a project; use when choosing or defining a project's look. |
| `sw-upload-image` | [sw-upload-image.md](sw-upload-image.md) | Upload a local image into the linked Flow project through Flow's upload control and use it as an entity reference image or a scene image; use for brand assets, hand-made refs or replacement scene images. |
| `sw-fix-uuids` | [sw-fix-uuids.md](sw-fix-uuids.md) | Check entities, scenes and Flow assets of a project for media_id values that are not Flow UUIDs and repair them from the project's Flow asset list; use after an import or hand edits, or when scenes skip with missing references. |

## Audio, voice and sound design

| Skill | File | Description |
|---|---|---|
| `sw-sound-design` | [sw-sound-design.md](sw-sound-design.md) | Multi-layer sound design and loudness mastering rules (voice, Foley, ambience, score, sub-bass, ducking, EBU R128) for Scenewright films, mapped to the film endpoint's mixing options plus optional manual ffmpeg steps; use it when planning or fixing a film's audio. |
| `sw-gen-music` | [sw-gen-music.md](sw-gen-music.md) | Generate background music or songs with Suno through the Scenewright server (templates, custom lyrics, descriptions, extend, stems), download them into the project and lay them under the film; use it when a video needs music. |
| `sw-gen-narrator` | [sw-gen-narrator.md](sw-gen-narrator.md) | Write documentary-style narrator text for every scene from its prompts, save it, then speak it with OmniVoice using a voice template; use it before /sw-concat-fit-narrator. |
| `sw-gen-tts-template` | [sw-gen-tts-template.md](sw-gen-tts-template.md) | Create a reusable OmniVoice voice template (a designed voice plus its transcript) so every scene's narration sounds like the same narrator; use it before /sw-gen-narrator. |
| `sw-import-voice` | [sw-import-voice.md](sw-import-voice.md) | Register an existing voice recording as a reusable OmniVoice voice template, with a confirmed transcript, so narration clones that real voice; use it when the user has a WAV of the voice they want. |
| `sw-gen-text-overlays` | [sw-gen-text-overlays.md](sw-gen-text-overlays.md) | Extract key data points (dates, names, stats, costs) from each scene's narrator text and save them as the video's text overlays for the film render; use it after /sw-gen-narrator and before /sw-concat-fit-narrator. |

## Distribution, YouTube SEO and branding

| Skill | File | Description |
|---|---|---|
| `sw-brand-logo` | [sw-brand-logo.md](sw-brand-logo.md) | Apply channel branding to a finished film (intro, outro, logo over the watermark corner, 4K badge) and optionally stamp the logo on thumbnails, via the server's brand endpoints; use it before uploading to YouTube. |
| `sw-thumbnail-guide` | [sw-thumbnail-guide.md](sw-thumbnail-guide.md) | Design rules, formulas, psychology hooks and specs for hook-worthy YouTube thumbnails; use it when writing thumbnail prompts for /sw-thumbnail or choosing the text lines for thumbnail composing. |
| `sw-thumbnail` | [sw-thumbnail.md](sw-thumbnail.md) | Generate 4 YouTube-optimized thumbnail variants for a project video in the visible Flow tab, then compose them to 1280x720; use when a video needs a thumbnail. |
| `sw-youtube-seo` | [sw-youtube-seo.md](sw-youtube-seo.md) | Generate SEO-optimized YouTube metadata (hook titles, 3-zone description, hashtags, tags, chapter timestamps) for a project video; use before uploading to YouTube. |
| `sw-youtube-upload` | [sw-youtube-upload.md](sw-youtube-upload.md) | Upload videos (Shorts and long-form) to a YouTube channel with channel-rule enforcement, auto-scheduling, batch and dry-run support; use when a finished video is ready to publish. |

## Operations, monitoring and configuration

| Skill | File | Description |
|---|---|---|
| `sw-status` | [sw-status.md](sw-status.md) | Show a full status dashboard for a project (server, queue, Flow link, references, scenes, jobs) or list all projects; use to see where a project stands and what to run next. |
| `sw-dashboard` | [sw-dashboard.md](sw-dashboard.md) | Show live Scenewright status (active project, extension, queue, pause) in the Claude Code statusline with a curl and jq recipe, and point to the Scenewright dashboard app for the visual view. |
| `sw-monitor` | [sw-monitor.md](sw-monitor.md) | Watch a project's generation pipeline (queue, jobs, Flow Agent batches, scene and entity statuses) every 30-60 s, report milestones and failures (optionally to Telegram), and stop and hand over to /sw-doctor when the queue pauses. |
| `sw-doctor` | [sw-doctor.md](sw-doctor.md) | Diagnose any Scenewright failure (queue, extension, Flow tab, selectors, Flow Agent, credits, post-production, YouTube) and prescribe the exact fix. |
| `sw-provider` | [sw-provider.md](sw-provider.md) | Choose the generation driver (Flow Agent or one real click per job) and tune the queue (batch_size, verification, delays, credit ceiling and cost estimates); use before a large generation run or when jobs fail on credits or verification. |
| `sw-change-provider` | [sw-change-provider.md](sw-change-provider.md) | View or switch which AI CLI (claude, agy, codex, or manual) with which model and effort runs each role (video_review, seo_writer); use when changing who reviews videos or writes SEO drafts. |
| `sw-change-model` | [sw-change-model.md](sw-change-model.md) | Show or change the default Flow image and video models (by Flow UI label), pick a model per run with model_label, and set credit_cost_estimates per label; use before generating when the model or credit budget should change. |
| `sw-switch-project` | [sw-switch-project.md](sw-switch-project.md) | Show, switch or clear the active Scenewright project so every skill targets it without an explicit project_id; use when moving between projects. |
| `sw-review-board` | [sw-review-board.md](sw-review-board.md) | Review a video's scenes chain by chain (API side of the review board: scene list, contact sheets, hand scores, regenerate) and point to the Scenewright dashboard for the visual board; use to collect per-scene feedback and act on it. |

## Mapping from Flow Kit

Every Flow Kit skill has an `sw-*` counterpart with the same workflow and prompt
rules, except the ones listed under Removed. Request batching, provider
selection and anything that called Flow directly are gone: generation goes
through the visible Flow UI only.

## Removed

| Flow Kit skill | Reason |
|---|---|
| `fk-refresh-urls` | Not needed: Scenewright downloads every result into the project output folder and stores the local path, so there are no signed URLs that expire. Imported projects list media to download again by hand (`NEEDS_REDOWNLOAD`) instead |
