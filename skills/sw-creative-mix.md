---
name: sw-creative-mix
description: Analyze a video's scenes and plan creative enhancements (chaining, multi-angle breakdowns, reference videos, dual orientation, branching, image refinement), then apply the approved ones through Scenewright's pipelines; use it after scene images exist and before the final film.
---

Creative video mixing — combine techniques for cinematic results.

Usage: `/sw-creative-mix <project_id> <video_id>`

This skill analyzes existing scenes and suggests creative enhancements using all available techniques.

Everything is generated in the visible Flow tab by the Scenewright extension, one click at a time (up to 4 image or video click jobs render at once). Pipelines only queue jobs (HTTP 202 `{queued, skipped}`). Image pipelines take `driver` `agent` (default, one Flow Agent message per batch of up to 10 images, verified afterwards; misses are re-made with `click`) or `click` (one real click on Generate per image). CONTINUATION edits, uploads and all videos always run with `click`.

## Techniques Available

### T1: Scene Chaining (i2v_fl)
Smooth transitions between scenes using start+end frames.
- **When:** Sequential scenes that should flow into each other
- **How:** Write a `transition_prompt` on each scene that should run into the next one, then queue its video with `POST /videos/<VID>/scene-videos` and `"chain": true` (every scene runs into the next scene's image; the last one runs as `first_frame`) or `"mode": "first_last"` with `scene_ids` (only the scenes you pick). The end frame is always the **next scene in display order**, and its image must already be in Flow.

### T2: Multi-angle Breakdown (the killer technique)
Explode ONE moment into multiple camera angles — like a real film director cutting between shots. Edit the parent scene's image to create new perspectives while keeping character/environment consistency.

In Scenewright an edit of another scene's image is a **CONTINUATION** scene: its `image_prompt` (or `prompt`) is applied as a `click` edit of its parent's image in Flow, once the parent's image exists. (An INSERT scene is generated fresh from its entities' references instead.)

- **When:** Dramatic peaks, action moments, emotional beats — any scene worth more than 8s of screen time
- **How:**
  1. Start with the parent scene image (e.g. wide establishing shot)
  2. Add one scene per angle with a camera-angle edit prompt:
     - Close-up of character's face/hands/eyes
     - Over-the-shoulder of another character watching
     - Low angle / worm's eye for power/drama
     - Bird's eye / top-down for scale
     - Reaction shot from a different character's perspective
     - Detail shot (object, texture, environment element)
  3. To place it right after the parent, create it as `chain_type: "INSERT"` with `display_order` (this shifts later scenes down) and `source: "system"`, then turn it into an edit with `PATCH /scenes/<SID>` `{"chain_type": "CONTINUATION", "parent_scene_id": "<parent SID>"}`
  4. Each edit produces a new angle that's visually consistent with the original
  5. Chain videos between them (T1) or leave hard cuts

**Example: "Hero grabs the sword" (Scene 3, wide shot)**
```
Scene 3:  Wide shot, hero walks to sword               (ROOT, i2v)
  ├── 3a: EDIT → extreme close-up, hand grips hilt     (CONTINUATION of 3, first_last into 3a' → smooth zoom-out)
  ├── 3a': EDIT → medium shot, hero holding hilt       (CONTINUATION of 3, anchor frame for 3a)
  ├── 3b: EDIT → OTS villain watching from shadows      (CONTINUATION of 3, hard cut → tension)
  ├── 3c: EDIT → low angle, sword pulled free, light    (CONTINUATION of 3, first_last into 3d → smooth transition)
  └── 3d: EDIT → bird's eye, light radiates across room (CONTINUATION of 3, dramatic reveal)
```
Result: One 8s moment becomes **40s of rich multi-angle cinema**.

**CRITICAL: Close-up framing rule for i2v**

The starting image is the AI's ONLY visual reference for the video. If the image is an extreme macro (just an eye, just a hand), the AI has NO information about the character's face, outfit, or environment. When the video prompt says "zoom out", the AI invents a DIFFERENT character.

Two safe patterns for close-up angles:

- **Pattern A (Stay in frame):** Keep video movement within the same framing. Macro stays macro — subtle shifts, light changes, no zoom out.
  ```
  Start: eye macro → Video: eye flutter, light shifts, pupil dilates (NO pull-back)
  ```
