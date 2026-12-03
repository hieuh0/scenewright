# Code review: tab-loss fix and nits (`c2c6b56..55cd643`)

Date: 2026-12-04 (Asia/Saigon). Reviewer: code-reviewer (independent, no prior context).

## Scope and checks

- 4 commits, 16 files, +747/-77: `WorkTracker` (new), background/content wiring, `work.lost` schema, coordinator progress deadline, scanner Reflect/computed-name checks, `ProviderCatalog` fresh/plain split, migration 005, sw-doctor docs.
- Gates at `55cd643` via `ak host gate`: `pnpm test` 469/469 (shared 24, dashboard 17, extension 130, server 298); `pnpm lint` clean; `pnpm typecheck` clean; `node tools/constraint-scanner.ts` PASS on the real extension.
- Probes (scratchpad `rereview3`, deleted; no processes left): 13 scanner bypass probes; a `WorkTracker` race probe (reload during hand-over).

## Finding status

| # | Status | Evidence |
|---|---|---|
| P-1 tab closed/reloaded mid-job stalls queue | **Fixed** (one narrow residual, see I-2/N-1) | `work-tracker.ts`: `onTabRemoved` / `onTabUpdated` (URL leaves Flow) / `onContentReady` (new doc in the bound tab) send `work.lost` and drop the work (heartbeats stop). `coordinator.ts:376-383` `onWorkLost` releases only the named active unit via unchanged `releaseActive` → `requeueQueueJob` (guard `submit_intent_at IS NULL`) else `releaseForReconcile`; batches: no `send_intent_at` → jobs requeued + batch FAILED, else adopt for reconcile. Reconcile driver fails `RECONCILE_NOT_FOUND` on timeout, never clicks. Backstop `coordinator.ts:348-356`: no progress for `timeout + 5 min` → abort + same release rule. Server tests cover pre-intent requeue, post-intent reconcile + refused second intent + RECONCILE_NOT_FOUND, stale lost ignored, batch reconcile, both deadline branches. |
| N-A scanner computed name / Reflect | **Fixed for the reported cases; residual bypasses remain** (N-2) | Call-site now resolves element keys with `staticText`; `Reflect.get/apply/construct/getOwnPropertyDescriptor` naming fetch/XHR flagged; computed member of `globalThis/self/window` (and `const` aliases) flagged. My probes: the reported cases and `pick()`-keyed global access FAIL as intended. |
| N-B forced refresh joined a plain load | **Fixed** | `cli-providers.ts:230-246`: fresh never joins plain; plain may join fresh; `loadSeq`/`writtenSeq` stop an older load overwriting a newer cache entry. Test proves 2 `which` calls and fresh result cached. Worst case now 2 concurrent spawns per provider (bounded). |
| N-C stale `extension.refused_id` row | **Fixed** | Migration `005-drop-stale-extension-refused-id.sql` (numbering contiguous, copied by `build`), test asserts only that key is removed. No remaining writers of the key. |

## Double submit to Flow: trace

**No path found that submits a job or batch twice.** The load-bearing invariant is unchanged and server-side: a click/Enter happens only after an `allowed:true` decision, which is sent only after `recordSubmitIntent` / `recordBatchSendIntent` succeeds (`... AND submit_intent_at IS NULL` / `send_intent_at IS NULL`), and requeue only matches `submit_intent_at IS NULL`. So at most one recorded intent per unit, and a unit with an intent can only be reconciled. Scenarios checked:

