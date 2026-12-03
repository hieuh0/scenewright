---
name: sw-change-model
description: Show or change the default Flow image and video models (by Flow UI label), pick a model per run with model_label, and set credit_cost_estimates per label; use before generating when the model or credit budget should change.
---

# sw-change-model — View & Change Image/Video Models

View or switch the Flow models Scenewright selects in the Flow model picker for image and video generation, and the credit estimates used for the per-job credit check.

Usage:
- `/sw-change-model` — show current model config
- `/sw-change-model list` — show current model config
- `/sw-change-model video <model id or label>` — change the default video model
- `/sw-change-model image <model id or label>` — change the default image model
- `/sw-change-model cost "<model label>" <credits>` — set the credit estimate for a label
- `/sw-change-model upscale ...` — Not available in Scenewright: Flow's UI has no video upscale.

---

## How models work in Scenewright

Scenewright picks the model in the **visible Flow model picker by its UI label** (e.g. `"Nano Banana Pro"`, `"Veo 3.1 - Lite"`, `"Omni 1.2 Flash"`). There are no wire model names, tiers or per-orientation keys: aspect ratio is chosen in the composer from the job's orientation.

- **Defaults** are stored as catalog ids (`NANO_BANANA_PRO`, `VEO_3_1_LITE`, ...) via `GET/PATCH /models`.
- **Per run**, every generation skill takes a `model_label` (`--model "<label>"`); the catalog id is accepted there too. An unknown label or id answers 400.
- The project's `video_model_family` (`veo` / `omni_flash`) is informational; the model used is the default or the `model_label` you pass.

## Step 1: Show Current Models

```bash
curl -s http://127.0.0.1:8787/models
curl -s http://127.0.0.1:8787/queue/config
```

Display in a readable table (from `image_models`, `video_models`, `default_image_model`, `default_video_model`, plus `credit_cost_estimates` and `max_credits_per_job` from the queue config):

### Image Models

| Id | Flow UI label | Seen in live UI | Default | Credit estimate |
|----|---------------|-----------------|---------|-----------------|
| `NANO_BANANA_PRO` | Nano Banana Pro | no | yes (built-in default) | from `credit_cost_estimates` |
| `NANO_BANANA_2_1` | Nano Banana 2.1 | yes | | |
| `NANO_BANANA_2` | Nano Banana 2 | no | | |
| `NANO_BANANA_2_LITE` | Nano Banana 2 Lite | no | | |

### Video Models

| Id | Flow UI label | Family | Durations (s) | Modes |
|----|---------------|--------|---------------|-------|
| `VEO_3_1_LITE` | Veo 3.1 - Lite | veo | 4, 6, 8 | first_frame, first_last, text (no reference) |
| `VEO_3_1_FAST` | Veo 3.1 - Fast | veo | 4, 6, 8 | first_frame, first_last, text (no reference) |
| `OMNI_1_1_FLASH` | Omni 1.1 Flash | omni_flash | 4, 6, 8, 10 | first_frame, first_last, reference (max 7 images), text |
| `OMNI_1_2_FLASH` | Omni 1.2 Flash | omni_flash | 3-15 | first_frame, first_last, reference (max 7 images), text |

`verified_in_ui` (the "Seen in live UI" column) marks labels confirmed in the live Flow picker; if Flow renamed a model, a job using that label fails with `PREPARE_FAILED` — run `/sw-doctor` and pick a label the picker shows.

## Step 2: Quick Select (Interactive)

If no specific model was provided as argument, present an `AskUserQuestion` selector:

**For video model:**
- label: "Veo 3.1 - Lite (Recommended default)", description: "Lower quality · fastest · 4/6/8 s · no reference mode"
- label: "Veo 3.1 - Fast", description: "Higher quality Veo · 4/6/8 s · no reference mode"
- label: "Omni 1.2 Flash", description: "3-15 s any length · reference mode with up to 7 images · seen in the live UI"
- label: "Omni 1.1 Flash", description: "4/6/8/10 s · reference mode"

**For image model:**
- label: "Nano Banana Pro (Recommended)", description: "Current default"
- label: "Nano Banana 2.1", description: "Seen in the live UI"
- label: "Nano Banana 2 Lite", description: "Lighter model"

Credit costs differ by account and change over time: read the cost Flow shows next to the composer for the chosen model and record it (Step 4). Not available in Scenewright: the zero-credit "Low Priority" Veo variants — only the labels above can be picked.

## Step 3: Change a Default Model

```bash
# Default video model
curl -s http://127.0.0.1:8787/models -X PATCH -H 'Content-Type: application/json' \
  -d '{"default_video_model": "OMNI_1_2_FLASH"}'

# Default image model
curl -s http://127.0.0.1:8787/models -X PATCH -H 'Content-Type: application/json' \
  -d '{"default_image_model": "NANO_BANANA_2_1"}'
```

`PATCH /models` takes catalog ids (map a label the user gives to its id with the table above). An unknown id answers 400. The change is stored in the database and used by every job queued afterwards; jobs already queued keep the model they were queued with.

### Use a model for one run only

Pass the label to the skill instead of changing the default:

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scene-videos -X POST -H 'Content-Type: application/json' \
  -d '{"orientation": "<ORI>", "duration_s": 10, "model_label": "Omni 1.2 Flash"}'
```

(`/sw-gen-refs`, `/sw-gen-images`, `/sw-gen-videos`, `/sw-gen-chain-videos` all accept `--model "<label>"`.)

## Step 4: Credit estimates per label

Every submit is checked against `max_credits_per_job` (default 50). A Flow Agent batch is also checked as a whole: its per-image cost times its prompts must stay within `max_credits_per_batch` (default 500). When Flow shows a cost next to the composer, that cost is used. When it does not, the job needs `credit_cost_estimates["<model label>"]`; without it the job fails with `CREDIT_COST_UNKNOWN`, and a cost above the ceiling fails with `CREDIT_CEILING`.

`PATCH /queue/config` replaces `credit_cost_estimates` as a whole, so send every label you want to keep:

```bash
curl -s http://127.0.0.1:8787/queue/config -X PATCH -H 'Content-Type: application/json' -d '{
    "credit_cost_estimates": {"Nano Banana Pro": 0, "Veo 3.1 - Lite": 10, "Omni 1.2 Flash": 20},
    "max_credits_per_job": 50
  }'
```

Use the numbers the user reads in Flow — the values above are placeholders. Keys are the exact UI labels.

## Step 5: Verify

```bash
curl -s http://127.0.0.1:8787/models
curl -s http://127.0.0.1:8787/queue/config
```

No restart needed.

## Notes

- Labels are **case-sensitive** — use the exact strings from `GET /models`
- Defaults persist in the Scenewright database and survive server restarts
- Veo has no reference-to-video in the Flow UI: `mode: "reference"` with a Veo model answers 422 `UNSUPPORTED` — use an Omni model
- A duration the model does not offer answers 400 before anything is queued
- Not available in Scenewright: upscale models (`POST /videos/<VID>/upscale` always answers 422)
