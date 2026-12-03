# Phase 08 report: skills, diagnostics and the selector self-check

Date: 2026-12-04 (Asia/Saigon). Branch `feat/skills`. Status: done for the
skills, `sw-doctor` and the self-check. The dashboard and statusline app work
belongs to another branch. Nothing here opened Flow, loaded the extension in
Chrome or spent credits.

## What was built

### Skills (`skills/`)

- 40 `sw-*` skills, one for each Flow Kit skill except `fk-refresh-urls`. That
  skill was dropped because files are stored locally and nothing expires; the
  reason is recorded in `skills/README.md` under "Removed".
- Each skill starts with frontmatter (`name`, `description`) and keeps Flow
  Kit's workflow and prompt rules: camera, character bible, choreography,
  transitions, scriptwriter, sound design, thumbnails and SEO. API paths point
  at the new server.
- Removed from the skills:
  - request batching and the `provider` choice;
  - muse-style gateways and bearer credentials;
  - the old extension, captcha handling and URL refresh.
- Image skills take `--driver agent|click` (default `agent`). Video skills
  accept only `click`, because the server forces it for videos, CONTINUATION
  edits and uploads.
- `skills/reference/api.md` is the API sheet the skills follow.
- `skills/song-templates/` is copied from Flow Kit. Set `SONG_TEMPLATES_DIR` to
  it, or copy it to `~/.scenewright/song-templates`.
- `sw-pipeline` runs the stages as gates (references, images, videos, review,
  narration, film). It ends with the sample project, 2 scenes and 2 characters,
  run end to end with skills only.
- `sw-doctor` is rewritten for UI-driven failures. Each one has a check command
  and a fix:
  - Flow tab and connection: no Flow tab (OPEN badge, `WRONG_PROJECT`);
  - selectors and the queue: broken selectors (`PREPARE_FAILED`, self-check),
    Flow warnings and a paused queue (never resumed by the agent),
    reconcile mismatches (`RECONCILE_NOT_FOUND`);
  - Flow Agent misbehaviour: missing images, altered prompts and wrong
    settings, via the batch verification;
  - debugger and credits: `DEBUGGER_CANCELED`, `CREDIT_COST_UNKNOWN`,
    `CREDIT_CEILING`;
  - assets and generation: duplicate reference titles, safety rejections,
    downloads and validation;
  - everything else: post-production, YouTube, and plain-language symptoms.

### Selector self-check

- **Extension, `src/flow/self-check.ts`.** It looks up every control in
  `labels.ts` on the current page by DOM only, in the isolated world. It
  presses nothing, does not focus or dispatch events, and uses no debugger.
  - Each control is reported as `found`, `missing`, `ambiguous` (where a driver
    needs exactly one match) or `not_shown`. `not_shown` means the control lives
    in a closed settings or agent panel, a menu or the picker; those are never
    opened.
  - The report also covers the page state, model label, result count and any
    Flow warning.
  - It sets `ok` when every required control is found and no warning shows.
  - On a freshly loaded tab, it waits up to 10 s by looking for the prompt box.
- **Extension, `src/background/self-check-poller.ts`.** While the WebSocket is
  up, it long-polls `GET /selfcheck/next`.
  - It picks the expected project tab, else any Flow tab, else opens one.
  - It waits for the tab to load, asks the content script for the report, and
    posts it to `POST /selfcheck/:id/result`.
  - A Flow warning found during the check is sent as the existing `warning`
    message, so the queue pauses as it would during a job.
- **Wiring.** One message kind in `runtime-messages.ts`, one handler in
  `content/main.ts`, and start and stop of the poller in `background/main.ts`.
