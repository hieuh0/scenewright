# Fix: Flow tab loss (P-1) and review nits N-A, N-B, N-C

Date: 2026-12-04 (Asia/Saigon). Base: `c2c6b56`. Source review: `261204-0157-code-review-nits-diff.md`.

## Gates

- `ak host gate -- sh -c 'pnpm install && pnpm -r build && pnpm test && pnpm lint && pnpm typecheck'`: green.
- `pnpm test` was run twice, and both runs passed: shared 24, dashboard 17, extension 130, server 298 (469 in total; it was 444).
- The constraint scanner on the real extension gives `PASS`.
- No processes were left running.

## Finding → commit → tests

| Finding | Commit | Tests |
|---|---|---|
| P-1 Flow tab closed or reloaded stalls the queue | `eeb78a2` fix(queue): give work back when its Flow tab is closed, reloaded or stalls | See the P-1 test list below the table. |
| N-A Scanner misses computed names and Reflect | `13b58d9` fix(extension): check computed fetch names and Reflect access in the scanner | `constraints.test.ts`: 8 new failing fixtures and 2 allowed lines. See the N-A notes. |
| N-B Forced refresh joins a plain load | `e94da90` fix(server): run a forced model refresh instead of joining a plain load | See the N-B notes. |
| N-C Stale `extension.refused_id` row | `55cd643` fix(server): delete the stale extension.refused_id app_state row | `migrate.test.ts`: the migration deletes that row and keeps `extension.pinned_id`. |

**P-1 tests**

- `queue-coordinator.test.ts`:
  - A tab closed before the intent puts the job back in the queue and assigns it again.
  - A tab closed after the intent only reconciles the job. A second submit is refused. Not found leads to `RECONCILE_NOT_FOUND` with "Check Flow".
  - A lost-tab report about a unit that is no longer active is ignored.
  - A sent batch whose tab is lost is reconciled, not sent again.
  - Progress deadline: a unit that only heartbeats goes to reconcile with an `abort`. Progress messages reset the deadline.
  - Progress deadline before the intent: the unit is queued again.
- `work-tracker.test.ts` (8 tests):
  - closing the tab;
  - reloading the tab (a new document);
  - the tab leaving Flow, while a page change inside Flow does not count;
  - the "Reload the Flow tab" badge path re-delivers on load complete and on content-script start;
  - a delivery triggered by two signals happens once;
  - `clearIf`.
- `agent-batch.test.ts`: the `work.lost` schema.

**N-A fixtures**

The new failing fixtures:
- `(globalThis as any)[n](url)` with `const n = 'fe' + 'tch'`;
- `Reflect.get(globalThis, 'fetch')`, and the same with a built const name;
- `Reflect.apply(fetch, …)`;
- `Reflect.construct(XMLHttpRequest, …)`;
- `Reflect.get(globalThis, pick())`;
- `g[Object.keys(g).find(…)]` through `const g = globalThis`;
- `window[name]` with a reassigned `let`.

Two lines are allowed: a static const key on `globalThis`, and `Reflect.get` on a non-global object.

**N-B tests**

In `review.test.ts`, a new test checks:
- a forced refresh runs its own `which` while a plain load is in flight;
- two forced refreshes share one load;
- the refreshed list is the one left in the cache.

The existing test now shares concurrent plain reads, not a plain read and a refresh.

## P-1 design

**Extension**

The new `background/work-tracker.ts` owns the unit of work and its tab. It sends `work.lost` and stops heartbeating when one of these happens:
- `tabs.onRemoved` fires for the bound tab;
- a new content-script document starts in the bound tab (`content-ready` with a different per-document id);
- `tabs.onUpdated` reports a URL outside `https://flow.google.com/`.

It does not use `status: loading` because Flow's in-app navigation can fire it. When a hand-over fails, the tab is unbound, so a load-complete event or a content-ready message re-delivers the work. This fixes the badge path.

**Server**

`work.lost` for the active unit calls the existing `releaseActive`:
- With no recorded intent, `requeueQueueJob` puts the job back in the queue and it is dispatched again.
- With a recorded intent, `releaseForReconcile` (or `adoptAgentBatch(null)` for a batch) hands it to the dispatcher, which reconciles it first. It is never assigned again.

The reconcile run keeps its normal window (`timeout_s`). If it finds nothing, it fails with `RECONCILE_NOT_FOUND` and the message "Check Flow and retry manually".

**Progress deadline**

- Each active unit records `progressAt`. Any driver message for that unit updates it, but heartbeats, warnings and `hello` do not.
- The 30 s watchdog checks it. After `job_timeout_s` (or `agent_timeout_s`) plus 5 min with no progress, the server sends `abort` and gives the unit back under the same intent rule.

**Safety:** the database invariant is unchanged. At most one recorded intent can exist per job or batch, and `requeueQueueJob` keeps its `submit_intent_at IS NULL` guard. None of the 7 constraints is touched: no manifest change, and `cdp-input.ts` is untouched.

## Residual notes

- A deadline hit on a *reconcile* unit sends it to reconcile again rather than failing it. This keeps a found-late result recoverable. A reconcile that actually runs and finds nothing still fails with `RECONCILE_NOT_FOUND`.
- If a reload happens while the work is still being handed over, the loss may be missed. The progress deadline covers that case.

## Unresolved questions

None.
