<div align="center">

**English** · [Tiếng Việt](README.vi.md)


# 🎬 Scenewright

**Turn scripts into short films with Google Flow — automated, yet working like a real person at the keyboard.**

A local server manages projects and the queue · A Chrome extension drives the open Flow tab ·
Post-production (narration, subtitles, editing) and YouTube publishing prep

`Node ≥ 22` · `pnpm` · `TypeScript` · `Fastify` · `SQLite` · `React` · `Chrome MV3`

</div>

---

## What is Scenewright?

Scenewright is a toolkit that runs **on your own machine** to produce short films
(documentaries, storytelling, history...) with the image and video models of
[Google Flow](https://flow.google.com):

1. You (or an AI agent) describe the **project → characters/settings → video → scenes**.
2. The server puts the image and video generation tasks into a **queue**.
3. The **Chrome extension** carries out each task in the **visible Flow tab** —
   filling in the prompt, attaching reference images, clicking Generate, downloading
   the result — exactly as a user would.
4. The server **assembles the final film**: cutting to the narration, mixing audio,
   on-screen text, subtitles, background music; then it creates the thumbnail and SEO metadata.

> **Golden rule:** Scenewright never calls Flow's private API. Every generation
> goes through the visible interface, with random pauses and a credit cap, and
> **everything stops** when Flow shows a warning, until you yourself let it continue.

## Features

| | |
|---|---|
| 🧑‍🎨 **Character consistency** | Reference images for each entity and Flow characters (appearance + voice) are attached to every scene; a Flow character can be made from your own portrait and body picture, no prompt needed |
| 🖼️ **Scene images** | Flow Agent (up to 10 images per message) or one click per job; `CONTINUATION` scenes are edits of the previous scene's image |
| 🎥 **Scene videos** | Veo 3.1 Lite and Omni 1.2 Flash: first frame, first + last frame (seamless chaining), reference, text only |
| ⚡ **Pipelined** | Up to 4 renders in flight on Flow at once, still only one click at a time |
| 🛡️ **Credit safety** | A "submit intent" is recorded before every click; unclear outcomes are reconciled, never resubmitted |
| 🔍 **AI review** | Scores each clip on 6 criteria through the `claude` / `agy` / `codex` CLI, or by hand |
| 🎙️ **Post-production** | TTS narration (OmniVoice), text overlays, SRT/VTT subtitles, crossfades, background music |
| 📺 **Publishing** | 1280×720 thumbnail, channel intro/outro/logo, title + description + tags within YouTube limits |
| 📊 **Dashboard** | Track projects, the queue, the gallery and the review board at `http://127.0.0.1:8787/dashboard/`; upload your own images for characters and scenes |
| 🤖 **AI-agent friendly** | 38 `sw-*` skills in [`skills/`](skills/README.md) are step-by-step API call recipes |

## Architecture

```mermaid
flowchart LR
  A["You / AI agent<br/>skills · CLI · dashboard"] -->|HTTP| S["Server<br/>127.0.0.1:8787"]
  S <--> D[("SQLite")]
  S <-->|WebSocket| E["Chrome extension"]
  E -->|real clicks| F["Google Flow tab"]
  E -->|downloads| O[("~/.scenewright/output")]
  S -->|ffmpeg · TTS| O
```

| Directory | Contents |
|---|---|
| [`apps/server`](apps/server) | Fastify API, SQLite, pipeline, queue coordination, post-production, `scenewright` CLI |
| [`apps/extension`](apps/extension) | Chrome MV3 extension that drives the Flow page |
| [`apps/dashboard`](apps/dashboard) | React UI (Vite, Tailwind) |
| [`packages/shared`](packages/shared) | Shared zod schemas: data, jobs, WebSocket protocol |
| [`skills`](skills) | `sw-*` skills for AI agents and users |
| [`docs`](docs) | API and workflow documentation |

## Quick start

### Requirements

- Node.js ≥ 22 and pnpm
- Google Chrome ≥ 120, a Google Flow account
- `ffmpeg` / `ffprobe` (film assembly) — optional: Python + OmniVoice (TTS), the `claude`/`codex`/`agy` CLI (review, SEO)

### 1. Install and build

```bash
pnpm install
pnpm build
```

### 2. Run the server

```bash
pnpm --filter @scenewright/server start
curl http://127.0.0.1:8787/health
# {"status":"ok","service":"scenewright-server"}
```

### 3. Load the extension

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked** → select `apps/extension/dist`.

The extension pairs itself when it connects. Keep only one Scenewright extension
on: a second one is refused, its badge shows `2X`, and the dashboard asks you to
turn one off. To pin one id and refuse every other extension, run
`node apps/server/dist/cli.js pair-extension <extension-id>`.

### 4. Create your first film

```bash
API=http://127.0.0.1:8787

# Project with a character
PID=$(curl -s -X POST $API/projects -H 'Content-Type: application/json' -d '{
  "name": "Bach Dang 938", "language": "vi",
  "entities": [{ "name": "Ngo Quyen", "entity_type": "character", "description": "General, 40, leather armor" }]
}' | jq -r .id)

# Let the extension create the Flow project and link it (or PUT the uuid of a project you created yourself)
curl -s -X POST $API/projects/$PID/flow-project -H 'Content-Type: application/json' -d '{}'

# A video + one scene
VID=$(curl -s -X POST $API/projects/$PID/videos -H 'Content-Type: application/json' \
  -d '{"title":"Episode 1","orientation":"VERTICAL"}' | jq -r .id)
curl -s -X POST $API/videos/$VID/scenes -H 'Content-Type: application/json' \
  -d '{"prompt":"Ngo Quyen on a rock above a misty river at dawn","character_names":["Ngo Quyen"]}'

# Queue: reference images → scene images → scene videos
curl -s -X POST $API/projects/$PID/reference-images -H 'Content-Type: application/json' -d '{}'
curl -s -X POST $API/videos/$VID/scene-images -H 'Content-Type: application/json' -d '{"orientation":"VERTICAL"}'
curl -s -X POST $API/videos/$VID/scene-videos -H 'Content-Type: application/json' -d '{"orientation":"VERTICAL","duration_s":8}'

# Monitor
curl -s $API/queue | jq '{extension_connected, pause, in_flight, counts}'
```

Each step only produces results once the previous step has finished — check the
`skipped[]` field in the response. For AI agents, run `/sw-pipeline` to go through every step automatically.

## Documentation

| Document | For |
|---|---|
| [docs/project-workflow.md](docs/project-workflow.md) | Understanding the system: components, film production flow, job lifecycle, troubleshooting, development process |
| [docs/api-reference.md](docs/api-reference.md) | API part 1: conventions, projects, entities, videos, scenes, models |
| [docs/api-reference-flow.md](docs/api-reference-flow.md) | API part 2: Flow project, pipelines, characters, voices, queue, self-check |
| [docs/api-reference-post-production.md](docs/api-reference-post-production.md) | API part 3: post-production, review, publishing, dashboard, WebSocket, job error codes |
| [skills/README.md](skills/README.md) | Catalog of `sw-*` skills by production stage |

## Common commands

| Command | Purpose |
|---|---|
| `pnpm build` · `pnpm test` · `pnpm lint` · `pnpm typecheck` | Build / test the whole monorepo |
| `scenewright queue status` | Queue status |
| `scenewright queue pause [reason]` · `scenewright queue resume` | Pause / resume (user only) |
| `scenewright selfcheck [--project <id>] [--json]` | Check that the extension finds every Flow control (no clicks) |
| `scenewright pair-extension [<id>]` | Pin the server to one extension, or show the pinned one |

`scenewright` is `apps/server/dist/cli.js` (use `pnpm link` or call it with `node`).

## Configuration

User data lives outside the repo, in `~/.scenewright/` (database, media,
voice templates, YouTube channel assets). Main environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `SCENEWRIGHT_PORT` | `8787` | Server port |
| `SCENEWRIGHT_HOME` | `~/.scenewright` | Data directory |
| `SCENEWRIGHT_DB` | `<home>/scenewright.db` | SQLite file |
| `SCENEWRIGHT_OUTPUT_DIR` | `<home>/output` | Project media |
| `SCENEWRIGHT_EXTENSION_ID` | — | Pin the extension without the CLI |
| `FFMPEG_BIN`, `FFPROBE_BIN` | `ffmpeg`, `ffprobe` | Film assembly tools |

Full list: [docs/project-workflow.md §6](docs/project-workflow.md#6-data-and-directories).
The queue (pauses, credit cap, number of parallel renders...) is configured through
`PATCH /queue/config`.

## Contributing

- Branch features off `develop` and open PRs into `develop`; commits follow Conventional Commits.
- Change data contracts in `packages/shared` first, then the server and the extension.
- When you change a route, update the related skills — `apps/server/test/skills.test.ts` fails if a skill mentions a route that does not exist.
- Run `pnpm test && pnpm lint && pnpm typecheck` before opening a PR.

## License

Scenewright is released under the [MIT License](LICENSE).

---

<details>
<summary><b>🤖 For AI agents</b> — machine-readable summary</summary>

```yaml
project: scenewright
purpose: Produce short films with Google Flow by driving its visible web UI through a Chrome extension; never call Flow directly.
runtime: local only; server binds 127.0.0.1:8787 (SCENEWRIGHT_PORT)
monorepo: pnpm workspaces, Node >= 22, TypeScript, ESM
packages:
  apps/server: Fastify HTTP API + SQLite + job queue coordinator + ffmpeg/TTS post-production + CLI (dist/cli.js)
  apps/extension: Chrome MV3; WebSocket /ws/extension to the server; drives flow.google.com
  apps/dashboard: React UI served at /dashboard/
  packages/shared: zod schemas = source of truth for request/response and the WebSocket protocol
  skills: sw-*.md step-by-step recipes calling the HTTP API
source_of_truth:
  routes: apps/server/src/routes/index.ts
  schemas: packages/shared/src/
  queue_protocol: packages/shared/src/flow-job.ts
docs:
  workflow: docs/project-workflow.md
  api_core: docs/api-reference.md
  api_flow: docs/api-reference-flow.md
  api_post_production: docs/api-reference-post-production.md
  skills_index: skills/README.md
api_conventions:
  format: JSON; strict bodies reject unknown fields (400)
  errors: '{"error": string, "details"?: any}'
  generation_routes: return 202 with {queued: QueueJob[], skipped: [{id, reason}]}; always inspect skipped
  progress: GET /queue, GET /jobs?project_id=, scene/entity *_status fields
rules_for_agents:
  - Never resume the queue on your own after a Flow warning; POST /queue/resume needs {"confirm": true} and a human decision.
  - The queue never auto-retries; retry (POST /jobs/:id/retry) or reconcile (POST /jobs/:id/reconcile) only when the user wants it.
  - Set credit_cost_estimates for every model label in use, or submits are refused.
  - Flow asset titles must be unique; fix duplicates with PATCH /flow-assets/:id after renaming in Flow.
  - Video durations: "Veo 3.1 - Lite" only 8s; "Omni 1.2 Flash" 3-15s.
  - Media fields (*_url) are local file paths under SCENEWRIGHT_OUTPUT_DIR.
dev_commands: [pnpm install, pnpm build, pnpm test, pnpm lint, pnpm typecheck]
branching: feature branches from develop; main is the release branch; conventional commits
```

</details>