- **Server.**
  - `routes/selfcheck.ts` has four routes:
    - `POST /selfcheck` takes an optional `project_id` (default: the active
      project). It resolves the Flow project URL and returns 409 when the
      extension is not connected.
    - `GET /selfcheck` returns the latest request.
    - `GET /selfcheck/next` is the long poll (0-30 s, at most 4 waiters).
    - `POST /selfcheck/:id/result` only accepts a `chrome-extension://` Origin
      and a zod-validated body.
  - Requests not answered within 90 s expire.
  - The store is in `src/selfcheck/`, registered with one line in
    `routes/index.ts`.
- **CLI.** `scenewright selfcheck [--project <id>] [--json] [--timeout <s>]`
  prints PASS or FAIL and a table of controls with their label patterns. It
  exits 0 only on a pass.

### Skill validation test (`apps/server/test/skills.test.ts`)

It registers the real `routeModules` on a bare Fastify app with an `onRoute`
hook, then checks:
- the 41 Flow Kit names: each has exactly one of an `sw-*` file or a "Removed"
  row with a reason;
- frontmatter, with the name matching the file;
- no `fk-`, `batchexecute`, `RPC`, `token` or `muse2api` in `sw-*` files;
- every `/sw-*` link resolves;
- every `METHOD /path` and every `127.0.0.1` curl URL in any skill markdown
  matches a registered route and method. The curl method comes from `-X`, a
  body, or GET.

## Decisions

- **Self-check transport is HTTP long-poll, not new WebSocket messages.**
  Adding message types would have meant editing `packages/shared/flow-job.ts`
  and the coordinator, which belong to other owners. The long poll reuses the
  extension's existing `127.0.0.1` host permission and needs no new manifest
  permission. Moving it onto the socket later is a small change.
- **The report type is defined twice**: the TypeScript interface in the
  extension, and a zod schema in `apps/server/src/selfcheck/self-check-store.ts`.
  This is also because `packages/shared` was outside my ownership. It is worth
  moving into `shared` later.
- **Required versus optional controls.** Optional controls only warn:
  `addMedia` is needed for uploads only and is absent from the fake fixture,
  frame slots appear only in Frames mode, and `clearPrompt` appears only with a
  draft. Settings radios and the agent marker are checked only while their
  panel is open.
- **The self-check opens a tab when none fits.** It opens the project URL if
  one is known, otherwise `https://flow.google.com/`. It never navigates a tab
  the user already has open.

## Verification

From the worktree, `pnpm install && pnpm -r build && pnpm test && pnpm lint && pnpm typecheck`
all pass:
- shared: 16 tests;
- extension: 65 tests, 19 of them new, and the build-time constraint scan
  passes;
- server: 237 tests, 15 of them new.

The self-check tests run against `test/fake-flow.ts` and assert that
`click`, `focus` and `dispatchEvent` are never called.

## Needs a live run by the user

1. Load the extension, run `scenewright selfcheck` with the Flow project tab
   open, then again with the settings panel open and with Flow Agent open.
   `addMedia` and the unverified labels will show their real status.
2. Confirm that Chrome sends `Origin: chrome-extension://<id>` on the result
   POST from the service worker. The server refuses the result without it.
3. Run the sample project with `sw-pipeline`, which is the phase acceptance.

## Concerns for other owners

- **Output folders differ.** The queue copies downloads to
  `$SCENEWRIGHT_OUTPUT_DIR` or else `./output` (in `routes/queue.ts`).
  Post-production defaults to `~/.scenewright/output`. Scenes store absolute
  paths, so the film still works, but files end up in two trees. `sw-doctor`
  tells users to set `SCENEWRIGHT_OUTPUT_DIR`. The two defaults should be the
  same.
- **Thumbnail jobs don't match the other pipelines.**
  `POST /projects/:id/thumbnail-jobs` returns 201 with a single job and keeps
  the project id only in `extra`, so `GET /jobs?project_id=` may not list
  thumbnails. `sw-thumbnail` follows them with `GET /jobs/:id`.
- **Chained videos pick the end frame by video `display_order`.** Interleaved
  parallel chains therefore cannot get seamless chained videos.
  `sw-gen-chain-videos` documents this.
