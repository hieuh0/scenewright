# Phase 08 report (part): dashboard, review board, statusline

Date: 2026-12-04 (Asia/Saigon). Branch: `feat/dashboard`, with `main` merged in
after the job queue branch landed. Status: done. Skills (`sw-*`), `sw-doctor`
and the selector self-check are other parts of phase 08 and are not in this
branch.

## What was built

### Dashboard (`apps/dashboard`)

React 19, Vite 8, Tailwind 4 and the vendored shadcn components that Flow Kit
used (radix-ui). `build` is `vite build`. Vitest runs under happy-dom. The app
is served by the server at `/dashboard/`. In dev it runs on
`http://127.0.0.1:5173/dashboard/` (`pnpm --filter @scenewright/dashboard dev`)
and calls the API at `http://127.0.0.1:8787` (`VITE_API_BASE` overrides that).

| Page | Built from | Notes |
|---|---|---|
| Dashboard | `DashboardPage` | KPIs (scenes in flight, jobs done today, failed in 24 h, active projects), throughput per video, failed jobs under "Needs attention", queue summary. The paused banner sits on top. |
| Projects, project detail | `ProjectsPage`, `ProjectDetailPage` | The fields are editable as before, and entity descriptions too. The Characters tab is now Entities. New: "Set as active project" (`PUT /active-project`), and a review link per video. |
| Pipeline | `PipelineView`, `StageNode`, `SceneCard`, `SceneDetailSheet` | Shows the video's orientation (from the video's setting, else the first filled slot, as on the server) instead of Flow Kit's "vertical unless pending". The sheet has Output and Stage log tabs, plus "Open in review board". |
| Review board | `tools/review_board.html` and `review_server.py` | Merged into the dashboard as a page. Details are in the next section. |
| Queue | `LogsPage` / `LogViewer` | Replaced by the job queue: paused banner, user Pause, status and counts, extension link, active work, next dispatch, and a job log with search, kind and severity filters and a frozen tail. Retry is offered on failed or cancelled jobs, Cancel on queued ones. |
| Gallery | `GalleryPage`, `VideoGallery`, `VideoPlayer` | Takes orientation into account (9:16 or 16:9 tiles and the right clip). |
| Settings | `SettingsPage` | Language, plus the CLI roles from `/cli-providers/*` (provider, model from the catalog or custom, effort; `manual` disables model and effort). |

The layout shell keeps the breadcrumbs, the clock, the language selector and the
live/offline pill (driven by `/health` now). The sidebar shows the active
project, the extension link, server reachability and a red "QUEUE PAUSED"
link while the queue is paused.

i18n: the system is unchanged (`t()`, English fallback, choice saved in
localStorage). English and Vietnamese are complete. Turkish, Hindi,
Indonesian, Chinese, Korean and Japanese keep every Flow Kit translation whose
English text did not change (about 210 strings each). New strings fall back
to English in those languages.

### Review board

The page picks the video from `?video=`, otherwise from the active project, the
way `/fk-review-board` did. Project and video selectors are also on the page.

- **Same behaviour as the HTML board**:
  - Chain layout: multi-scene chains in rows, single scenes in a 4-column grid,
    curved arrows between them.
  - Pan with drag, zoom toward the cursor with the wheel, plus zoom buttons,
    Fit and 1:1.
  - Keys: ←/→, space, 1/2/3 (good, redo, skip) and +/-.
  - Toggling ratings, notes, "Mark done" history and the stats badges.
  - The summary dialog with Export JSON and Copy to clipboard.
- **New**: the AI review (`POST /scenes/:id/review`, light or deep) runs from
  the scene panel. Its scored answer is saved with the feedback, so the
  verdict shows on the board and on the pipeline cards after a reload.
- **Storage**: the HTML board wrote `tools/review_feedback.json`. The new
  `GET/PUT /videos/:id/review-feedback` stores feedback per video in `app_state`
  (key `review_feedback:<video_id>`), so skills read what the dashboard writes.
  The PUT is validated: scene ids must belong to the video, ratings are
  `good|redo|skip`, at most 500 scenes and 100 history rounds, and
  `ai_review` must match the shared `SceneReviewSchema`. The GET drops deleted
  scenes. Saves are debounced by 400 ms and flushed when you leave the page.
