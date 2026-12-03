# Code review: overlap fix (`425ebba..4768878`, apps + skills)

Date: 2026-12-04 (Asia/Saigon). Reviewer: code-reviewer (independent, no prior context).

## Scope and checks

- 4 commits (`38bae1e`, `fe18e0f`, `3fd0dc3`, `4768878`), 11 files, +328/-121: `content/run-queue.ts`, `content/main.ts`, `background/{downloads,main,work-tracker,cdp-input}.ts`, `runtime-messages.ts`, 3 test files, `skills/sw-doctor.md`.
- Gates via `ak host gate`: `pnpm test` 486/486 (shared 24, dashboard 17, extension 145, server 300); `pnpm lint` clean; `pnpm typecheck` clean.
- Probe (scratchpad `rereview5`, now deleted; no processes left). It used the real `RunQueue` + `hostForRun` + `runClickJob` + `FlowPage` on `FakeFlow` (happy-dom). A capture listener logged every click, input, keydown and change. Run A was aborted after 1..10 of its DOM clicks, then run B was queued: the same unit when n was even, another unit when n was odd. A third case aborted A while its submit-intent was unanswered, then answered "allowed" late. A last check covered `DownloadWatcher` ownership (cancel, then the next owner).

## Fix status

| # | Status | Evidence |
|---|---|---|
| I-A overlap of an aborted run with the next unit | **Fixed** | `RunQueue.tail = done` (strictly serial again). Each run gets `clockForRun`, so every `FlowPage` wait (all of them go through `this.clock.sleep`, grep-verified) throws `Aborted` after an abort. `decide`, `download` and `fetchUpload` race `run.aborts`. Probe: in every abort point, B started only after A ended. No A DOM action came after B started. A sent no request after the abort. The only submission was B's. The late "allowed" answer did nothing: the only `real-click` came from B. |
| R-1 Enter comment | **Fixed** | `cdp-input.ts` `guardInput` doc now says that for a key, withholding keyUp does not undo the submission. |
| R-2 reload during the RUN badge | **Fixed** | `deliver` sets `work.delivering = false` before `setBadge`, so a `content-ready` arriving then goes through the `work.doc` comparison. A new test covers it. |
| R-3 dead `clear()` | **Fixed** | Removed. The test now uses `clearIf`. |

Download ownership: `begin(kind, owner)` supersedes the older session. `wait(owner)` only follows its own session. `abortUnit` calls `downloads.cancel()` before it sends the abort to the tab. The background still checks `work.runs` for both `download-*` kinds. Probe: an aborted owner gets "no download was started for this run", and the next owner gets its own file.

## Trace of the asked risks

- **Double submit:** none found. Server invariant unchanged (one recorded intent). An aborted run gets a refused `decide` at once, even if the background answers later, so its `realClick` is never reached. The same unit queued again in the same document cannot start until the old run's `execute` has returned.
- **Click or key input after abort:** no real (CDP) input. Content: `realClick`/`realKey` short-circuit on `run.aborted`, and `locate` now also requires `run.id === request.run`. Background: `guardInput` checks `work.runs` before every event. Synthetic DOM input after abort is limited to one Escape `keydown`. It comes from `applySettings`'s `finally { closeSettings() }` when the abort lands while settings are open (probe n=1..3). It only closes the panel that run opened, and it happens before B starts. See nit 1.
- **Overlap of two runs on a page:** none. The tail is `done` itself; there is no race with `abandoned` any more.
- **A legit run refused or stuck:**
  - A non-aborted run behaves as before (`unlessAborted` is transparent).
  - `locate`'s new run-id check uses the id the same run sent.
  - The download check needs `work.doc`, which is set when the `run` reply arrives. Downloads happen seconds later, so this does not matter.
  - Stuck runs: what is left un-abortable is the real-input ask. It is bounded by the background (`guardInput` throws once the work is cleared, the locate reply is synchronous, the click-plan sleeps are short). Otherwise only a background request that never answers and never rejects can hang a run; the port closing makes it reject.
  - If a run does hang, later units queue behind it. Each is given back after `timeout_s + 5 min` and re-dispatched to the same tab. That repeats until the run returns or the user reloads the tab. Nothing is submitted, no data is lost, and sw-doctor documents the reload. **Acceptable** for a local single-user tool, given how narrow the trigger is and that constraint 7 outranks throughput. See nit 2 for observability.
