# Phases 03, 03b, 04 and 05 report: job queue, Flow drivers, image and video pipelines

Date: 2026-12-04. Branch `feat/flow-drivers` (merged with `main` after the
post-production branch). Status: code and offline tests done. Nothing here
opened or drove the real Flow site, spent credits or loaded the extension into
Chrome. The acceptance criteria that need a live run are listed at the end.

## What was built

### Shared protocol (`packages/shared`)

- `flow-job.ts`: the WebSocket messages between the server and the extension.
  The extension sends `hello`, `heartbeat`, `job.submit_intent`,
  `job.submitted`, `job.status`, `job.downloaded`, `job.uploaded`,
  `job.failed`, the `batch.*` messages and `warning`. The server sends
  `welcome`, `job.assign`, `job.reconcile`, `job.submit_decision`, the
  `batch.*` messages, `queue.paused`, `queue.resumed` and `abort`. The file
  also has the click-job and agent-batch specs, observed media, the queue
  config and pause schemas, error codes and the `QueueJob` row type.
- `agent-batch.ts`: `composeAgentBatchMessage` builds the single Flow Agent
  message. It states the exact count, keeps prompts verbatim on one line each
  as `P1..Pn`, gives the model, aspect and one output per prompt, forbids
  extras and confirmation questions, and maps each character to the title of
  its reference image. It rejects batches over 10, duplicate prompts and
  ambiguous titles. `verifyAgentBatch` sorts every result into matched,
  mismatched (reference count or aspect), failed, missing, or extra
  (`unknown_prompt` or `duplicate`).
- Two new job kinds, `upload` and `t2v`.

### Server (`apps/server`)

