---
name: sw-doctor
description: Diagnose any Scenewright failure (queue, extension, Flow tab, selectors, Flow Agent, credits, post-production, YouTube) and prescribe the exact fix.
---

Diagnose any Scenewright error and prescribe a fix. Scenewright drives the
visible Google Flow UI through a browser extension, so most failures are UI
failures: no Flow tab, a control Flow renamed, a Flow warning, a Flow Agent
reply that did not follow the message, or a person cancelling the debugger bar.

## When to use this skill

**TRIGGER (auto-invoke) when:**
- A job in `GET /jobs` is `FAILED`, or has an `error_code`
- `GET /queue` shows `pause.paused: true`, or `extension_connected: false`
- A job sits `CLAIMED` or `RUNNING` for more than 10 minutes with no progress
- A pipeline answer lists `skipped` scenes or entities and the reason is not obvious
- Any HTTP 4xx/5xx from `127.0.0.1:8787`, or `curl: (7) Failed to connect`
- The user reports an error string: `CREDIT_COST_UNKNOWN`, `CREDIT_CEILING`,
  `PREPARE_FAILED`, `WRONG_PROJECT`, `ASSET_NOT_FOUND`, `NOT_ACCEPTED`,
  `DEBUGGER_CANCELED`, `DEBUGGER_FAILED`, `FLOW_REJECTED`, `UNSAFE_GENERATION`,
  `MINOR_INPUT_IMAGE`, `TIMEOUT`, `DOWNLOAD_FAILED`, `VALIDATION_FAILED`,
  `RECONCILE_NOT_FOUND`, `VERIFICATION_FAILED`, `OUT_OF_CREDITS`, `CANCELLED`, `UNSUPPORTED`, `duplicate_title`,
  `unusual activity`, `captcha`
- The user asks "why did X fail", "why is this stuck", "tại sao X lỗi", "lỗi gì vậy"
- A `/sw-review-video`, `/sw-gen-narrator`, `/sw-youtube-seo` or `/sw-brand-logo` run fails

**DO NOT use when:**
- Jobs are `QUEUED` and the queue simply waits out its random gap (`next_dispatch_at` is set)
- The user asks about features, not failures (route to `/sw-status` or the relevant skill)

## Usage

- `/sw-doctor`: triage. Queue, extension, self-check, recent failures, with a fix per bucket
- `/sw-doctor <JOB_ID>`: diagnose one job
- `/sw-doctor "<error text>"`: look an error string up in the taxonomy below

## Ground rules

1. Gather evidence first: queue state, the job row, the batch, the Flow tab.
2. Classify by `error_code` and `error_message`, never by HTTP status alone.
3. Prescribe the fix from the tables below. Do not invent endpoints or scripts.
4. **Never resume the queue yourself after a Flow warning, never retry a job
   automatically, never try to solve a captcha.** The queue pauses itself on
   purpose and only a person resumes it after checking the Flow tab. Retrying
   is also a person's decision.

## Mode 1: Triage (no arguments)

```bash
# Server alive?
curl -s http://127.0.0.1:8787/health

# Queue: pause state, extension link, active work, counts
curl -s http://127.0.0.1:8787/queue
#   or: scenewright queue status

# Can the extension still find every Flow control it needs? (no clicks)
scenewright selfcheck
#   or: curl -s -X POST http://127.0.0.1:8787/selfcheck -H 'Content-Type: application/json' -d '{}'
#       then curl -s http://127.0.0.1:8787/selfcheck

# Recent failures and stuck work
curl -s "http://127.0.0.1:8787/jobs?status=FAILED&limit=20"
curl -s "http://127.0.0.1:8787/jobs?status=RUNNING"
curl -s "http://127.0.0.1:8787/jobs?status=CLAIMED"

# Flow Agent batches and their verification
curl -s http://127.0.0.1:8787/batches
```

Bucket failures by `error_code`, print a table (code, count, example message,
fix), then give the fix for each bucket from the taxonomy.

