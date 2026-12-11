---
name: sw-gen-chain-videos
description: Queue chained scene videos in the linked Flow project where each scene runs from its own image into the next scene's image using transition_prompt, for seamless cuts; run after /sw-gen-images.
---

Generate videos with automatic scene chaining (start+end frame transitions).

Usage: `/sw-gen-chain-videos <project_id> <video_id> --duration <seconds> [--model "<model label>"] [--resolution 720p|360p] [--driver click]`

Videos always use the `click` driver (one real click on Generate per video). `--driver` only accepts `click`; the body has no `driver` key and rejects unknown keys with 400, so do not send one.

This creates smooth transitions between scenes by using the **NEXT scene's image as the end frame** of the current scene's video, so the last frame of scene N matches the first frame of scene N+1 → seamless concat.

## How chaining works in Scenewright

`POST /videos/<VID>/scene-videos` with `"chain": true` switches every selected scene to Flow's start + end frame mode (`first_last`). For each selected scene, in `display_order`:

```
Scene N:              start frame = sceneN.image, end frame = image of the scene right after it in display_order
                      → video plays FROM sceneN.image TO sceneN+1.image
                      → prompt = transition_prompt, otherwise video_prompt, otherwise prompt

Last scene of video:  start frame = lastScene.image, NO end frame
                      → plain image-to-video (first_frame)
```

**Key invariant**: at the cut between two consecutive chained scenes, `sceneN.video.last_frame == sceneN+1.image == sceneN+1.video.first_frame` → **concat is seamless**.

**The end frame is always the next scene in `display_order`** (the scene right after it in the whole video, even if you pass `scene_ids`), not the child found through `parent_scene_id`. Both frames are found in Flow's picker by their title and, when titles repeat, by their picture (the newest image of each scene in this orientation); nothing needs to be PATCHed beforehand. Consequences:
- **A scene can be chained into its CONTINUATION.** The continuation's image is an edit of its parent's, which Flow keeps in one stack that its picker lists once; the driver attaches the start frame, then selects the end image's version and attaches it (verified live 11/12 on Veo 3.1 - Lite).
- Chain heads (a scene with its child right after it) and chain middles get an end frame — include them.
- Chain tails and standalone ROOT scenes in the middle of the video must **not** be chained, or they would run into an unrelated next scene. Give `/sw-gen-chain-videos` only the `scene_ids` that should chain, and make the others with `/sw-gen-videos` (plain `first_frame`).
- Interleaved parallel chains (9, 10, 11, 12...) cannot be chained seamlessly, because the next scene by order belongs to the other chain. Use `/sw-gen-videos` for them.

**Common mistake**: chaining into the PARENT's image. Scene N's video must end at `sceneN+1.image`, never at scene N-1's frame — Scenewright always uses the next scene, so this only happens if the display order is wrong. Fix the order (`PATCH /scenes/<SID>` `display_order`) before queueing.

## Duration and model

`duration_s` is required and must be offered by the model in the Flow UI (else 400): Veo 3.1 - Lite 8 only (no length control), Omni 1.2 Flash any whole number 3-15. `--model` is a Flow UI label (`model_label`); default from `GET /models` (`/sw-change-model`). `resolution`: `720p` (default) or `360p`.

## Step 1: Pre-check

