# Scenewright — Project workflow

**English** · [Tiếng Việt](project-workflow.vi.md)


This document describes **how Scenewright works end to end**: its components,
the flow for producing a film, the lifecycle of a job on Google Flow, the safety
principles, and the development workflow. Per-route details live in
[api-reference.md](api-reference.md),
[api-reference-flow.md](api-reference-flow.md) and
[api-reference-post-production.md](api-reference-post-production.md).
Agents changing the project, character, scene-image or video code: read
[generation-workflow.md](generation-workflow.md) first. AI tools and apps that call the
API: load [ai-api-guide.md](ai-api-guide.md).

## 1. Core idea

Scenewright turns a script into a short film using **Google Flow**
(`flow.google.com`), but **never calls Flow's private API**. Every image/video
generation happens in a **visible Flow tab**, driven by a Chrome extension that
acts like a real user: it fills in the prompt, attaches reference images, clicks
Generate, waits for the result, and downloads it.

Design rationale:

| Decision | Why |
|---|---|
| Go through the visible UI only | Keeps the user's account safe; no non-public endpoints |
| The server owns the queue; the extension only does the "hand work" | State is durable in SQLite; the extension can reload without losing work |
| Record a "submit intent" before every click | A job with an unknown outcome is **reconciled** against Flow, never resubmitted (avoids paying credits twice) |
| Pause the whole queue when Flow shows a warning | "Unusual activity", captchas, etc. can only be resumed by a human |
| No automatic retries | Retries cost credits; a human decides |
| Media is stored as local files | No expiring signed URLs, no need to "refresh" |

## 2. Components

```mermaid
flowchart LR
  subgraph User["User / AI agent"]
    Skills["skills/sw-*.md<br/>(step-by-step recipes)"]
    CLI["scenewright CLI"]
    Dash["Dashboard (React)<br/>/dashboard/"]
  end
  subgraph Server["apps/server (Fastify, 127.0.0.1:8787)"]
    API["HTTP API<br/>routes/"]
    Pipe["Pipelines<br/>(enqueue jobs)"]
    Queue["QueueCoordinator<br/>(dispatch)"]
    Post["Post-production<br/>ffmpeg · TTS · review · SEO"]
    DB[("SQLite<br/>~/.scenewright/scenewright.db")]
  end
  subgraph Chrome["Chrome"]
    Ext["apps/extension<br/>(MV3)"]
    Flow["flow.google.com tab"]
  end
  Files[("~/.scenewright/output/<br/>images · clips · films")]

  Skills -->|curl| API
  CLI --> API
  Dash --> API
  API --> Pipe --> DB
  Queue <--> DB
  Queue <-->|WebSocket /ws/extension| Ext
  Ext -->|"DOM + real clicks"| Flow
  Ext -->|chrome.downloads| Files
  Post --> Files
  API --> Post
```

| Component | Directory | Role |
|---|---|---|
| Server | [`apps/server`](../apps/server) | HTTP API, SQLite, job-enqueuing pipelines, queue coordinator, post-production, `scenewright` CLI |
| Extension | [`apps/extension`](../apps/extension) | Service worker holds the WebSocket to the server; content scripts drive the Flow page (click driver, agent, collect, character, project) |
| Dashboard | [`apps/dashboard`](../apps/dashboard) | React UI: projects, queue, gallery, review board, settings. Served by the server at `/dashboard/` |
| Shared | [`packages/shared`](../packages/shared) | Shared zod schemas: entities, scenes, jobs, WebSocket protocol, self-check |
| Skills | [`skills/`](../skills) | Recipes for AI agents and users; each skill calls the server API. Index: [`skills/README.md`](../skills/README.md) |

## 3. Producing a film

Each step maps to a skill (`/sw-...`) and a group of routes.

