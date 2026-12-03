# Fix: progress deadline snapshot and tab/run races

Date: 2026-12-04 (Asia/Saigon). Source review: `261204-0213-code-review-tab-loss.md`.
Branch `main`, commits on top of `55cd643`.

## Finding -> commit -> test

| Finding | Commit | Tests |
|---|---|---|
| I-1 deadline reads current config | `c70ff53` fix(queue): snapshot a unit's progress deadline when it is assigned | `apps/server/test/queue-coordinator.test.ts` "keeps the deadline a batch started with when agent_timeout_s is lowered while it waits" (fails on the old code) |
| I-2 reload during hand-over ignored | `c29603e` fix(extension): report work lost on a reload during hand-over, a replaced or a discarded tab | `apps/extension/test/work-tracker.test.ts` "reports the work lost when the tab reloads while the work is being handed over", "keeps the work when the document announced during the hand-over is the one that took it" (the first fails on the old code) |
| N-1 replaced / discarded tab | `c29603e` (same) | work-tracker "reports the work lost when Chrome replaces or discards its tab" (fails on the old code) |
| N-3 intent from any Flow tab | `425ebba` fix(extension): act only on the run that holds a unit | work-tracker "accepts intents and real input only for the held unit, from the tab and document that took it" |
| N-4 unkeyed ends/aborts, hung run | `425ebba` (same) | work-tracker "ends the work only on an ending message for it, from the document running it", "keeps a batch running through its per-job downloads until batch.done"; `run-queue.test.ts` (3 tests: ordering plus doc/ids in requests, a hung run abandoned on abort with late results dropped and intent/input refused, a waiting unit aborted before its turn); `background-input.test.ts` "checks before every input event, so an abort mid-click stops before the press", "presses no Enter once the work is aborted" |
| N-5 older PATH lookup overwrites | `044978e` fix(server): keep the newer PATH lookup when an older one finishes last | `apps/server/test/review.test.ts` "keeps the newer PATH lookup when an older one finishes after it" (fails on the old code) |
| N-2 scanner residuals | not changed (accepted residual risk) | - |

## What changed

- **I-1** `coordinator.ts`: `ActiveWork.progressLimitMs` is set when the unit becomes active, from the `timeout_s` in the spec sent to the driver. `checkLease` no longer reads the config.
- **I-2** `work-tracker.ts`: while handing work over, a `content-ready` from the bound tab is stored as `announced`. When the answer arrives, `announced` must be either null or the document that accepted the work. Otherwise the tracker sends `work.lost` (`tab_reloaded`).
- **N-1**: `onTabReplaced(removed = bound tab)` sends `tab_replaced`, and `onUpdated` with `discarded: true` on the bound tab sends `tab_discarded`. Both values were added to the shared `work.lost` reason enum. The server uses the reason only in log text. `skills/sw-doctor.md` rows were updated, and the I-1 deadline note is there too.
- **N-3**: content requests now carry `doc`. The background answers `submit-intent` and `send-intent` with `{allowed:false}` unless `WorkTracker.runs(tab, doc, ids)` holds: same tab, same document and the held unit.
- **N-4**:
  - Background, unit-ending messages: they clear the held work only through `WorkTracker.endIf(tab, doc, message)`. The message must be an ending message, name the held unit and come from the running document. Per-item `job.*` messages in a `batch.download` are still excluded.
  - Background, aborts and server close: a server `abort` clears only the unit it names (`abortUnit(ids)`) and forwards `{kind:'abort', ids}` to the tab. On a server close, the background aborts the held unit by name.
  - Content script, run queue: the new `content/run-queue.ts` keeps one `Run` per unit. An abort marks only the matching runs as aborted and abandons them. An abandoned run stops blocking the queue, but runs queued before it still go first.
  - Content script, aborted runs: `hostForRun` drops every send from an aborted run. It refuses that run's intents and real input without asking the background.
  - Content script, `locate`: it refuses unless the current run is the named unit and has not been aborted.
  - Background, real input: `realInput` checks `runs(...)` before attaching. Through `guardInput` it checks again before every CDP input event, so nothing is pressed after an abort, even halfway through a click.

## Double-submit invariant

This change does not touch the server rules: an intent is recorded at most once, a unit is requeued only when it has no intent, and reconcile never clicks. The extension now adds stricter refusals: intents from stale tabs or documents, real input after an abort, and late ends from older runs. None of these adds a path that clicks, so the invariant still holds. The 7 mandatory constraints are unaffected: the manifest, the DNR/header rules and the reCAPTCHA handling were not changed; CDP still sends only the two Input methods through `cdp-input.ts`; pause handling is unchanged. The constraint scanner passes.

## Verification

- `ak host gate -- sh -c 'pnpm install && pnpm -r build && pnpm test && pnpm lint && pnpm typecheck'`: green twice. Each run had 482 tests (shared 24, dashboard 17, extension 141, server 300).
- `node tools/constraint-scanner.ts` (extension): PASS.
- No processes left running.

## Residual notes

- If an abort arrives between `mousePressed` and `mouseReleased`, the release is not sent, so the page sees a press without a release and no click. Nothing clicks; the next real input resets the pointer state.
- A warning seen in `locate` is now reported only when a current run for that unit exists. Driver `guard()` and the self-check still report warnings at all other points.