- **Pattern B (Chain with anchor):** End on a medium/wide shot of the known character. Because the end frame is the next scene's image, put the anchor scene (the parent, or a medium-shot edit of it) directly after the close-up and run the close-up with `mode: "first_last"`. The AI transitions from close-up TO the known character.
  ```
  Start: eye macro (close-up scene image)
  End: next scene = medium shot of the same character (anchor)
  → i2v_fl smoothly reveals the correct character
  ```

Pattern B is preferred for dramatic close-ups — you get the cinematic zoom AND character consistency.

**Camera angle ideas for edits** (see `/sw-camera-guide`):
- `"Extreme close-up of [character]'s eyes, shallow DOF"` — emotion (use Pattern A or B!)
- `"Over-the-shoulder shot from [other character], watching"` — relationship
- `"Low angle looking up at [subject], dramatic lighting"` — power
- `"Bird's eye top-down view of the scene"` — scale/context
- `"Dutch angle, tilted frame, tension"` — unease
- `"POV shot from [character]'s perspective"` — immersion
- `"Macro detail shot of [object]"` — texture/significance (use Pattern A or B!)

### T3: Reference Video (r2v)
Generate video from character reference images — no start frame.
- **When:** Opening/intro shots, character reveal, abstract/dream sequences
- **How:** `POST /videos/<VID>/scene-videos` with `"mode": "reference"`, an Omni model (`"model_label": "Omni 1.2 Flash"`) and the scene in `scene_ids`. The references are the scene's `character_names` entities (plus the scene's own image if it has one), up to 7.
- Veo has no reference mode in the Flow UI. The server does not reject it: with a Veo model the job is queued and then fails in Flow, so always use Omni 1.2 Flash here.
- The AI composes a video from the reference images directly

### T4: Parallel Orientation
Generate same scene in both VERTICAL + HORIZONTAL for multi-platform.
- **When:** Publishing to both YouTube Shorts (vertical) and YouTube (horizontal)
- **How:** Run the image and video pipelines once per orientation (`"orientation": "VERTICAL"`, then `"HORIZONTAL"`). Each scene tracks both orientations side by side.

### T5: Scene Branching (explore + pick)
Generate multiple visual variations of the same story moment, review, pick the best.

- **When:** Key scenes where quality matters most — hero moments, emotional peaks, final shots
- **How:**
  1. Create 2-3 CONTINUATION children of the same parent, each with a slightly different prompt or camera angle
  2. Generate images for all branches
  3. Review — pick the winner, delete the rest (`DELETE /scenes/<SID>`)
  4. Only generate video for the winner (`scene_ids: ["<SID>"]`, saves credits)
- **Combine with T2:** Branch to explore different angle breakdowns, then commit to the best cinematic sequence
- **Combine with T6:** Regenerate the same scene for a different take, or edit the best candidate

### T6: Iterative Image Refinement
Polish scene images before committing to video generation.
- **When:** Image is close but needs adjustment (lighting, composition, expression, framing)
- **How:**
  - Edit — add a CONTINUATION child of the scene with the tweak as its prompt; keeps composition, tweaks details
  - Regenerate — `POST /videos/<VID>/scene-images` with `scene_ids`, `"force": true` and `"driver": "click"`: fresh take from the same prompt
  - Refine a character reference — change the entity's `image_prompt` (`PATCH /entities/<EID>`), then regenerate it. Not available in Scenewright: an edit pipeline for reference images.
  - Regenerate a reference — `POST /projects/<PID>/reference-images` with `entity_ids` and `"force": true` (completely new reference image)
- **Workflow:** Generate → Review → Edit/Regen → Review → Video
- **Tip:** Edit preserves the base image structure. Regen gives a completely new interpretation of the same prompt.

## Step 0: Cleanup previous creative-mix scenes

Before running creative-mix, remove any previous system-generated scenes:

```bash
curl -s -X DELETE "http://127.0.0.1:8787/videos/<VID>/scenes?source=system"
```

This deletes all `source=system` scenes and re-compacts display_order. Safe to re-run.

## Step 1: Analyze current video

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
curl -s http://127.0.0.1:8787/projects/<PID>/entities
```

Review scenes and suggest enhancements:

## Step 2: Suggest a creative plan

Based on the story, suggest specific enhancements. Example:

```
Scene 1 (Morning Setup) — ROOT, wide establishing shot
  → OK as-is (sets the stage)