- **Download misattribution:** no new path. The remaining one is noted under "Pre-existing" below.

## Findings

### Blocking
None.

### Important
None.

### Pre-existing (not introduced here; noted for the record, not counted)
- **Late Chrome download from an aborted run.** Suppose A was aborted after `startDownload` pressed the size item but before Chrome created the item (Flow may fetch the file first). Then a fast next unit (a reconcile or `batch.download`, about 2-3 s to its `begin`) can take A's file as its own. Chrome items carry no run identity, and `isFlowDownload` only checks start time, origin and kind. This was already possible before the diff. Possible mitigation: after `cancel`, ignore Flow downloads created in a short quarantine window, or match the item URL against the media id if Flow's URLs carry it.
- **Leftover attachments.** In the probe, the ingredients an aborted A had attached remained in the composer that B submitted (`attached` 3-4 instead of 2). This happens because `FakeFlow` has no "Clear prompt" button. In real Flow it depends on whether "Clear prompt" also removes chips (live-acceptance-checklist item 78 is unchecked). The same applies after any `PREPARE_FAILED`. It matters for constraint 7, because the credit check can be done on a different composer. Verify it live.

### Nits
1. `applySettings` `finally { await page.closeSettings() }` dispatches a synthetic Escape after an abort, before the run stops. It is harmless (B has not started), but it means "nothing after abort" holds only for real input. Skipping `closeSettings` when `host.isAborted()` would make it exact.
2. A stuck aborted run is reported only with `console.warn` in the tab's DevTools. The badge stays RUN, and the dashboard and server cannot see it. Consider a `to-server` log/status or a badge change on `onStuck`.
3. Every `unlessAborted` adds a reaction to the run's never-settling `aborts` promise. Long reconcile and agent waits (250 ms to 3 s polls) keep thousands of reactions alive until the run ends. The memory is bounded and freed with the run. Calling `Promise.race` against a per-call abort listener would avoid it.
4. The background never checks the run id for `submit-intent`, `send-intent`, `real-key` or `download-*`; only the content `locate` does. That is enough because aborted runs are refused on the content side. A non-aborted older run of the same unit in the same document (only possible if the abort never reached the tab, e.g. a service worker restart) is still indistinguishable. Unchanged from before.

## The 7 mandatory constraints (plan.md)

1-5: manifest, reCAPTCHA, headers/DNR, no Flow RPC, and the `chrome.debugger` Input-only allow-list are untouched. OK.
6: Stop on warnings: `guard()` and `locate`'s restriction check are unchanged. OK.
7: One unit at a time: the content queue is strictly serial again, and the probe confirms it. The server side is unchanged. OK. The leftover-attachment caveat is pre-existing, see above.

## Recommended actions
1. Nothing blocking. Optional: nits 1-2.
2. Live check: does Flow's "Clear prompt" remove attached ingredients and frames (checklist item 78)?

## Plan follow-ups
I-A and R-1..R-3 from `261204-0235-code-review-race-fixes.md` are complete. The sw-doctor row matches the new stuck-run behaviour.

## Unresolved questions
- Does Flow's "Clear prompt" also clear attachments? If not, a partly prepared earlier run leaks attachments into the next submission (pre-existing).
- Do Flow download URLs contain the media id? That would allow per-item attribution in `DownloadWatcher`.

Status: DONE
Summary: blocking 0, important 0, nits 4 (+2 pre-existing notes). I-A verified fixed by probe; R-1..R-3 fixed; gates green (486 tests, lint, typecheck).
