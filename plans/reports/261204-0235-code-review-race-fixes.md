# Code review: race fixes (`55cd643..HEAD`)

Date: 2026-12-04 (Asia/Saigon). Reviewer: code-reviewer (independent, no prior context).

## Scope and checks

- 4 commits (`c70ff53`, `044978e`, `c29603e`, `425ebba`), 15 files, +655/-131 under `apps packages skills`.
- Gates via `ak host gate`: `pnpm test` 482/482 (shared 24, dashboard 17, extension 141, server 300); `pnpm lint` clean; `pnpm typecheck` clean.
- Probe (scratchpad `rereview4`, deleted; no processes left): the real `RunQueue` with an aborted run that keeps executing, then a new unit and a re-assignment of the same unit.

## Fix status

| # | Status | Evidence |
|---|---|---|
| I-1 deadline read live config | **Fixed** | `coordinator.ts` stores `progressLimitMs` on `ActiveWork` from `spec.timeout_s` at all four activation sites (job assign/reconcile, batch assign/reconcile); `checkLease` reads `active.progressLimitMs`. Test covers lowering the config mid-run. |
| I-2 reload during hand-over | **Fixed** (tiny residual, nit R-2) | `onContentReady` records `announced` while `delivering`; `deliver` compares it with the response doc and calls `lost('tab_reloaded')`. Tests for both outcomes. |
| N-1 replaced / discarded tab | **Fixed** | `onTabReplaced(removedId)` and `info.discarded === true` -> `lost(...)`; schema enum extended (`tab_replaced`, `tab_discarded`); server `onWorkLost` only uses `reason` for a log string. |
| N-3 intent from any Flow tab | **Fixed** | `submit-intent`/`send-intent` refused unless `work.runs(tab.id, doc, ids)` (tab, document and unit all match). |
| N-4 terminal/abort not keyed | **Fixed, but the run-queue part introduced I-A below** | `endIf` requires the run holding the unit; `abortUnit` only clears/forwards for the named unit; content `RunQueue.abort(ids)` aborts only that unit's runs. |
| N-5 `hasBinary` overwrite | **Fixed** | Per-call `seq`; only a newer lookup writes. |

## Double submit / click after abort: trace

**No path found that submits a unit twice, and no Generate click after an abort.** The server invariant is unchanged (single recorded intent, requeue only when `submit_intent_at IS NULL`). The extension side is now stricter:

- An aborted run is refused at three layers: content host (`hostForRun`: `submitIntent`/`sendIntent`/`realClick`/`realKey` short-circuit on `run.aborted`), content `locate` (must be `runs.current`, not aborted, same unit), background (`work.runs` before the request and before every CDP event via `guardInput`).
- Same unit re-assigned to the same document (deadline or reconnect requeue, then dispatch): the background cannot tell the abandoned run from the new one (same `doc`, same ids), but the abandoned run's host refuses every intent/input on `run.aborted`, and JS is single-threaded between its `guard()` and the `realClick` ask. If an abandoned run's intent was already in flight and the server records it for the new claim, the allowed answer resolves the old run's resolver, its next `guard()` throws `Aborted`; the new run's own intent is a `duplicate` refusal -> reconcile. One submission at most.
- Abort arrives between `mousePressed` and `mouseReleased`: the release is withheld. **Acceptable.** The intent is already recorded, so the server only reconciles either way; sending the release would complete a click after an abort, and releasing elsewhere could hit a common-ancestor click handler. A stuck `:active`/button-down state in the renderer clears on the next real or CDP mouse event. Note the asymmetry for Enter: `pressEnter` submits on `keyDown`, so withholding `keyUp` does not prevent the submission (only stops the key-up); the guard there only narrows the window before `keyDown`. Not a defect (intent already recorded), but the `guardInput` comment overstates the guarantee for keys.

## Liveness of the new checks

- `work.runs` cannot refuse a legit run forever: a refused intent returns `allowed:false` without telling the server, but the unit is then bounded by the lease (work gone -> no heartbeats) or the snapshot progress deadline (work held -> heartbeats only). Only top-frame content scripts exist (`manifest.json` has no `all_frames`), so `doc` is unique per tab document.
- `RunQueue`: an aborted waiting run never starts; an aborted running run stops holding the tail (`Promise.race([done, abandoned.then(() => previous)])`). No deadlock found; earlier non-aborted runs still block, and they are bounded by FlowPage step timeouts.

---

## Findings

### Blocking
None.

### Important