- **Reload racing an in-flight submit.** D1 sends intent → background forwards on the WS → reload → D2's `content-ready` (needs a page load, so it is always later) → `work.lost` follows the intent on the same ordered socket. Server processes messages strictly in order (`enqueue` chain): intent recorded, then lost → reconcile. The `allowed` reply resolves D1's dead resolver; nothing clicks. If the click already landed, reconcile finds it. Correct per intended behaviour.
- **`realInput` still running when the tab reloads.** The background's single `realInput` may `locate` against D2. At most one press per allowed decision; D2 only ever receives `job.reconcile` (intent already recorded), which never clicks. Still one submission.
- **`work.lost` before the server saw the intent** (only if Chrome dispatches `tabs.onRemoved` before a runtime message the closed tab sent earlier). Server: requeue (no intent). The stale intent then either hits "not the active job" (dispatch timer not yet run) or, if the same job was re-claimed, is recorded and its `allowed` reply resolves the dead tab's resolver. The new run's own intent is then a `duplicate` refusal, so **nothing is clicked**; outcome is a false `RECONCILE_NOT_FOUND` after the deadline, not a double submit. See N-3 for hardening.
- **Progress deadline during a slow legitimate generation.** Click jobs send `job.status` every 15 s in `watchForResult` and per-download messages; even with background-tab timer throttling (≥1/min) they stay well inside `job_timeout_s + 5 min`. Agent batches send only heartbeats while waiting (not progress), but the wait is bounded by `spec.timeout_s` and detail reading by ≤30 cards (batch_size ≤10), inside the 5 min margin. If it fires anyway: after intent → reconcile only; before intent → abort reaches the tab before the reassignment, `guard()` (which runs immediately before every intent) throws `Aborted`, and a stale intent would still be capped by the single-intent rule. One exception, I-1 (config lowered mid-run).
- **Reconcile → requeue transitions.** None: `releaseActive` on a reconcile unit hits `requeueQueueJob`'s NULL guard and goes back to reconcile; batches with `send_intent_at` are adopted for reconcile.
- **Same job id re-assigned while a stale `work.lost` is in flight** (deadline release + user closes tab simultaneously): the stale lost releases the new claim; result is one more requeue, the server still accepts only one intent.

## The 7 mandatory constraints (plan.md "Ràng buộc bắt buộc")

1. Isolated world: manifest untouched; content script only adds `crypto.randomUUID()` and one runtime message. OK.
2. reCAPTCHA: untouched. OK.
3. Headers / DNR: untouched; scanner still checks. OK.
4. No Flow RPC: no new network code; scanner stricter (but see N-2). OK.
5. Real input via `chrome.debugger` on Flow tab only: `cdp-input.ts` untouched; `realInput` still uses `sender.tab` gated by the Flow-URL check. OK.
6. Stop on warnings: pause/warning paths unchanged; `work.lost`/deadline releases do not clear a pause; `dispatch` still checks it. OK.
7. One unit at a time, gap between clicks, credit check before click: release + `schedule(0)` skips `finishUnit`'s delay, but a released unit never clicked (requeue) or never clicks again (reconcile), and `nextAllowedAt` from the last real unit is kept. Credit check path unchanged. OK.

## Liveness

The queue can no longer stall forever on a dead run: every active unit is bounded by the lease (no heartbeats) or the new progress deadline (heartbeats only), and `onWorkLost`/`checkLease` both reschedule. Remaining slow paths (bounded, not infinite): I-2/N-1 (reload swallowed during hand-over, discard/`onReplaced`) fall back to the deadline (default 15 min). N-4 describes a hung-run livelock that repeats the deadline cycle rather than stalling silently.

---

## New findings

### Blocking
None.

### Important

**I-1. The progress deadline reads the *current* config, so lowering `agent_timeout_s` while a batch waits aborts a legitimate generation.**
- Where: `apps/server/src/queue/coordinator.ts:360-363` (`progressLimitMs` calls `this.config()` at check time); the driver uses `spec.timeout_s` fixed at assign (`coordinator.ts:536`).
- Scenario: batch assigned with `agent_timeout_s=3600`, sent (intent recorded). During the wait the agent driver emits only heartbeats (`agent-driver.ts:67-70`), which are not progress. User `PATCH /queue/config` to `agent_timeout_s=600`. At ~900 s after `batch.sent` the watchdog aborts the run and releases the batch for reconcile; the reconcile spec gets the new 600 s timeout, so images Flow is still rendering can end as `RECONCILE_NOT_FOUND` with credits already spent. No double submit (intent recorded), but a paid batch is falsely failed. Click jobs are not affected (status every 15 s).
- Fix: snapshot the limit when the unit becomes active, e.g. `progressLimitMs` stored on `ActiveWork` at `coordinator.ts:506/519/583/602` from the same `config.*_timeout_s` value that goes into the spec; or use `max(current, at-assign)`.

**I-2. A reload of the bound tab that is announced while the hand-over is still in flight is ignored.**
- Where: `apps/extension/src/background/work-tracker.ts:164` (`if (work.delivering || work.doc === doc) return;`) and `:129`.
- Scenario (reproduced with a probe against the real `WorkTracker`): `sendToTab` delivered to D1, the tab reloads, D2's `content-ready` arrives before the D1 answer is processed → ignored; then `work.doc = 'D1'`. Result: `work.lost` never sent, tracker keeps heartbeating a dead run. Recovery only via the progress deadline (default 10 + 5 min). Window is narrow (D2 must finish loading between D1's synchronous `sendResponse` and the background processing it plus `setBadge`), so this is close to a nit, but it is the exact P-1 scenario.
- Fix: while `delivering`, record `work.pendingDoc = doc`; after the response, if `pendingDoc !== null && pendingDoc !== response.doc` call `this.lost('tab_reloaded')`. Add a test for it.

