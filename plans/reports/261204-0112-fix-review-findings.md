# Fixes for the final code review (261204-0110-code-review-final.md)

Date: 2026-12-04 (Asia/Saigon). Branch `main`. All 7 mandatory constraints are unchanged or tighter.

## Verification
- From the repo root: `ak host gate -- pnpm install && pnpm -r build && pnpm test && pnpm lint && pnpm typecheck` passed.
- I ran the full `pnpm test` 3 times on the final code. Every run passed: shared 23, dashboard 17, extension 98, server 282.
- Statusline stress test (the reviewer's probe): 150 concurrent runs with stdin piped gave 150 of 150 lines that kept the Claude segment. Before the fix, 52 of 150 lost it.
- No processes were left running.

## Commits
| Commit | Subject |
|---|---|
| 70f176b | fix(extension): close constraint scanner bypasses |
| eb143ad | fix(extension): stop refused work, re-check warnings before input, match Flow downloads |
| 38ad8ff | fix(server): refuse foreign hosts, cross-origin writes and unpaired extensions |
| c4a5835 | fix(server): release refused, deleted and timed-out queue work |
| 404675c | fix(server): keep publishing output paths inside the output root |
| 834cdd4 | fix(server): read the statusline stdin fully before fetching |
| 36a9a6f | docs(skills): document extension pairing, origin checks and batch limits |

## Finding → fix → regression test
| Finding | Commit | Fix | Test |
|---|---|---|---|
| B1 DNS rebinding | 38ad8ff | `http/host-guard.ts` runs as an `onRequest` hook on every route, WebSocket upgrades included. Host must be 127.0.0.1, localhost or [::1] with the listening port, else 421. A refused upgrade's socket is closed. | `request-security.test.ts`: "refuses a rebound page that reaches /queue/resume…" (Host `evil.example:8787` gets 421 and the pause stays) and "refuses … foreign Host headers" on the real WebSocket |
| B2 pause during prepare wedges the queue | c4a5835 (server), eb143ad (extension) | A refusal for "paused" or "intent could not be recorded" re-queues the work (a batch also fails) and calls `finishUnit()`. Heartbeats only extend the lease of the unit they name. The background forgets `current` on a refusal. | `queue-coordinator.test.ts`: "a user pause during prepare releases the job, and resume dispatches again" and the same for a batch. The job test also checks that a stale heartbeat does not bring the job back. |
| I1 project delete wedges the queue | c4a5835 | `dropIfDeleted()` aborts and drops an active unit whose row is gone. It runs from `checkLease`, `dispatch`, `activeJob` and `activeBatch`. `DELETE /projects/:id` kicks the queue. | "deleting the project of the running job stops it and moves on…" and "the lease watchdog also drops a unit whose row is gone" |
| I2 scanner bypasses | 70f176b | The scanner uses the TypeScript AST plus regexes on comment-free code. It scans all `.ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts` files. It flags every listed bypass. `cdp-input.ts` now passes literal method names and exports `chromeDebugger()`. | `constraints.test.ts`: 29 new bypass fixtures, a check that comments are ignored, and a check that the real extension still passes |
| I3 default CORS for :5173 | 38ad8ff | No cross-origin access by default. `SCENEWRIGHT_DASHBOARD_DEV=1` allows only `http://127.0.0.1:5173`. `SCENEWRIGHT_DASHBOARD_ORIGINS` stays an explicit opt-in. Any write with a foreign `Origin` gets 403. | `dashboard-routes.test.ts`: the CORS describe; `request-security.test.ts`: "refuses state changes from another origin…" |
| I4 unpinned extension | 38ad8ff | The pinned id comes from `SCENEWRIGHT_EXTENSION_ID` or `scenewright pair-extension <id>` (stored in `app_state`). With no pin, every extension is refused and the refused id is stored as a hint. A different id is refused. A reconnect from the pinned id closes the old socket with code 4000 and logs a warning. The self-check result POST uses the same check. | `request-security.test.ts`: the "extension pairing" describe (4 tests); `selfcheck.test.ts` (another extension's id gets 403) |
| I5 download attribution | eb143ad | `DownloadWatcher.begin(kind)` accepts only downloads that started after `begin`, are not from an extension, come from Flow (Flow origin, a Flow `blob:`, Google media hosts or a Flow referrer) and have a matching MIME type. When the download finishes, it checks the file extension. Every other download is ignored. | `background-input.test.ts`: "ignores downloads the user starts meanwhile and takes the Flow file" |
| I6 statusline race | 834cdd4 | stdin is read to the end before `collect()`. A 2 s guard covers a pipe that never closes. A TTY is skipped. | `statusline.test.ts`: "reads the whole pipe even when the JSON arrives late and in pieces" and the guard/TTY test |
| N1 body-less cross-site POST | 38ad8ff | Covered by the Origin rule. Content-type is not enforced, because the CLI's body-less calls must keep working. | "refuses state changes from another origin, body or not…" (pause and self-check) |
| N2 heartbeat ids | c4a5835 | `extendLeaseFor` | "a heartbeat extends only the lease of the unit it names" |
| N3 warning pause aborts the driver | c4a5835 | `pauseForWarning` sends `abort` for the active unit. | "a warning seen outside the running driver aborts the running unit" |
| N4 re-check before the real click | eb143ad | Both drivers call `guard()` after approval. The content `locate` step refuses to return a target and reports the warning when one is visible. | `click-driver.test.ts` and `agent-driver.test.ts`: "re-checks for a Flow warning after the server approved…" |
| N5 timed-out batch re-queues too early | c4a5835 | After a first-pass timeout, missing jobs stay live and the batch stays `SENT` without a worker, so the dispatcher reconciles it next. Only what is still missing after that pass is re-queued as `click`. | "after a timeout, waits for a reconcile pass…" (the late result is downloaded and no click copy is made) and "re-queues as click what is still missing after the reconcile pass" |
| N6 output_path | 404675c | `checkedOutputPath`: the path must be absolute, inside `outputRoot()`, and end in `.png` or `.mp4`. Anything else gets 400 before rendering. | `publishing.test.ts`: "output paths of publishing renders" (2 tests) |
| N7 upload failure status | eb143ad | An upload that fails after its intent was recorded is reported as `NOT_ACCEPTED` with "check Flow before retrying". It is no longer reported as `PREPARE_FAILED`. | `click-driver.test.ts`: "reports an upload that fails after its intent as not accepted…" |
| N8 batch total ceiling | c4a5835 | New `max_credits_per_batch` (default 500). It checks cost × prompts before the send intent. | "refuses a batch whose total cost is above max_credits_per_batch" |

## Notes and deviations
- **Duplicate intents.** A refusal for "intent already recorded" does not release the unit, because the first submit is still running. The other refusals ("paused" and "could not be recorded") release it.
- **Commit `38ad8ff` and the coordinator.** That commit also contains the small change in `connect()`: the log line and the clearer close reason, which its test asserts.
- **`buildApp({ port })`.** `index.ts` always passes the port. Without a port (in-process tests), only the hostname is checked.
- **Extension ids.** An unpacked extension gets a new id when it is loaded from a different folder, so the user must pair again. `sw-doctor` says this.
- **Scanner dependency.** The scanner imports `typescript`, which is now a devDependency of `@scenewright/extension`. The real-extension scan test has a 30 s timeout. It takes about 0.2 s alone, but took up to 6 s while the server tests loaded the machine.

## Doc text needed in plans/ (not edited)
- The live acceptance checklist needs a setup step before the first connection:
  1. Open `chrome://extensions`, turn on Developer mode and copy the Scenewright id.
  2. Run `scenewright pair-extension <id>`, or start the server with `SCENEWRIGHT_EXTENSION_ID=<id>`.
  3. Confirm that `GET /queue` shows `extension_connected: true`.
- It also needs a check that a request with `Host: evil.example:8787` gets 421.
- If the dashboard dev server is used, the checklist should say to start the API with `SCENEWRIGHT_DASHBOARD_DEV=1`.
- The plan's constraint 7 text could mention `max_credits_per_batch` next to the per-job ceiling.

## Unresolved questions
1. The real URL, MIME type and referrer of Flow's menu download are unconfirmed. The watcher accepts the Flow origin, Flow `blob:` URLs, `storage.googleapis.com`, `*.googleusercontent.com`, `labs.google` or a Flow referrer. The live run should check that the real download matches one of these.
2. The reviewer's two open questions on reCAPTCHA detection were out of scope and are unchanged.