- Migration `004-job-queue.sql` (renumbered after main's 003). It rebuilds
  `provider_job` to widen the kind CHECK and adds columns only: `project_id`,
  `request_id`, `batch_id`, `retry_of`, `max_credits`, `submit_intent_at`,
  `known_media_ids`, `media_id`, `flow_title`, `output_path` and `error_code`.
  It also adds the tables `agent_batch`, `flow_asset` (Flow media UUID and
  title per entity or scene, with a flag) and `flow_project_link`.
- `queue/coordinator.ts`:
  - Runs one unit of work at a time: one click job or one agent batch.
  - Waits a random delay between units (`min_delay_s` to `max_delay_s`,
    default 20 to 45 s).
  - Keeps a lease that the extension's heartbeats extend; a watchdog releases
    work whose lease expired.
  - Records a submit intent before any click. The click happens only after the
    server allows it, and a second intent is always refused.
  - Checks the credit ceiling at the intent. It uses the cost Flow shows, or
    else `credit_cost_estimates[model label]`. An unknown cost blocks the
    submit.
  - On disconnect or restart, work without an intent goes back to the queue.
    Work with an intent is reconciled first (`job.reconcile` or
    `batch.reconcile`) and never resubmitted.
  - On any warning it pauses the whole queue in a persisted state, sends
    `queue.paused` and keeps the remaining jobs QUEUED (their requests stay
    PENDING). Only `POST /queue/resume {"confirm": true}` or
    `scenewright queue resume` clears the pause.
  - Re-queues missing or mismatched batch results as `click` jobs
    (`retry_of`). It records extras as `flow_asset` rows flagged `extra` and
    never deletes them.
  - Turns safety failures into `UNSAFE_GENERATION` or `MINOR_INPUT_IMAGE`,
    with prompt-fix guidance from Flow Kit's skills, and does not retry them.
- Downloads: the extension reports Chrome's absolute file path. The server
  accepts it only inside `download_roots` (default `~/Downloads`) and only
  with a media extension. It copies the file to
  `output/<project-slug>_<id8>/` (`SCENEWRIGHT_OUTPUT_DIR`), refuses to
  overwrite a different file, checks images (PNG, JPEG or WebP header and
  orientation) and videos (`media/video-check.ts`: ffprobe size and duration
  as in Flow Kit's `stage_mp4`, then a full `ffmpeg -xerror` decode). It then
  stores the local path on the job, the request and the entity or scene slot.
- Pipelines:
  - `image-pipeline.ts`:
    - Reference images: portrait for characters and props, landscape for
      locations, one open request per entity.
    - ROOT and INSERT scene images: references are resolved from
      `character_names` to Flow titles; an unknown name, a missing reference
      or a duplicate title skips the scene with a reason.
    - CONTINUATION scenes: an `edit_image` click job on the parent's image,
      once the parent exists in Flow.
    - Local uploads through Flow's upload control.
  - `video-pipeline.ts`: Veo and Omni videos in first-frame, first+last,
    reference (at most 7) and text modes. Chaining (`chain: true`) runs each
    scene into the next scene's image with `transition_prompt`; the last scene
    falls back to first frame. Durations are checked per model. Video upscale
    and Veo r2v return 422 with `code: UNSUPPORTED`.
  - `external-jobs.ts`: jobs that other modules insert, such as thumbnails,
    get their project from `extra.project_id`, the default image model and
    their character references before dispatch.
- Routes:
  - Queue: `GET /queue`, `POST /queue/pause`, `POST /queue/resume`,
    `GET/PATCH /queue/config`.
  - Jobs: `GET /jobs`, `GET /jobs/:id`, `POST /jobs/:id/cancel`,
    `POST /jobs/:id/retry` (user-initiated), `GET /jobs/:id/upload-file`.
  - Batches: `GET /batches`, `GET /batches/:id`.
  - Pipelines: `GET/PUT /projects/:id/flow-project`,
    `GET /projects/:id/flow-assets`, `PATCH /flow-assets/:id`,
    `POST /projects/:id/reference-images`, `POST /projects/:id/uploads`,
    `POST /videos/:id/scene-images`, `POST /videos/:id/scene-videos`,
    `POST /videos/:id/upscale` (always 422).
  - The WebSocket is `ws://127.0.0.1:<port>/ws/extension`. It refuses any
    Origin except `chrome-extension://<id>`, and `SCENEWRIGHT_EXTENSION_ID`
    can pin one id.
- CLI: `scenewright queue status|pause [reason]|resume` is added to the
  existing `scenewright` CLI.

### Extension (`apps/extension`)

- MV3 extension built with Vite into `dist/` (IIFE background and content
  bundles, manifest, generated icon).
  - Permissions: `debugger`, `downloads`, `notifications` and `storage`.
  - Hosts: `https://flow.google.com/*` and `http://127.0.0.1/*`.
  - The content script runs in the isolated world on Flow only.
- `flow/labels.ts` holds every selector, looked up by role and label, for an
  English UI. Each entry is marked as seen in the spike or unverified.
  `flow/flow-page.ts` reads and operates the page. Result identity comes only
  from `/edit/<uuid>` links in document order, never from `document.images`.
- Click driver (`content/click-driver.ts`), step by step:
  1. Check the project tab and look for warnings.
  2. Close Flow Agent first.
  3. Clear a draft, then apply the settings and check each radio is selected:
     mode, frames or ingredients, aspect, x1, resolution, length and model.
  4. Attach ingredients or frames by title.
  5. Type the prompt.
  6. Get the server's decision on the submit intent.
  7. Click Generate once with a real click.
  8. Confirm Flow accepted the job (the prompt box clears).
  9. Find the new top card whose detail page shows the prompt.
  10. Download it through More options, Download and the size option, read
      the saved path from `chrome.downloads`, and report it.

  Reconcile looks only at cards that were not there before the click. Edit
  jobs open the parent's detail page and generate from there.
- Agent driver (`content/agent-driver.ts`), step by step:
  1. Open the panel and type the message.
  2. Get the send intent approved.
  3. Press a real Enter.
  4. Confirm the box cleared.
  5. Wait for the reply or for the result count to settle, with a timeout.
     An agent error reply pauses the queue.
  6. Close the panel so its chat text does not pollute detail reading.
  7. Read each new result's detail page (prompt verbatim, ingredient count,
     size, title).
  8. Report the observations, then download what the server verified.
- Background:
  - `cdp-input.ts` is the only file that calls `sendCommand`. It allows only
    `Input.dispatchMouseEvent` and `Input.dispatchKeyEvent`, attaches only to
    a `https://flow.google.com/` tab and detaches in `finally`. A Cancel on
    the infobar (`canceled_by_user`) becomes `DEBUGGER_CANCELED`, which fails
    the job with no retry.
  - The button position is computed after attach (`locate` round trip).
  - `human-mouse.ts` moves through 3 to 6 points on a slightly curved path,
    clicks a random off-center spot in the inner 60% of the button, and holds
    the button 60 to 160 ms.
  - On pause the badge turns red and a system notification tells the user to
    resume with `scenewright queue resume`.
- `tools/constraint-scanner.ts` checks the manifest, `src/` and `dist/`. It
  runs in the build (a violation fails the build) and in `pnpm test`.

## Decisions

- **The server owns the submit decision.** The intent is recorded and the
  credit ceiling checked on the server before the extension clicks. Both are
  durable and testable, and the extension cannot click without an approval.
  On server loss every pending approval resolves as "deny".
- **Reconcile uses media ids, then the prompt.** At intent time the extension
  records the ids of the visible result cards. Reconciliation opens only new
  cards and accepts the one whose detail page shows the job's prompt. This
  replaces Flow Kit's Chinese-UI `.batch-container` text match, which the new
  grid does not have.
- **A batch send intent marks every job.** Jobs in a sent batch can therefore
  never return to the queue, even after a crash.
- **CONTINUATION edits, uploads and every video job use the `click` driver.**
  Flow Agent is verified only for image generation (phase 03b, 03/12). Phase
  05 item 6, a paid Flow Agent video test, was not run.
- **Agent settings are a one-time manual step.** Agent settings and Memory
  are set by hand once per project. The message carries model, aspect and
  output count explicitly, and on 03/12 the agent followed the message over
  its defaults.
- **The credit cost must be known.** The settings panel seen in the spike
  shows no cost. A submit therefore needs a visible cost or a
  `credit_cost_estimates` entry, set with
  `PATCH /queue/config {"credit_cost_estimates": {"Nano Banana Pro": 0}}`.
  Otherwise the job fails with `CREDIT_COST_UNKNOWN` (no pause). The default
  ceiling is 50 credits per job.
- **Flow chooses titles, so duplicates are flagged.** Flow auto-titles
  results. When two entities' references share a title (case-insensitive),
  both are flagged `duplicate_title`, scenes that need them are skipped, and
  the user renames one in Flow and records the new title with
  `PATCH /flow-assets/:id`.
- **Failed batch preparation is not retried.** A batch that fails before the
  send (for example the wrong tab) fails its jobs; `POST /jobs/:id/retry`
  re-runs them on request. Results that Flow Agent missed or got wrong after
  a send are re-queued as `click` jobs automatically, as the plan requires.
- **Missing Flow tab.** Without a Flow tab the background holds the work and
  shows an "OPEN" badge. When the tab loads it delivers the work. The lease
  watchdog releases work that stays stuck.
- **Status names.** "PENDING" in the acceptance criteria maps to
  `provider_job.status = QUEUED` and `request.status = PENDING`.
- **Constraint scanner exception.** zod's bundled `new Function("")` probe is
  ignored in `dist/` only, because MV3's CSP blocks it. Sources still may not
  use `eval` or `new Function`.

## Verification

`pnpm install && pnpm -r build && pnpm test && pnpm lint && pnpm typecheck`
pass from the worktree root: shared 16 tests, extension 46, server 222.

| Acceptance check | Test |
|---|---|
| Disconnect mid-job, reconnect: reconciled, no second submit | server `queue-coordinator.test.ts` "reconciles a job after the extension disconnects mid-job" (also for batches); extension `click-driver.test.ts` "reconcile after a reconnect" |
| Simulated warning: whole queue paused, rest PENDING, only explicit resume | `queue-coordinator.test.ts` "pause on a Flow warning" (3 cases); extension tests report `warning` on unusual activity, captcha and agent error |
| Batch composer output | shared `agent-batch.test.ts`; server batch test checks the exact message lines |
| Verification finds a missing prompt and re-queues it as `click`; extras flagged | `queue-coordinator.test.ts` "sends one composed message, verifies results..." |
| ffprobe rejects a corrupt file and accepts a valid one | `media-validation.test.ts` (real ffmpeg-generated 360x640 clip, scrambled copy, garbage file) |
| Scanner passes on the extension and fails on a fixture per rule | `constraints.test.ts` (14 violating fixtures) |
| DOM drivers against fixtures modelled on the spike DOM | `click-driver.test.ts`, `agent-driver.test.ts` with `test/fake-flow.ts` (test-only) |

## Still needs a LIVE Flow run (by the user)

1. **Phase 03:** the `click` driver makes 3 images a few minutes apart with the
   debugging infobar showing, without any warning.
2. **Phase 03:** turn the extension off during a running job and on again.
   The job is reconciled in the real grid and not duplicated.
3. **Phase 03b:** a batch of 10 scene images for the sample project (2
   characters) is sent with one Enter. Verification passes 10/10, the files are
   in `output/`, and each scene has its media id.
4. **Phase 03b:** with a prompt deliberately left out of the batch, the missing
   image is re-made through the `click` driver.
5. **Phase 03b:** how Flow Agent reacts when one prompt in a batch is
   `UNSAFE_GENERATION`.
6. **Phase 04:** the 2-scene, 2-character sample project gets references and
   scene images with consistent characters. Also run one CONTINUATION edit and
   one upload.
7. **Phase 05:** both sample scenes get videos with the right length and size
   attached. Test i2v (Veo), Omni first+last chained with
   `transition_prompt`, and the reference and text modes. Confirm whether the
   ±0.25 s duration tolerance holds for Flow's output.
8. **Labels the spike did not observe**, all in `src/flow/labels.ts`:
   - frame slots "Start" and "End";
   - the asset picker heading and "Add to prompt";
   - "Clear prompt";
   - the upload menu item;
   - the video download option ("Original size");
   - result failure wording;
   - Flow Agent's completion and error wording;
   - any credit cost text;
   - the detail-page title element;
   - the composer and Generate button on the `/edit/<uuid>` page (used for
     CONTINUATION edits);
   - whether scripted presses work for the Download menu, the picker and the
     upload input. If not, switch those presses to the debugger click.
9. **Model picker labels** other than "Nano Banana 2.1" and "Omni 1.2 Flash",
   and the Veo duration options.
10. **The `captcha` warning pattern** also matches the word "reCAPTCHA". If
    Flow shows a permanent "protected by reCAPTCHA" footer, the queue will
    pause at once and the pattern must be narrowed.
11. **Extension loading:** load `apps/extension/dist` unpacked and confirm
    that Chrome accepts it, the badge and notification work, and the
    WebSocket reaches `127.0.0.1:8787`.

## Open questions

- Should the agent driver also be allowed for videos after the live test in
  item 7?
- Does the user want the unknown-cost block, or a default estimate per model
  once real costs are known?