- **Clips**: Flow Kit served `review_full/` or `raw/` files. The board now uses
  the scene's upscale or video. A local file goes through
  `/local-media/scenes/:id/<orientation>/clip`, which reuses the
  post-production `sceneClipPath` (stored slot, then the canonical `4k/` and
  `scenes/` files).

### Server additions (new files plus 2 lines in `routes/index.ts`)

`apps/server/src/dashboard/` is registered as one `dashboardRoutes` module.

- `cors.ts`: an `onRequest` hook that allows `http://127.0.0.1:5173` and
  `http://localhost:5173`, or the list in `SCENEWRIGHT_DASHBOARD_ORIGINS`. It
  answers preflights with 204. Other origins get no CORS headers. The
  extension's WebSocket origin check is unaffected.
- `dashboard-static.ts`: serves `apps/dashboard/dist` (or
  `SCENEWRIGHT_DASHBOARD_DIR`) at `/dashboard/`.
  - Unknown routes fall back to `index.html`.
  - Paths that escape the directory return 404.
  - Hashed assets are cached as immutable.
  - If the dashboard is not built, it returns 404 with the build command.
- `local-media.ts`: streams local files that the database points to, with
  single-range support for video seeking.
  - Routes: `/local-media/scenes/:id/:orientation/:slot` (slot is `image`,
    `video`, `upscale` or `clip`), `/local-media/entities/:id` and
    `/local-media/videos/:id/:orientation`.
  - Only media extensions are served (other types get 415), and remote URLs
    get 404. The dashboard loads remote URLs directly.
- `review-feedback.ts`: described in the previous section.

### Statusline (`apps/server/src/statusline/statusline.ts`)

This ports `scripts/statusline.sh` to TypeScript, so it no longer needs `jq` or
`curl`. Configure it in `.claude/settings.local.json`:

```json
{ "statusLine": { "type": "command", "command": "node <repo>/apps/server/dist/statusline/statusline.js" } }
```

Output: `Opus ctx:14% rl:18%/5h 67%/7d | SW: ext:ok Operation Hormu H 40sc img:40 vid:38 Q:3→1 ✗1 ⏸ PAUSED (unusual_activity: …)`.

- It reads `/health`, `/active-project` and `/queue` in parallel, then the
  active video and its scenes, with an 800 ms timeout on each request.
  `SCENEWRIGHT_URL` or `SCENEWRIGHT_PORT` sets the server.
- Server down: it prints `SW: down` (plus the Claude part), writes nothing to
  stderr and exits 0.

## Queue endpoints used

The queue branch was merged into `main` while this work was in progress. The
client was aligned to its real routes and to the shared schemas
(`QueuePauseSchema`, `QueueConfigSchema`, `QueueJobSchema`). The guesswork
that treated a 404 as "queue unavailable" was removed. All queue calls are in
`apps/dashboard/src/api/queue.ts`.

| Call | Use |
|---|---|
| `GET /queue` | pause (reason, detail, job or batch, time), extension link, active work, next dispatch, counts per status. Validated against a local `QueueStatusSchema` that mirrors the server's `QueueStatus` interface, which is not in `packages/shared`. |
| `GET /jobs?limit=500` | The job log and the KPIs. |
| `POST /queue/resume` with `{ "confirm": true }` | Only from the Resume button. |
| `POST /queue/pause` | The user's Pause button. |
| `POST /jobs/:id/cancel`, `POST /jobs/:id/retry` (`driver: click`) | Row actions. |

Not used: `GET/PATCH /queue/config`, `GET /batches[/:id]` and `GET /jobs/:id`.
A config editor and a batch view would be follow-ups.

## Dropped, and why

- **WebSocket event stream** (`/ws/dashboard`), the "Event stream" card and the
  worker slots. The server has no dashboard push channel; its only socket is
  for the extension, and it refuses web origins. The dashboard polls instead:
  queue every 5 s, pipeline every 10 s, dashboard every 15 s, health every
  10 s. The queue summary card replaces the event stream.