Scene 2 (First Customer) — ROOT, hard cut (new moment)
  → No chain — location change feels natural as hard cut
  → EDIT 2a: close-up of customer's face reacting to the fish display (T2 angle breakdown)

Scene 3 (Juggling) — CONTINUATION from Scene 2
  → CHAIN from Scene 2 (smooth transition, same location)
  → This is the showpiece — T2 multi-angle breakdown:
    → EDIT 3a: "Low angle looking up at fish spinning in the air, crowd blurred, 85mm lens" 
    → EDIT 3b: "Over-the-shoulder from crowd member watching Pippip, shallow DOF"
    → EDIT 3c: "Extreme close-up Pippip's hands catching fish, slow motion, macro detail"
  → Chain: Scene3→3a (smooth zoom-in), 3a→3b (hard cut to crowd), 3b→3c (hard cut to hands)
  → One 8s moment becomes 32s of rich multi-angle cinema

Scene 4 (Temptation) — ROOT, hard cut (mood change)
  → Dream sequence intro via r2v (T3, Omni): golden fish reference images only, no start frame
  → Then Scene 4 image as main scene

Scene 5 (Resolution) — ROOT (peaceful ending, different energy)
  → EDIT 5a: "Wide pull-back, empty market stalls at sunset, volumetric light" (outro)
  → T5 branch: generate 2 versions of Scene 5, pick the most cinematic
```

## Step 3: Execute with user approval

Present the plan and ask which enhancements to apply. Before queuing anything, check that `GET /queue` shows `extension_connected: true` and `pause.paused: false`, that `GET /projects/<PID>/flow-project` returns the linked Flow project, and that its Flow tab is open. Then execute:

1. Create any new scenes (`POST /videos/<VID>/scenes` with `"source": "system"`; for T2 edits, `PATCH /scenes/<SID>` to CONTINUATION with `parent_scene_id`)
2. Generate images for new scenes (`/sw-gen-images`). Parents must finish first: CONTINUATION edits are skipped until the parent's image is in Flow.
2b. Review generated images — refine with an edit or a regeneration (T6) as needed
3. Write `transition_prompt` on every scene that chains into the next one
4. Generate all videos with chaining (`/sw-gen-chain-videos`)
5. For r2v scenes: `POST /videos/<VID>/scene-videos` with `"mode": "reference"`, `"model_label": "Omni 1.2 Flash"`, `"duration_s"`, `"orientation"` and `scene_ids`

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/scene-videos -H 'Content-Type: application/json' \
  -d '{"orientation": "HORIZONTAL", "mode": "reference", "model_label": "Omni 1.2 Flash", "duration_s": 8, "scene_ids": ["<SID>"]}'
```

Watch progress with `GET /queue` and `GET /jobs?project_id=<PID>` every 30-60 s; never write a polling loop. If Flow shows a warning, the queue pauses and only the user resumes it after checking the Flow tab. On any failed job (`error_code`), send the user to `/sw-doctor`; retrying is their decision.

## Step 4: Output

Print the final scene timeline:
```
00:00 Scene 1    [ROOT]         Morning Setup, wide establishing (i2v)
00:08 Scene 2    [ROOT]         First Customer arrives (i2v, hard cut)
00:16 Scene 2a   [EDIT←2]      Close-up customer reaction (i2v)
00:24 Scene 3    [CHAIN←2]     Juggling begins, medium tracking (i2v_fl)
00:32 Scene 3a   [EDIT←3]      Low angle fish in air, 85mm (i2v, Scene 3 zooms into it)
00:40 Scene 3b   [EDIT←3]      OTS crowd watching, shallow DOF (i2v, hard cut)
00:48 Scene 3c   [EDIT←3]      Extreme close-up hands catch fish (i2v, hard cut)
00:56 Scene 4r   [R2V]         Dream sequence, golden fish (r2v, Omni, no start frame)
01:04 Scene 4    [ROOT]         Temptation scene (i2v, hard cut from dream)
01:12 Scene 5    [ROOT]         Resolution, warm sunset (i2v)
01:20 Scene 5a   [EDIT←5]      Wide pull-back, empty market, volumetric light (i2v)
```

Run `/sw-concat <VID>` to merge the final video. The film cross-dissolves consecutive CONTINUATION scenes by default (`crossfade_chains`); pass `"crossfade_chains": false` to `POST /videos/<VID>/film` when the angle breakdown should hard-cut.