```mermaid
flowchart TD
  A["0. Setup: server, extension, pairing"] --> B["1. Research & scriptwriting"]
  B --> C["2. Create project + entities + video + scenes"]
  C --> D["3. Link / create Flow project"]
  D --> E["4. Entity reference images"]
  E --> F["5. Flow character - optional"]
  F --> G["6. Per-scene images"]
  G --> H["7. Per-scene videos"]
  H --> I["8. AI review & fix weak scenes"]
  I -->|weak scene| H
  I --> J["9. TTS narration + text overlays"]
  J --> K["10. Assemble final film"]
  K --> L["11. Thumbnail, branding, SEO"]
  L --> M["User uploads to YouTube Studio manually"]
```

| # | Step | Skill | Main routes |
|---|---|---|---|
| 0 | Start the server, open Chrome with the extension (it pairs itself) | `sw-doctor` | `GET /queue`, `scenewright selfcheck` |
| 1 | Fact-check, write the script | `sw-research`, `sw-scriptwriter` | — |
| 2 | Create the project (with entities), video, scenes; set the active project | `sw-create-project` | `POST /projects`, `POST /projects/:id/videos`, `POST /videos/:id/scenes`, `PUT /active-project` |
| 3 | Link a Flow project (create it by hand then `PUT`, or let the extension create it via `POST`) | `sw-create-project` | `PUT` / `POST /projects/:id/flow-project` |
| 4 | Generate reference images for characters/locations/props | `sw-gen-refs` | `POST /projects/:id/reference-images` |
| 5 | Create Flow characters (appearance + voice) from your portrait and body pictures, reference images or a prompt | — | `POST /projects/:id/flow-characters` |
| 6 | Generate scene images in "waves" (parent scenes first, `CONTINUATION` after) | `sw-gen-images` | `POST /videos/:id/scene-images` |
| 7 | Generate a video for each scene (or chain them) | `sw-gen-videos`, `sw-gen-chain-videos` | `POST /videos/:id/scene-videos` |
| 8 | Score clips, fix prompts, requeue weak scenes | `sw-review-video`, `sw-review-board` | `POST /videos/:id/review`, `PATCH /scenes/:id`, `POST .../scene-videos` with `force` |
| 9 | Write and voice the narration; extract text overlays | `sw-gen-tts-template`, `sw-gen-narrator`, `sw-gen-text-overlays` | `POST /tts/templates`, `POST /videos/:id/narrate`, `PUT /videos/:id/text-overlays` |
| 10 | Assemble the film: cut to narration, mix audio, overlays, crossfades, background music | `sw-concat-fit-narrator`, `sw-concat` | `POST /videos/:id/film` |
| 11 | Thumbnail, channel logo, SEO metadata | `sw-thumbnail`, `sw-brand-logo`, `sw-youtube-seo` | `POST /projects/:id/thumbnail-jobs`, `POST /thumbnails/compose`, `POST /brand/video`, `POST /videos/:id/seo` |

`sw-pipeline` detects the project's state and runs the remaining steps, one gate at a time.

**Your own pictures instead of prompts.** Steps 4, 5 and 6 can start from images you already have.
In the dashboard, each entity card (project → *Entities*) has **Upload image** (the picture becomes
its reference image) and, for characters and creatures without a Flow character, **Create character
from images**: pick a portrait (required) and a body picture (optional); the extension uploads the
portrait with **Upload** on Flow's new-character page and the body picture into its **Body** slot,
then names the character and gives it its voice, no prompt needed (`POST /projects/:id/files`, then
`POST /projects/:id/flow-characters` with `portrait_path` / `body_path`). Without a body picture,
**let Flow draw the body** shows the body prompt made from the entity's look, ready to edit; Flow's
"Create body" then draws from it (`views: ["body"]`, `body_prompt`). The scene sheet (project →
*Pipeline* → a scene) has **Upload scene image**: the picture becomes the scene image, so its
`first_frame` video starts from it (`POST /projects/:id/uploads/file`).

**Choosing a voice.** Character and creature cards also have **Choose voice**: Flow's voices,
filtered by gender, each with Flow's own sample to play; type a line the character says (any
language) and **Hear … say this line** has Flow speak it in that voice through the extension
(a `voice` job, nothing saved in Flow); **Use …** saves it as the entity's `flow_voice` and
`voice_style` (`GET /flow-voices`, `POST /projects/:id/flow-voices/preview`, `PATCH /entities/:id`).
A character that already has a Flow character keeps its old voice until it is made again.