**I-A. An abandoned run keeps driving the Flow page concurrently with the next unit (constraint 7, "one unit at a time").**
- Where: `apps/extension/src/content/run-queue.ts:57` (tail released on `abandoned`), `content/main.ts` `pageFor` (FlowPage uses the global `clock`, not a run-aware one), `run-queue.ts` `hostForRun` (`download`/`fetchUpload` not gated on `aborted`).
- Before this diff the content chain was strictly serial: a new unit waited until the aborted run reached its next `guard()`. Now the next unit starts immediately. The aborted run only stops at its next `run.guard()`, and in `runClickJob` there is none between `ensureProjectGrid` and the end of `typePrompt` (clearComposer, applySettings, attachInputs, typePrompt: many FlowPage steps of up to 3-8 s each).
- Probe (real `RunQueue`): A aborted at step 1 continues steps 2-4 interleaved with B's steps 0-2.
- Realistic trigger: transient WS drop during preparation. `onServerClose` aborts; the server requeues (no intent); `ServerLink` reconnects after 1 s and the same or the next job is dispatched to the same document while the old run is still in `applySettings`/`attachInputs`. Also user cancel with a low `min_delay_s`, project delete, deadline.
- Effects (no unit is submitted twice, but): both runs open/close settings and the asset picker at once (likely PREPARE_FAILED); the old run can add ingredients or change mode/model after the new run cleared the composer and read `visible_cost`, so the new run can submit a composer it did not prepare and with a cost the server's credit check never saw; the old run can call `download-begin`/`download-wait` on the single shared `DownloadWatcher`, resetting or stealing the new run's candidate and removing the listener in `finally` (e.g. old run aborted mid-download by a disconnect, reconnect -> reconcile of the same job downloads within seconds -> false `RECONCILE_NOT_FOUND`/`DOWNLOAD_FAILED`).
- Fix (keeps N-4's goal of not blocking forever on a hung run): give each run an abort-aware clock (`sleep` rejects with `Aborted` once `run.aborted`) and build its `FlowPage` with it, so an aborted run stops at its next wait (<= 500 ms); gate `host.download` and `fetchUpload` on `run.aborted`; and keep the queue serial with a bounded grace: `tail = Promise.race([done, run.abandoned.then(() => Promise.race([done, sleep(GRACE_MS)]))])`. Add a test that an aborted run performs no FlowPage step after the next unit starts.

### Nits

**R-1. `guardInput` comment overstates the Enter case.** `cdp-input.ts:41-45` says the input "stops ... even halfway"; for keys the submitting event is `keyDown`. Reword so nobody relies on it.

**R-2. Residual hand-over window.** `work-tracker.ts` `deliver`: the `announced` check runs before `await this.deps.setBadge('RUN', ...)`, while `delivering` is still true until `finally`. A `content-ready` arriving during `setBadge` sets `announced` and is never checked -> falls back to the progress deadline. Set `work.delivering = false` (or re-check `announced`) after the badge. Milliseconds-wide.

**R-3. Dead code.** `WorkTracker.clear()` has no production caller any more (only `test/work-tracker.test.ts:154`). Remove it or keep it test-only knowingly.

## The 7 mandatory constraints (plan.md "Ràng buộc bắt buộc")

1. Isolated world: manifest unchanged. OK.
2. reCAPTCHA: untouched. OK.
3. Headers / DNR: untouched. OK.
4. No Flow RPC: no network code added. OK.
5. `chrome.debugger` with Input methods only, Flow tab only: `guardInput` wraps the existing allow-listed sender; `withInputDebugger` still rejects non-Flow URLs and non-Input methods. OK.
6. Stop on warnings: `locate` still raises the warning with the run's ids; `guard()` unchanged; warning stays a terminal for `endIf`. OK.
7. One unit at a time, gap, credit check before click: server side unchanged and OK. **Content side violated transiently by I-A** (an abandoned run overlaps the next one and can alter the composer after its cost was read).

## Recommended actions
1. I-A: abort-aware per-run clock + gated downloads + bounded-grace serial queue; add a test.
2. R-1..R-3 at leisure.

## Plan follow-ups
I-1, I-2, N-1, N-3, N-5 from `261204-0213-code-review-tab-loss.md` complete. N-4 complete for keying; its "hung run blocks later delivery" part needs I-A's rework. sw-doctor rows match the behaviour.

## Unresolved questions
- Does Flow's Generate button act on `mousedown`/`pointerdown`? If so, the withheld release does not prevent the submission (still single, intent recorded); only matters for wording.

Status: DONE_WITH_CONCERNS
Summary: blocking 0, important 1, nit 3. All six target fixes verified; no double-submit or click-after-abort path; gates green (482 tests, lint, typecheck).
Concerns/Blockers: I-A (abandoned run overlaps the next unit in the same Flow page; constraint 7).