```bash
curl -s http://127.0.0.1:8787/queue
curl -s http://127.0.0.1:8787/projects/<PID>/flow-project
curl -s http://127.0.0.1:8787/videos/<VID>
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

- `extension_connected: true`, `pause.paused: false`, the project has a `flow_project_id` and that Flow project is open in the Chrome tab.
- Read the video's `orientation` as `ORI` (`ori` lowercase for scene fields); never hardcode it.
- ABORT if any scene is missing a UUID `${ori}_image_media_id` — every chained scene needs its own image AND the next scene's image in Flow. Run `/sw-gen-images` first.
- Credits: if Flow shows no cost, `credit_cost_estimates["<model label>"]` must be set or jobs fail with `CREDIT_COST_UNKNOWN`.

## Step 2: Pick the scenes to chain

1. Sort scenes by `display_order`.
2. A scene chains when the scene right after it continues its chain (a CONTINUATION whose `parent_scene_id` is this scene), or when the user explicitly wants a start+end transition into the next scene.
3. Check each chained scene has a `transition_prompt` (see `/sw-create-project`, Transition Prompt); PATCH it in if missing.
4. Everything else → `/sw-gen-videos`.

## Step 3: Queue the chained videos at once

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scene-videos -X POST -H 'Content-Type: application/json' \
  -d '{"orientation": "<ORI>", "duration_s": 8, "chain": true, "scene_ids": ["<SID1>", "<SID2>"], "model_label": "Veo 3.1 - Lite"}'
```

`"chain": true` overrides `mode`. Optional: `force`, `resolution`. The extension submits one video at a time in the visible Flow tab with random 20-45 s gaps between submits; up to 4 render at once.

The answer (HTTP 202) is `{"queued": [jobs], "skipped": [{"id", "reason"}]}`. Chain-specific skip reasons: `scene image is not in Flow yet`, `next scene image is not in Flow yet`; plus `a video is already queued`, `scene already has a video (use force to regenerate)`, `scene has no video prompt`, and the shared Flow title reason (rename one image in Flow, then `PATCH /flow-assets/<id>`).

Watch progress every 30-60 s — no polling scripts or loops:

```bash
curl -s http://127.0.0.1:8787/queue
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>"
```

If the queue pauses (unusual-activity warning, captcha, extension warning), stop: the user checks the Flow tab and resumes (`scenewright queue resume` or `POST /queue/resume` with `{"confirm": true}`). Never resume automatically, never solve captchas. Failed jobs: report the `error_code`, send the user to `/sw-doctor`; retrying (`POST /jobs/<JOB_ID>/retry` or `force: true`) is the user's decision.

## Known Limitation: Concat Gap

**Problem:** When concatenating chained videos, the end-frame frames of scene N overlap with the start-frame frames of scene N+1 — both are the same image. This produces **10-16 static/duplicate frames (~0.4-0.7s)** at each cut point where nothing moves.

```
Scene 1 video: [action...] [end frame = scene2 still] ← 10-16 frames
Scene 2 video: [start frame = scene2 still] [action...] ← 10-16 frames
Concat result:  ...action → [~0.8-1.4s static gap] → action...
```

**Mitigations:**
- **Trim overlap** — use `trim_start` / `trim_end` on scenes (`PATCH /scenes/<SID>`) to cut the static frames before concat. Typically trim 0.4-0.7s from the end of scene N and/or the start of scene N+1.
- **Crossfade** — the film endpoint can blend chain cuts (`crossfade_chains`, `crossfade_s` on `POST /videos/<VID>/film`, see `/sw-concat`).
- **Don't overuse chaining** — only chain scenes that truly need smooth visual continuity (same location, continuous action). For scene changes (new location, time jump), use ROOT without end frame — a hard cut is more natural.
- **Mix techniques** — alternate between chained (CONTINUATION) and unchained (ROOT) scenes. Hard cuts between different locations feel intentional; gaps between continuous action feel broken.

**When to chain vs not:**

| Situation | Recommendation |
|-----------|---------------|
| Same location, continuous action | CONTINUATION (chain) |
| Location change, time jump | ROOT (hard cut — no gap) |
| Dramatic moment, reaction shot | INSERT (hard cut — intentional) |
| Dream/flashback transition | ROOT or Omni `reference` mode (stylistic break) |

## Step 4: Output

Print table:
| Scene | Order | Chain | end frame from | video_status | Duration |
|-------|-------|-------|---------------|-------------|----------|

Print: "Chained videos ready. Run /sw-concat <VID> to merge."
Remind: "Check concat gaps — trim 0.4-0.7s overlap at chain boundaries if needed."