- **Guide page.** It documented Flow Kit's token capture, reCAPTCHA relay,
  port 8100 and RPC errors, all of which were removed. Setup and diagnosis
  belong to `sw-doctor` and the skills.
- **Flow Kit requests** (`/api/requests`), the scene sheet's "Retry stage" and
  "retry n/3". Retrying is now a job action on the Queue page. The scene sheet
  shows slot status, media id and file instead of request rows.
- **Credits, tier from the API, token and transport**: forbidden by the plan's
  constraints. The project tier badge stays.
- **"Test binaries"** in Settings: `/cli-providers` has no live-test endpoint.
  It reports whether each binary is installed.
- **Statusline**: Flow Kit's `Auth`, credits tier, WS uptime, 4K count, the
  `↓` downloaded count and the TTS count. Upscale is not supported through the
  Flow UI (the server returns 422), and the remaining counts read Flow Kit's
  folder layout or RPC state.
- **Review server port 8200 and `/api/video-files`**: the board is a page of
  the dashboard now.

## Verification

- `pnpm install && pnpm -r build && pnpm test && pnpm lint && pnpm typecheck`
  pass from the worktree. Tests: dashboard 17, server 239 (17 of them new),
  shared 16, extension 46.
- Dashboard tests:
  - API client paths, methods and bodies for every resource and queue call.
  - Mapping of server errors to `ApiError`.
  - Rejection of a malformed `/queue` answer.
  - Media URL rules.
  - Paused banner: shows the reason, resumes only on click with
    `confirm: true`, disappears after the refetch, and stays with an error if
    resume fails.
  - Job log ordering, targets and Retry.
  - Review board: renders every scene and the stored ratings; selecting a scene
    shows the clip, notes and the saved AI review; a rating is saved with a PUT
    and the counts update; the summary dialog is correct.
  - Layout rules, including a parent cycle, and the rating and mark-done
    logic.
- Server tests:
  - CORS preflight and headers, including on error responses, and none for a
    foreign origin.
  - Static serving, the SPA fallback and the traversal guard.
  - Local media with ranges, 415 for non-media files and 404 for remote URLs.
  - Feedback round-trip, validation and pruning of deleted scenes.
- Statusline tests: against a live app on an ephemeral port (project, scene
  progress, and a paused queue with its reason after `POST /queue/pause`); a
  closed port; a hanging server with a 50 ms timeout; running the script
  itself (stdout, empty stderr, exit 0); stdin parsing.
- Smoke run: the built server on port 8791 with a temporary DB and home.
  - `/dashboard/`, the client route and the JS asset returned 200.
  - The preflight returned 204 with the origin header.
  - `dist/statusline/statusline.js` printed the project, then `SW: down` after
    the server stopped.
  - The process was stopped and the temporary directory removed.
- Not done: no visual check of the UI in a real browser.

## Notes for merge and follow-up

- `pnpm install` added `minimumReleaseAgeExclude` entries to
  `pnpm-workspace.yaml` for `lucide-react@1.87.0` and five `@babel/*` packages
  pulled in by `@vitejs/plugin-react`. These packages are newer than the
  supply-chain release-age policy allows.
- The review feedback schema lives in the server
  (`src/dashboard/review-feedback.ts`), and the dashboard has matching
  TypeScript types. It could move to `packages/shared` if the skills need it.
- Feedback for a deleted video stays in `app_state` (it is unreachable, since
  the GET returns 404). Removing it would mean touching video deletion.
- The `QueueStatus` type should move to `packages/shared`. Then the dashboard
  and the statusline can import it instead of mirroring it.
- The bundle is about 710 kB (zod and the shared schemas are included), so the
  chunk warning limit is 900 kB. It is a local tool.

## Open questions

- Should the board's "redo" feedback queue regeneration jobs directly? Flow
  Kit left this to the agent (via skills). This port does the same.
- Should `/` on the server redirect to `/dashboard/`? It currently does not.