**Dialogue vs narration.** Only Flow lip-syncs: a character seen speaking on screen gets its line
from the video model, so write it as `@Name says: ...` and generate with `Omni 1.2 Flash`, which
speaks in the character's `flow_voice` (Veo 3.1 - Lite does not keep the voice). Narration made with
OmniVoice or another TTS is mixed in after the video and cannot match a moving mouth: use it on
B-roll, action and closed-mouth shots. Give dialogue scenes no `narrator_text`, so the film keeps
their full length and their own sound (details in `skills/sw-gen-videos.md`).

### 3.1 Dependency rules between steps

- **Scene images** for `ROOT`/`INSERT` need reference images (or a Flow character)
  for the entities in `character_names`; `CONTINUATION` needs the parent scene's
  image **already on Flow**.
- **Videos** with `first_frame` need the scene image (generated or uploaded); `first_last`/`chain` also
  need the next scene's image.
- **The final film** needs a local clip for **every** scene in the chosen orientation.
- Flow repeats asset titles (a redone image keeps its prompt's title). The extension picks an image
  Scenewright recorded by its picture, so that is fine. Only an image without a media id that shares
  a title needs a rename in Flow, then `PATCH /flow-assets/:id`. A chain scene whose start and end
  images are an image and its edit works: the driver selects each version before attaching it.
- Pipelines do not error on unmet prerequisites: they return that scene/entity in
  `skipped[]` with a `reason`. Always read `skipped`.

### 3.2 Choosing a driver

| Driver | When | How it runs |
|---|---|---|
| `agent` (default for images) | Many independent images | One Flow Agent message for up to `batch_size` (≤ 10) images, then results are checked according to `verification` |
| `click` | Videos, image edits, uploads, characters, or when the Agent gets it wrong | The extension fills the composer and clicks the real Generate button for each job |

Jobs in a batch that the Flow Agent skips or gets wrong are marked failed and a
`click` copy is created automatically.

## 4. Job lifecycle

Protocol definition: [`packages/shared/src/flow-job.ts`](../packages/shared/src/flow-job.ts);
dispatch: [`apps/server/src/queue/coordinator.ts`](../apps/server/src/queue/coordinator.ts).

### 4.1 States

```mermaid
stateDiagram-v2
  [*] --> QUEUED: pipeline creates job
  QUEUED --> CLAIMED: coordinator assigns to extension
  CLAIMED --> RUNNING: extension starts
  RUNNING --> SUCCEEDED: download done (job.downloaded)
  RUNNING --> FAILED: job.failed / timeout
  QUEUED --> CANCELLED: POST /jobs/:id/cancel
  RUNNING --> CANCELLED: stop waiting for a rendering job
  FAILED --> QUEUED: reconcile (submitted) — find it again on Flow
  FAILED --> [*]: retry creates a new job (retry_of)
```

### 4.2 A `click` job over the WebSocket

```mermaid
sequenceDiagram
  participant S as Server (coordinator)
  participant E as Extension
  participant F as Flow tab
  S->>E: job.assign (spec: prompt, model, ingredients, video...)
  E->>F: prepare: model, aspect ratio, attachments, fill prompt
  E->>S: job.submit_intent (displayed price, existing media)
  Note over S: record submit_intent_at, check credit cap
  S->>E: job.submit_decision {allowed}
  E->>F: real click on Generate
  E->>S: job.submitted {accepted}
  alt handoff (max_in_flight > 1, kind image/i2v/r2v/t2v)
    Note over S,E: tab released immediately, job goes in_flight
    S->>E: jobs.collect (periodically, ~15 s)
    E->>F: scan the grid, match results by prompt
  else sequential run
    E->>F: watch for the new result card
  end
  E->>S: job.status {percent}
  E->>F: download menu (chrome.downloads)
  E->>S: job.downloaded {media, file_path}
  Note over S: move file into output, update scene/entity
```

Main steps:

1. **Dispatch.** The coordinator hands out only **one unit of work** at a time: one
   click job, one Agent batch, or one collect pass. Between two submits there is a
   random pause of `[min_delay_s, max_delay_s]`.
2. **Submit intent.** Right before the click, the extension sends `job.submit_intent`.
   The server records `submit_intent_at` and checks `max_credits_per_job`/`max_credits_per_batch`
   (using the price Flow displays, or `credit_cost_estimates`; an unknown price is rejected).
3. **Pipelining.** With `max_in_flight` > 1, `image`/`i2v`/`r2v`/`t2v` jobs
   release the tab as soon as Flow accepts the command; up to `max_in_flight` jobs
   from the same project render in parallel. **Collect** passes scan the grid, match
   new results to pending jobs by prompt (results may finish out of submission
   order), and download them. Every other kind of work runs alone once nothing is
   rendering.
4. **Download.** The extension uses Flow's download menu and `chrome.downloads`; it
   only reports files inside `download_roots`. The server moves the file into the
   project's output directory and updates the corresponding media slot
   (`*_url`, `*_media_id`, `*_status`).

### 4.3 When something goes wrong

| Situation | What the system does | What the user does |
|---|---|---|
| Flow tab closed/reloaded/navigated away | The extension sends `work.lost`. Work without a submit intent goes back to the queue; work with one can only be **reconciled** | Reopen the project tab |
| Extension disconnects mid-job | The lease expires; submitted jobs are reassigned as `job.reconcile` | Nothing |
| The extension holds a job but its run never reports anything (no Flow tab took it) | After the driver timeout plus 5 minutes the job is released. The extension recovers it on its own first: it reloads the Flow tab right away, again twice when no tab has taken the work 45 s later, and then opens a fresh tab for the project. An unsubmitted job that stalls on its 3rd claim fails with `TIMEOUT` | Nothing while it recovers. Only if its badge says it could not reach a Flow tab: reload the project tab (signed in), then `POST /jobs/:id/retry` |
| Work is waiting for a Flow tab | The extension reports why (`work.waiting`): the server logs it and shows `waiting for the Flow tab: <reason>` in the job's `progress_message` (no tab for the project, tab still loading, no content script, or a watchdog step) | Read `GET /jobs/:id`; act only on `no Flow tab shows …` (open the project) or `recovery exhausted` (reload the tab). Reasons: [ai-api-guide.md](ai-api-guide.md#4-what-the-server-and-extension-do-for-you) |
| Flow shows "unusual activity", a captcha, an extension warning, or an Agent error | Sends `warning` → **the whole queue pauses** (`pause.reason`) | Resolve it on Flow, then `POST /queue/resume {"confirm": true}` |
| Job fails | Marked `FAILED` with an `error_code`. **No automatic retry** | `POST /jobs/:id/retry` or `/reconcile` |
| A new extension build is on disk | When the queue is idle, the server sends `extension.reload` | — |

Diagnostics: `/sw-doctor`, `scenewright selfcheck` (checks every Flow control by
reading the DOM, without clicking), and the [job error code table](api-reference-post-production.md#17-job-error-codes).

## 5. Local security

- The server listens only on `127.0.0.1` and rejects unknown `Host` headers (DNS rebinding protection).
- Browser write requests must be same-origin (the dashboard) or from an explicitly enabled origin.
- Only a Chrome extension can open the queue WebSocket and submit self-check results, one
  extension at a time. It pairs itself on connect; a second one is refused and reported as
  `extension_conflict` in `GET /queue`. To pin one id and refuse all others, use
  `scenewright pair-extension <id>` or `SCENEWRIGHT_EXTENSION_ID=<id>`.
- A publishing `output_path` must be inside the output directory and must not start with `-`.

## 6. Data and directories

| Path | Contents | Environment variable |
|---|---|---|
| `~/.scenewright/` | Root of user data | `SCENEWRIGHT_HOME` |
| `~/.scenewright/scenewright.db` | SQLite (migrations in [`apps/server/src/db/migrations`](../apps/server/src/db/migrations)) | `SCENEWRIGHT_DB` |
| `~/.scenewright/output/<slug>_<id8>/` | Images, clips, narration, final film, `youtube_seo.json`. Scene files are named `scene_NNN_<id>.<ext>` | `SCENEWRIGHT_OUTPUT_DIR` |
| `~/.scenewright/tts-templates/` | Voice templates | — |
| `~/.scenewright/youtube/channels/<channel>/` | Icon, intro/outro, `channel_rules.json` | — |
| `~/.scenewright/backups/` | Backups | — |

Other variables: `SCENEWRIGHT_PORT`, `LOG_LEVEL`, `FFMPEG_BIN`, `FFPROBE_BIN`,
`TTS_PYTHON_BIN`, `TTS_MODEL`, `TTS_DEVICE`, `TTS_SAMPLE_RATE`, `WHISPER_MODEL`,
`REVIEW_CLI_TIMEOUT_S`, `REVIEW_FPS_LIGHT`, `REVIEW_FPS_DEEP`,
`SCENEWRIGHT_DASHBOARD_DIR`, `SCENEWRIGHT_DASHBOARD_DEV`,
`SCENEWRIGHT_DASHBOARD_ORIGINS`, `SCENEWRIGHT_EXTENSION_ID`,
`SCENEWRIGHT_EXTENSION_DIST`. Source: [`apps/server/src/config/paths.ts`](../apps/server/src/config/paths.ts)
and wherever each variable is read in `apps/server/src`.

## 7. Development workflow

### 7.1 Commands

pnpm monorepo (Node ≥ 22). Root commands in [`package.json`](../package.json):

```bash
pnpm install
pnpm build        # build every package (shared first)
pnpm test         # full vitest run
pnpm lint
pnpm typecheck
```

Per app:

```bash
pnpm --filter @scenewright/server build && pnpm --filter @scenewright/server start   # server :8787
pnpm --filter @scenewright/extension build      # outputs apps/extension/dist, with constraint scan
pnpm --filter @scenewright/dashboard build      # outputs apps/dashboard/dist, served by the server at /dashboard/
SCENEWRIGHT_DASHBOARD_DEV=1 pnpm --filter @scenewright/server start   # allow the Vite dev server on :5173
pnpm --filter @scenewright/dashboard dev
```

Loading the extension: `chrome://extensions` → enable Developer mode → *Load unpacked* →
select `apps/extension/dist`. The extension pairs itself when it connects.

### 7.2 Conventions

- **Branches:** work on feature branches cut from `develop`; open PRs into `develop`;
  `main` is the release branch.
- **Commits:** Conventional Commits (`feat:`, `fix:`, `docs:`...); do not mention
  plan/phase IDs in code or commits.
- **Plans:** large work gets a plan in `plans/<YYMMDD-HHMM>-<slug>/` (`plan.md` +
  phase files); reports go in `plans/reports/`, journals in `plans/journals/`.
  `plans/` is git-ignored: plans stay on the maintainer's machine.
- **Shared contracts:** change the schema in `packages/shared` first, then the server
  and extension. To add a route: create a file in `apps/server/src/routes/` and add
  one line to `routes/index.ts`.
- **Skills:** [`apps/server/test/skills.test.ts`](../apps/server/test/skills.test.ts)
  checks that every route a skill mentions is registered by the server — update the
  skill when you change a route.
- **Live runs:** changes to an extension driver need a live run on Flow, with the log
  saved locally to `plans/reports/`, before they count as done.

### 7.3 Testing

| Scope | Location |
|---|---|
| Server (routes, coordinator, pipelines, post-production) | `apps/server/test/` |
| Extension (drivers, Flow DOM with happy-dom) | `apps/extension/test/` |
| Dashboard | `apps/dashboard/test/` |
| Shared schemas | `packages/shared/test/` |

Run narrow tests first (`pnpm --filter <package> test`), then `pnpm test` when a
shared contract changes.

## 8. Deliberately out of scope

- Calling Flow directly, or "refreshing" media URLs.
- Video upscaling (not available in the Flow UI → `422`).
- Music generation and YouTube upload: the film takes an existing music file; the
  user uploads the film, SEO, and thumbnail in YouTube Studio themselves.
- Automatic retries or automatic resume after a warning.