### Nits

**N-1. Tab replaced or discarded is not detected.** `chrome.tabs.onReplaced` (prerender/instant swap) and Memory Saver discards (`onUpdated` with `discarded: true`, no `onRemoved`, no new content script until reactivation) leave the tracker bound to a dead run until the deadline. Fix: treat `onReplaced(removedId)` and `info.discarded === true` for the bound tab as `lost`.

**N-2. Scanner residual bypasses (defence-in-depth; undecidable in general).** These still PASS when placed in `src/background/x.ts` with a runtime key `n = pick()`:
- `Object.getOwnPropertyDescriptor(globalThis, n)!.value(url)` (only `Reflect.*` is checked, `constraint-scanner.ts:50,289`);
- `Reflect['get'](globalThis, n)(url)` and `const R = Reflect; R.get(globalThis, n)(url)`;
- `(globalThis.self as any)[n](url)`, `(self.globalThis as any)[n](url)`, `([globalThis][0] as any)[n](url)`, `((0, globalThis) as any)[n](url)`, `const g = (() => globalThis)(); g[n](url)` (`isGlobalObject` at `:189` accepts only identifiers);
- `Object.values(globalThis).find(...)(url)`, `Object.assign(o, globalThis); o[n](url)`.
Cheap closures: apply the Reflect rule to `Object.getOwnPropertyDescriptor(s)`/`Object.values/entries/assign` with a global-object argument; flag any `Reflect` reference that is not a direct `Reflect.<name>(…)` call; let `isGlobalObject` accept property-access chains ending in `globalThis/self/window`. The rest is accepted residual risk.

**N-3. The background forwards a submit/send intent from any Flow tab, not only the tab bound to the work.** `apps/extension/src/background/main.ts:193-196` checks only that the sender is a Flow tab. Combined with the `onRemoved`-before-message ordering above, a stale intent from a lost tab can be recorded against a re-claimed job, leaving it un-clicked until a false `RECONCILE_NOT_FOUND`. Fix: answer `{allowed:false, reason:'not the tab running this work'}` unless `sender.tab.id === work.tabId` and the ids match `work.ids()` (optionally pass and compare `doc`).

**N-4. Terminal messages and aborts are not keyed by unit.** `main.ts:188` clears whatever work is held on any terminal message from any Flow tab, and `abortCurrent` (`:106`) clears regardless of the abort's ids. With the new deadline path stale runs are more likely to exist; a late terminal from an aborted run could drop the heartbeats of the next unit (lease release, no double submit). Fix: `work.clearIf(idsOf(request.message))`. Related: the content `work` promise chain (`content/main.ts:127`) cannot be cut by `abort`, so a genuinely hung run blocks every later delivery to that document and the deadline repeats every cycle instead of surfacing a failure.

**N-5. `hasBinary` cache can be overwritten by the older lookup.** `cli-providers.ts:203`: the plain load's `which` (started before the install) can finish after the forced one and write `found:false` for 30 s; the model cache is protected by `writtenSeq` but `binaries` is not. UX only (roles page shows not installed for ≤30 s). Fix: sequence-guard `binaries` the same way, or have plain reads not write when a fresh lookup is in flight.

## Recommended actions
1. I-1: snapshot the progress limit on `ActiveWork` at assign.
2. I-2: compare a doc announced during hand-over with the doc that took the work; add a test.
3. N-3: gate intents on the bound tab/unit in the background.
4. N-1, N-4, N-2, N-5 at leisure.

## Plan follow-ups
P-1, N-A (reported cases), N-B, N-C from `261204-0157-code-review-nits-diff.md` are complete. sw-doctor table rows match the implemented behaviour.

## Unresolved questions
- Does Chrome guarantee a runtime message sent by a tab's content script is dispatched before `tabs.onRemoved` for that tab? If yes, N-3's scenario cannot occur; the hardening is still cheap.

Status: DONE_WITH_CONCERNS
Summary: blocking 0, important 2, nit 5. All four target findings fixed; no double-submit path found; 7 constraints intact; gates green (469 tests, lint, typecheck, scanner PASS).
Concerns/Blockers: I-1 (config change mid-batch triggers premature abort/reconcile) and I-2 (reload during hand-over ignored until the deadline).