## Mode 2: One job (`/sw-doctor <JOB_ID>`)

```bash
curl -s http://127.0.0.1:8787/jobs/<JOB_ID>
```

Read:
- `status`: QUEUED, CLAIMED, RUNNING, SUCCEEDED, FAILED, CANCELLED
- `error_code` and `error_message`: the primary signal
- `driver` (`agent` or `click`), `kind` (`image`, `edit_image`, `i2v`, `r2v`, `t2v`, `upload`, `upscale`, `character`, `flow_project`, `voice`)
- `submit_intent_at`: set means Flow may have the job; it is reconciled, never resubmitted
- `batch_id`: for agent jobs, read the batch: `curl -s http://127.0.0.1:8787/batches/<BATCH_ID>`
- `retry_of`: this job is a retry of another one
- `media_id`, `flow_title`, `output_path`: what Flow produced and where the file is

Print **Diagnosis / Cause / What Scenewright already did / Manual fix**.

## Mode 3: Error string lookup

Match the string, even partially (`"credit"`, `"not found"`, `"captcha"`), against the tables.

## A. Connection and Flow tab

| Symptom | Check | Fix |
|---|---|---|
| `curl: (7) Failed to connect to 127.0.0.1 port 8787` | `curl -s http://127.0.0.1:8787/health` | Start the server: `pnpm --filter @scenewright/server start` (after `pnpm -r build`). A different port is set with `SCENEWRIGHT_PORT` |
| `extension_connected: false` in `GET /queue`; badge shows **OFF** | `scenewright queue status` | Open Chrome with the Scenewright extension enabled (load `apps/extension/dist` unpacked). It reconnects with backoff; click the toolbar icon for its status popup; the server port is set under **Server settings** there (stored as `serverPort`, default 8787) |
| `extension_connected: false`, the badge shows `2X`, and `GET /queue` has `extension_conflict: { connected_id, refused_id }` | `scenewright queue status`; the dashboard shows the conflict in red | Two Scenewright extensions are on (two Chrome profiles, or two unpacked copies). The queue takes one at a time. Turn one off in `chrome://extensions`; the other connects by itself |
| `extension_connected: false`, the badge shows `PAIR` ("paired with another extension"), the server log says `not the paired Scenewright extension` | `scenewright pair-extension` prints the pinned id | An id is pinned (`scenewright pair-extension <id>` or `SCENEWRIGHT_EXTENSION_ID`) and this extension has another id, e.g. it was reloaded from another folder. Pin this id instead, or unset `SCENEWRIGHT_EXTENSION_ID`. Without a pin any extension pairs itself |
| HTTP 421 "Misdirected request" | The `Host` of the request is not `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` | Call the server by one of those names. Any other name is refused on purpose (it protects against DNS rebinding) |
| HTTP 403 "Cross-origin request from ... refused" | A browser page on another origin tried to change state | Use the dashboard the server serves at `http://127.0.0.1:8787/dashboard/`. For the Vite dev server start the API with `SCENEWRIGHT_DASHBOARD_DEV=1` (allows `http://127.0.0.1:5173` and `http://localhost:5173` only); other origins need `SCENEWRIGHT_DASHBOARD_ORIGINS` |
| **No Flow tab.** Jobs stay `CLAIMED`, badge shows **OPEN** ("Open the Flow project tab to continue") | `GET /queue` shows `active` but no progress; `GET /projects/<PID>/flow-project` gives the URL | `GET /jobs/<JOB_ID>` `progress_message` (and the server log, "extension is waiting for a Flow tab") says why: `no Flow tab shows <url>`, `tab N is loading…`, `tab N has no Scenewright content script…`, or a watchdog step (reloads, then a fresh tab). Open the project URL from `GET /projects/<PID>/flow-project` in Chrome and sign in. The extension hands the waiting work over when the tab finishes loading, and recovers it by itself (two reloads, then a fresh tab) when it does not. The extension keeps heartbeating while it waits, so the lease does not expire; instead the server gives the unit back after `job_timeout_s` (`agent_timeout_s` for a batch) plus 5 minutes without progress (the timeout in force when the unit was handed out; changing it later does not shorten a running unit's deadline): it is queued again (and handed out again) if no submit intent was recorded, otherwise it is reconciled |
| Badge **OPEN** with "Reloading the Flow tab so Scenewright can reach it" or "Opening a fresh Flow tab for the project" | The tab has no Scenewright content script (it was open before the extension loaded or reloaded), or the hand-over stalled | Nothing: the extension reloads the tab, reloads it twice more if no tab took the work 45 s later, then opens a fresh project tab. Only the badge "Scenewright could not reach a Flow tab; reload the Flow project tab" needs a person |
| The Flow tab running a job or batch was closed, reloaded, navigated away from Flow, replaced by Chrome or discarded by Memory Saver; badge **OPEN** ("The Flow tab was closed, reloaded or discarded; ...") | `GET /queue`: the same unit comes back as `active`, with `active.reconcile: true` when `GET /jobs/<JOB_ID>` (or `GET /batches/<BATCH_ID>`) has `submit_intent_at` (`send_intent_at`) | Nothing to fix: the extension reports the lost tab and the server gives the unit back at once. Without a recorded intent nothing reached Flow, so it is queued and handed out again. With one, it is only reconciled in the next Flow project tab (section D), never submitted again. Open the project URL if no Flow tab is left. If the extension cannot tell (for example the tab reloaded into an error page), the no-progress deadline above does the same |
| Badge **RUN**, the unit is `active` but makes no progress after a disconnect, cancel or deadline; the Flow tab's DevTools console says `Scenewright: an aborted run has not stopped; later work in this tab waits for it` | `GET /queue` shows the next unit `active` without progress | The aborted run stops at its next wait on the page; if it did not (something on the page never answered), the tab runs nothing else until it does, so two units never overlap. The no-progress deadline above gives the waiting unit back. To continue at once, reload the Flow tab: the extension reports it lost and the server gives the unit back (queued again, or reconciled if its intent was recorded) |
| `WRONG_PROJECT`: "Link the project to a Flow project first" | `curl -s http://127.0.0.1:8787/projects/<PID>/flow-project` returns `flow_project_id: null` | Create the project in the Flow UI, copy the uuid from `flow.google.com/project/<uuid>`, then `PUT /projects/<PID>/flow-project` with `{"flow_project_id": "<uuid>"}` |
| `WRONG_PROJECT`: "Open <url> in the Flow tab (now on ...)" | The Flow tab shows another project | Navigate the Flow tab to the project URL, then `POST /jobs/<JOB_ID>/retry` |

## B. Broken selectors (Flow changed its UI)

Every control is looked up by role and label in one file,
`apps/extension/src/flow/labels.ts`. When Flow renames a button, jobs fail in
preparation with messages such as `Prompt box: expected 1 match, found 0`,
`Generate button not found`, `Settings button: expected 1 match, found 2`,
`Model picker not found`, `Flow Agent button not found` or
`<radio> did not get selected`.

| Symptom | Check | Fix |
|---|---|---|
| `PREPARE_FAILED` with one of the messages above | `scenewright selfcheck` (or `POST /selfcheck`, then `GET /selfcheck`). Each control shows `ok`, `MISSING`, `AMBIGUOUS` or `-` (not shown in the current page state) with its label pattern | Open the Flow tab, find the control's new accessible name (Chrome DevTools, Accessibility pane), update the pattern in `labels.ts`, rebuild the extension (`pnpm --filter @scenewright/extension build`), reload it, run `scenewright selfcheck` again, then retry the failed jobs |
| Settings radios show `-` in the self-check | The settings panel was closed | Expected: the self-check never opens panels or menus. To check the radios, open the settings panel by hand and run `scenewright selfcheck` again. Same for the Flow Agent panel marker |
| Self-check says "The Flow tab is not on a project page" | It opened or found Flow outside the project | Open the project URL from `GET /projects/<PID>/flow-project`, run the check again |
| Self-check `status: expired` | The extension never answered within 90 s | The extension is not connected or the service worker is asleep; see section A |
| `ASSET_NOT_FOUND`: `Asset "<title>" ...` | `curl -s http://127.0.0.1:8787/projects/<PID>/flow-assets` | The reference or source image title is not in the Flow picker: it was renamed or deleted in Flow. Rename it back, or record the new title with `PATCH /flow-assets/<ASSET_ID>`, then retry |

## C. Flow warnings and a paused queue

| Symptom | Check | Fix |
|---|---|---|
| `pause.paused: true`, `reason: unusual_activity`, `captcha` or `extension_warning`; red **STOP** badge and a system notification | `scenewright queue status` shows `pause.detail` (the text Flow showed) and the job or batch it happened on | **Stop.** Look at the Flow tab yourself. Do not solve captchas through Scenewright, do not clear cookies to dodge the check, do not switch accounts or networks to get around it. Wait until generating by hand in the Flow UI works again (often 1-6 h), then resume with `scenewright queue resume` (or `POST /queue/resume` with `{"confirm": true}`). The remaining jobs were kept `QUEUED`; nothing was lost |
| `reason: agent_error` | The batch in `pause.batch_id`: `curl -s http://127.0.0.1:8787/batches/<BATCH_ID>` shows the agent's reply | Flow Agent answered with an error. Read the reply. If it is a refusal of one prompt, fix that scene (section E), then resume |
| `reason: user` | Someone paused it (`scenewright queue pause`) | Resume when ready |
| Queue pauses immediately after every resume with `captcha` | `pause.detail` mentions "reCAPTCHA" in a page footer | The captcha pattern in `labels.ts` (`restriction.captcha`) matched a permanent footer. Narrow the pattern, rebuild, and report it; do not just resume repeatedly |

## D. Reconciliation (outcome unknown after a disconnect)

When the extension or server drops after a submit intent, or the Flow tab
running the job is closed, reloaded, discarded or stalls past its no-progress deadline,
Scenewright never clicks again for that job. It looks for the result among the Flow cards that
were not there before the click and accepts the one whose detail page shows the
job's prompt.

| Symptom | Check | Fix |
|---|---|---|
| `active.reconcile: true` in `GET /queue` | `curl -s http://127.0.0.1:8787/jobs/<JOB_ID>` has `submit_intent_at` | Normal: keep the Flow project tab open until it finishes |
| `RECONCILE_NOT_FOUND` ("No result for this job in Flow; it was not resubmitted. Check Flow and retry manually if needed.") after the reconcile run waited `job_timeout_s` | Look in the Flow project for a card made around `submit_intent_at` with the job's prompt | If the result exists in Flow: download it by hand and attach it with `POST /projects/<PID>/uploads` (`path`, `scene_id` or `entity_id`, `orientation`). If Flow never got the job: `POST /jobs/<JOB_ID>/retry`. Never retry before checking Flow, or you pay twice |
| A job reached Flow but its result was never collected | `GET /jobs/<JOB_ID>` has `submit_intent_at` | `POST /jobs/<JOB_ID>/reconcile` (202; 409 if the job never reached Flow) looks for the result in Flow instead of resubmitting. For a Flow Agent batch use `POST /batches/<BATCH_ID>/reconcile` |
| A result appears twice in Flow | `GET /projects/<PID>/flow-assets` shows one flagged `extra` | Extras are kept and never deleted by Scenewright. Delete the spare in Flow if you want |

## E. Flow Agent did not follow the message (driver `agent`)

After each batch, Scenewright reads every new result's detail page and sorts it
as matched, mismatched (wrong reference count or aspect), failed, missing or
extra (`unknown_prompt` when Flow Agent rewrote a prompt, `duplicate` when it
made more than one).

| Symptom | Check | Fix |
|---|---|---|
| **Missing images**: fewer results than prompts | `curl -s http://127.0.0.1:8787/batches/<BATCH_ID>` → `verification`; jobs with `VERIFICATION_FAILED` | Already handled: each missing or mismatched item was re-queued as a `click` job (`retry_of` points at the original). Watch them in `GET /jobs?project_id=<PID>` |
| **Altered prompts**: results flagged `extra` with `unknown_prompt` | Batch `verification`; `GET /projects/<PID>/flow-assets` (flag `extra`) | The intended scene was re-queued with `click`. If this happens often, lower `batch_size` (`PATCH /queue/config` with `{"batch_size": 5}`) or use `--driver click` for that video |
| **Wrong settings**: portrait instead of landscape, wrong model, several outputs per prompt | Batch `verification` lists `mismatched` items (aspect or reference count) | The mismatches were re-queued with `click`. Check the Flow Agent settings and Memory of the Flow project once by hand (model, aspect, one output); they are a one-time manual step per project |
| Batch `FAILED` with `NOT_ACCEPTED` | Flow Agent did not take the message (the chat box did not clear) | Not retried automatically. Open the Flow Agent panel and check it is usable, then `POST /jobs/<JOB_ID>/retry` for its jobs (they come back as `click` unless you pass `{"driver": "agent"}`) |
| Prompts missing when a batch times out | The batch stays `SENT`; its missing jobs stay `RUNNING` | Expected: Flow Agent may still be generating, so the batch is reconciled once more (another wait of up to `agent_timeout_s`) before anything still missing is re-queued as `click`. This avoids paying twice for a late result |
| `TIMEOUT` on a batch | Flow Agent never finished within `agent_timeout_s` | Check the Flow tab; raise `agent_timeout_s` with `PATCH /queue/config` if renders are just slow |

## F. Debugger and real clicks

| Symptom | Check | Fix |
|---|---|---|
| `DEBUGGER_CANCELED` | Someone pressed **Cancel** on Chrome's "Scenewright started debugging this browser" bar | Not retried, on purpose: cancelling is a person saying stop. If it was an accident, `POST /jobs/<JOB_ID>/retry`. Leave the bar alone while jobs run; Scenewright never hides it |
| `DEBUGGER_FAILED` | DevTools open on the Flow tab, another debugger attached, or the tab closed | Close DevTools on the Flow tab, keep the tab open, then retry |
| `NOT_ACCEPTED` on a click job | The click landed but Flow did not clear the prompt box (Generate disabled, covered, or settings panel open) | Run `scenewright selfcheck`, make sure nothing covers the composer, then retry |

## G. Credits

| Symptom | Check | Fix |
|---|---|---|
| `CREDIT_COST_UNKNOWN`: "Flow showed no credit cost and no estimate exists for <model>" | `curl -s http://127.0.0.1:8787/queue/config` → `credit_cost_estimates` | Flow's composer shows no cost, so every model needs an estimate before anything is clicked. Read the model's cost from Flow's pricing, then `PATCH /queue/config` with `{"credit_cost_estimates": {"Nano Banana Pro": <cost>, "Veo 3.1 - Lite": <cost>}}` (keys are Flow model labels), then `POST /jobs/<JOB_ID>/retry`. The queue is not paused by this error |
| `CREDIT_CEILING`: "Generation costs N credits, above the ceiling of M" | `max_credits_per_job` in `GET /queue/config` | Pick a cheaper model (`/sw-change-model`), or raise the ceiling on purpose with `PATCH /queue/config` (`{"max_credits_per_job": N}`) |
| `OUT_OF_CREDITS`: "Flow says the account is out of credits" | The Flow banner "You're out of Google Flow credits" | Nothing was submitted. Images (0 credits) still work; wait for the credits to refresh or upgrade, then queue the videos again |
| `CREDIT_CEILING`: "The batch of N costs T credits, above the batch ceiling of M" | `max_credits_per_batch` in `GET /queue/config` (default 500) | A Flow Agent batch costs its per-image cost times its prompts. Lower `batch_size`, or raise `max_credits_per_batch` on purpose with `PATCH /queue/config` |
| Flow says the account is out of credits | The Flow tab | Wait for the reset or top up in Flow; Scenewright cannot see the balance unless Flow shows it |

## H. References and titles

| Symptom | Check | Fix |
|---|---|---|
| Scene skipped: "the Flow title of "<name>"'s reference is not unique; rename it in Flow and PATCH /flow-assets/<id>" | `curl -s http://127.0.0.1:8787/projects/<PID>/flow-assets` shows two references flagged `duplicate_title` | **Duplicate reference titles.** Flow auto-titles results, and attachments are picked by title. Rename one of the two in Flow (open the image, edit its title), record it with `PATCH /flow-assets/<ASSET_ID>` `{"title": "<new title>"}`, then queue the skipped scenes again |
| Video skipped: "the Flow title "<title>" (scene N) is shared with another image in the project" | A frame or ingredient without a media id shares its title with another image (images with a media id are picked by their picture) | Rename one in Flow, record it with `PATCH /flow-assets/<ASSET_ID>` `{"title": "<new title>"}`, then queue the video again |
| Job failed: "Asset "<title>": the picker does not list image <id>" | The image is a version of an edit stack that Flow still did not show after the driver selected it (frames and ingredients are selected first) | Queue it again; if it repeats, open the image in Flow and check its History lists that version |
| Skipped: `"<name>" has no reference image in Flow yet` | `GET /projects/<PID>/entities` (`media_id` null) | Run `/sw-gen-refs` first, or upload an existing image with `/sw-upload-image` |
| Skipped: `unknown entity "<name>"` | `character_names` of the scene vs `GET /projects/<PID>/entities` | Fix the spelling with `PATCH /scenes/<SID>`, or add the entity |
| Skipped: "parent scene image is not in Flow yet; generate the parent first" | The CONTINUATION scene's parent | Generate the parent's image, then this scene |
| Skipped: "already has an image (use force to regenerate)" | Scene status | Pass `"force": true` only if you really want a new one |
| Media id is not a UUID | `GET /videos/<VID>/scenes` | Run `/sw-fix-uuids` |

## I. Flow rejected the generation

| Symptom | Check | Fix |
|---|---|---|
| `UNSAFE_GENERATION` | `error_message` carries the fix guidance | Never retried as is. For an entity: rewrite `image_prompt` as a left-side three-quarter profile, then a back view; remove real-person names and violent words (`PATCH /entities/<EID>`), then `POST /projects/<PID>/reference-images` with `{"entity_ids": ["<EID>"], "force": true}`. For a scene: change the camera to a side or back view, remove names from the prompt text but keep `character_names`, last resort `character_names: []`; then queue the scene again with `force` |
| `MINOR_INPUT_IMAGE` | Prompt or reference mentions children | Describe adults only; regenerate any reference that shows a minor first |
| `FLOW_REJECTED` | `error_message` has Flow's text | Read it; usually a policy message with new wording. Fix the prompt as above |
| `UNSUPPORTED` (HTTP 422) | `POST /videos/<VID>/upscale` | The Flow UI has no video upscale; skip upscaling. |

## J. Downloads and file checks

| Symptom | Check | Fix |
|---|---|---|
| `DOWNLOAD_FAILED` | Chrome's downloads page | Generated in Flow but not saved. Download it from Flow by hand and attach it with `POST /projects/<PID>/uploads`, or retry. If Chrome asks where to save each file, turn that off |
| `VALIDATION_FAILED`: path outside the download roots | `download_roots` in `GET /queue/config` (default `~/Downloads`) | Add Chrome's download folder: `PATCH /queue/config` with `{"download_roots": ["/Users/<you>/Downloads"]}` |
| `VALIDATION_FAILED`: "Image is WxH, expected vertical" | The aspect Flow produced | The settings did not stick; run `scenewright selfcheck` with the settings panel open, then retry |
| `VALIDATION_FAILED` on a video (ffprobe or decode) | The file in Chrome's downloads | The download is corrupt or still growing. Retry the job |
| `TIMEOUT` on a click job | `job_timeout_s` in `GET /queue/config` | Check the Flow tab for the card. Raise `job_timeout_s` if Flow is slow today |
| Film or review cannot find a clip | `GET /videos/<VID>/scenes` (`*_video_url` should be a local path that exists) | Every module writes under one output folder, `$SCENEWRIGHT_OUTPUT_DIR` (default `~/.scenewright/output`), in `<project-slug>_<id8>/`. If the server was restarted with a different `SCENEWRIGHT_OUTPUT_DIR`, restart it with the old value or move the folder; then re-attach a missing clip with `PATCH /scenes/<SID>` |

## K. Post-production

| Error | Cause | Fix |
|---|---|---|
| 503 from `/tts/*` or `/videos/<VID>/narrate` | No Python 3.10 with `omnivoice`, `torch`, `torchaudio` | Install them, or set `TTS_PYTHON_BIN` to an interpreter that has them. Voice import with `transcribe: true` also needs `faster-whisper` |
| 502 from `/videos/<VID>/review` | The review CLI failed or answered badly (missing binary, out of credits, timeout, non-JSON answer) | `GET /cli-providers/roles` shows which binaries are installed. Switch the `video_review` role with `/sw-change-provider`, or score by hand: `POST /videos/<VID>/review-sheets`, then `POST /videos/<VID>/review-submit` (see `/sw-review-video`) |
| "agy CLI had tools auto-denied headlessly" | agy tried to run a shell command to read the sheet | The answer is rejected on purpose. Do not grant agy shell access; switch provider or retry |
| "review answer had an error entry with no usable severity" | The model ignored the CRITICAL/HIGH/MINOR rubric | Switch the role to another model |
| 409 "Scene has no local ... clip" | The scene's video was never downloaded | Generate or attach the clip first |

## L. Publishing

| Error | Cause | Fix |
|---|---|---|
| YouTube Studio rejects the tags | Over 500 characters with quote overhead (tags with spaces count +2) | `POST /videos/<VID>/seo` fits tags automatically; reuse its `tags` |
| 400 "Icon not found" from `/brand/video` or `/thumbnails/compose` | No `<CHANNEL>_icon.png` | Put it in `~/.scenewright/youtube/channels/<CHANNEL>/` (`GET /youtube/channels/<CHANNEL>` shows `icon`) |

## M. Plain-language symptoms

| Problem | Solution |
|---|---|
| "Nothing happens" | `scenewright queue status`: paused? extension connected? `next_dispatch_at` in the future means it is waiting its random 20-45 s gap on purpose |
| "It clicked the wrong thing" | Pause (`scenewright queue pause`), run `scenewright selfcheck`, fix `labels.ts` (section B) |
| Characters look different across scenes | Check every entity has a reference (`GET /projects/<PID>/entities`) and no `duplicate_title` flags |

## Output format

Always end with a prescription block:

```
=== DIAGNOSIS ===
Symptom:      <what the user observed>
Root cause:   <what actually went wrong>
Layer:        Server | Extension | Flow tab | Selectors | Flow Agent | Credits | Post-production | YouTube
Already done: <what Scenewright did on its own (paused, re-queued as click, nothing)>

=== FIX ===
1. <step 1>
2. <step 2>

=== PREVENT ===
<how to avoid it next time, if applicable>
```

## What NOT to do

- Do not resume the queue for the user after a Flow warning, and do not loop retries.
- Do not solve captchas, clear cookies to dodge a check, or switch accounts or networks to get around Flow.
- Do not write scripts that call Flow or the API in a loop; use the endpoints above one decision at a time.
- Do not retry a job with `submit_intent_at` set before checking Flow for its result.
- Do not hide Chrome's debugging bar.
