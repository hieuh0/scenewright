# Fix: aborted run overlapping the next unit (I-A) and nits R-1..R-3

Date: 2026-12-04 (Asia/Saigon). Source: `261204-0235-code-review-race-fixes.md`.

## Commits (main)
- `38bae1e` fix(extension): never let an aborted run overlap the next unit in a Flow tab (I-A)
- `fe18e0f` docs(extension): state that withholding keyUp does not undo an Enter submit (R-1)
- `3fd0dc3` refactor(extension): remove WorkTracker.clear, which only tests called (R-3)
- `4768878` fix(extension): catch a tab reload during the RUN badge update after the hand-over (R-2)

## I-A: what changed
- `content/run-queue.ts`
  - `Run` has an `id` (`run-N`, unique in its document) and `unlessAborted(step)`. It does not start `step` once aborted, races `step` against the abort, and throws `Aborted` if the run was aborted before or during the step.
  - `clockForRun(run, base)`: each run has its own clock, and its `sleep` throws `Aborted` once the run is aborted. `hostForRun` exposes that clock, and `content/main.ts` builds each run's `FlowPage` with `host.clock`. An aborted run therefore stops at its next page wait (at most about 500 ms in FlowPage).
  - Host behaviour after an abort:
    - Intents return refused, even when the answer is still in flight.
    - `download` and `fetchUpload` throw `Aborted` and send no request.
    - `download-begin` and `download-wait` now carry `doc`, `ids` and `run`.
    - Real input still is not cut short on the content side. The background checks the run before every event, and the run keeps its place in the queue until the input ends, so no later run starts while a click is in flight.
  - `RunQueue` runs strictly one at a time: `tail = done`. After an abort, the queue waits `ABORT_GRACE_MS` (3 s) for the run to stop. If it has not stopped, `onStuck` logs a console warning, and the next unit keeps waiting rather than overlapping. The server's progress deadline then handles the unit that waits. This replaces the earlier `Promise.race([done, abandoned...])`, which released the next unit at once.
- `background/downloads.ts`: `DownloadWatcher` works in sessions, one per owner (`doc/run`).
  - `begin(kind, owner)` replaces any older session, and that session's wait returns "superseded".
  - `wait(owner, ms)` waits only on the caller's own session, and the listener is removed only for that session.
  - `cancel(reason)` ends the live session at once.
- `background/main.ts`:
  - Downloads are refused unless `work.runs(tab, doc, ids)` is true.
  - `abortUnit` calls `downloads.cancel` so the aborted run's wait ends promptly.
  - `realInput` sends `run` to `locate`, and `content/main.ts` `locate` requires `run.id === request.run`. An aborted run can no longer click for a later run of the same unit in the same document.
- `skills/sw-doctor.md`: one new row covering the stuck-run symptom, how to recognise it and what to do (reload the tab, or wait for the deadline).

## Invariants
- Never submit twice: unchanged. Intents are refused once a run is aborted, the server's single recorded intent is unchanged, and `locate` is now scoped to the run.
- Nothing clicks after an abort: the host refuses input once aborted, the background checks before every event, and `locate` is refused for an aborted run or a different run.
- One unit at a time per document: the queue never starts a unit while an earlier run is still executing.

## Tests
- `test/run-queue.test.ts`:
  - Reviewer's probe: run A uses a real FlowPage on the run clock and is aborted after step 1. It never runs steps 2–4, and run B starts only after A has stopped.
  - A stuck run is reported, and B does not start until A ends.
  - Unanswered intent, download and upload requests end at once on abort.
  - Nothing an aborted run does later reaches the background.
- `test/background-input.test.ts`: a newer run supersedes an older one's download wait, a superseded run cannot take the newer run's download, and a cancel ends a wait at once.
- `test/work-tracker.test.ts`: covers a `content-ready` that arrives during the RUN badge update (R-2), and uses `clearIf` in place of `clear` (R-3).
- Gate: `ak host gate -- sh -c 'pnpm install && pnpm -r build && pnpm test && pnpm lint && pnpm typecheck'` was green. A second full `pnpm test` was also green. Totals: shared 24, dashboard 17, extension 145, server 300.

## Notes
- A run that truly hangs, waiting on something no abort reaches, now holds the tab until it ends. Each later unit then waits for the server's no-progress deadline. Reloading the Flow tab clears the hang immediately. This is the trade-off requested: never overlap.
- No processes were left running.

## Unresolved questions
- None.
