---
name: sw-insert-scene
description: Insert one or more INSERT scenes (close-ups, cutaways, extra angles) after an existing scene of a video, letting the server shift later scenes; use when a story moment needs more shots.
---

Insert new scene(s) into an existing video chain — for multi-angle shots, cutaways, or close-ups.

Usage: `/sw-insert-scene <video_id> <after_scene_order> <prompt>`

Example: `/sw-insert-scene abc123 2 "Close-up of Hero's hand gripping Magic Sword, determination in eyes"`

This inserts a new scene AFTER the specified scene order; the server shifts subsequent scenes down by one.

## Concept: Multi-angle from single moment

One story moment can become multiple scenes with different camera angles:
```
Scene 2: "Hero reaches for Magic Sword" (wide shot)
  └─ INSERT 2a: "Close-up of Hero's hand gripping Magic Sword hilt" (detail)
  └─ INSERT 2b: "Hero's face reflecting golden glow from Magic Sword" (reaction)
Scene 3: "Hero pulls Magic Sword from the wall" (action)
```

All INSERT scenes use the SAME `character_names` as the parent for visual consistency. INSERT scenes are generated like ROOT scenes: a new image with the entities' reference images attached (not an edit of the parent).

## Step 1: Get current scenes

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

Find the scene at the specified `display_order`. This becomes the parent.

## Step 2: Create INSERT scene

Ask the user for:
- **Prompt**: What camera angle / action / detail to show (action only, no character appearance; English)
- **character_names**: Default to same as parent scene (user can override)
- Optionally `video_prompt` and `narrator_text`

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scenes -X POST -H 'Content-Type: application/json' -d '{
    "display_order": <parent_order + 1>,
    "prompt": "<user prompt>",
    "character_names": ["<same as parent>"],
    "chain_type": "INSERT",
    "parent_scene_id": "<parent_scene_id>",
    "source": "user"
  }'
```

The material's `scene_prefix` is prepended to `prompt` automatically.

## Step 3: Shift subsequent scenes

Nothing to do: an INSERT scene with an explicit `display_order` pushes every scene at that order or later down by one, in the same transaction. Do NOT PATCH `display_order` of the other scenes yourself.

## Step 4: Output

Print updated scene order (`GET /videos/<VID>/scenes`):
| # | Type | Chain | Prompt |
|---|------|-------|--------|

Mark the new INSERT scene. Tell user:
- "New scene inserted. Run /sw-gen-images to generate its image, then /sw-gen-chain-videos to regenerate videos with the updated chain."
- Chain videos run into the **next scene in display order**, so the parent scene's existing chain video now ends on the wrong frame if it was chained: regenerate it with `force` after the INSERT image exists.

## Multi-angle batch

If the user wants multiple angles from one moment, ask for all prompts at once and create multiple INSERT scenes sequentially:

```
Original scene 2 (order=2) → parent
INSERT 2a (order=3) → first angle
INSERT 2b (order=4) → second angle
Original scene 3 (order=5) → shifted from 3
```

Each INSERT scene has `parent_scene_id` = original scene 2, `chain_type: "INSERT"`.

**IMPORTANT: Create INSERT scenes one at a time.** The server shifts subsequent scene orders on each INSERT. If you batch multiple INSERTs, each one must use the CURRENT state (after prior shifts), not pre-calculated orders. Create first INSERT → verify order → create next INSERT.
