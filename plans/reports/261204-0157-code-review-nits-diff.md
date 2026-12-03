# Code review: fixes for NEW-1..NEW-6 (`da76ab1..c2c6b56`)

Date: 2026-12-04 (Asia/Saigon). Reviewer: code-reviewer (independent).

## Scope and checks

- **Diff:** 6 commits (`ff700d8`..`c2c6b56`), 27 files, +542/-71. The commits touch:
  - the coordinator's intent handling;
  - the extension background, plus the new `refusal.ts` and `pairing-hint.ts`;
  - the extension pin repository, the pair CLI, and the queue and reviews routes;
  - `ProviderCatalog`, CORS, the scanner, the shared schema, the dashboard client and the skills docs.
- **Gates** (at HEAD `c2c6b56`, run through `ak host gate`):
  - `pnpm test`: 444/444 passed (shared 23, dashboard 17, extension 114, server 290).
  - `pnpm lint`: clean.
  - `pnpm typecheck`: clean.
- **Probes:** I ran 12 alias and bypass files through the scanner, using a copy of the extension in the scratchpad. The scratchpad is deleted, no processes were left running, and the real extension still gives `PASS`.

## Finding status

| # | Status | Evidence |
|---|--------|----------|
| NEW-1 Duplicate intent strands the unit | **Fixed** | See NEW-1 notes below the table. |
| NEW-2 Pairing hint recommends a hostile id | **Fixed** | `recordUnpairedExtension` returns early when a pairing exists (`extension-pin-repository.ts:44`). `pinExtension` clears the list. The CLI prints only the paired id once one exists. Before pairing it lists at most 5 ids marked UNVERIFIED, with no ready-to-run command (`pair-extension-cli.ts:31-42`). The refusal reason no longer echoes the id either. Tests cover both states. |
| NEW-3 Aliased `fetch` | **Fixed for the reported case; residual gaps** (see N-A) | `const f = fetch`, destructuring, `.bind`, `[fetch][0]`, `(0, fetch)`, `{ fetch }` and `export default fetch` are all caught now. Three probes still pass; see N-A. |
| NEW-4 Wrong badge when not paired | **Fixed** | See NEW-4 notes below the table. |
| NEW-5 `localhost:5173` | **Fixed** | `cors.ts:5,22`: both dev origins are added only under `SCENEWRIGHT_DASHBOARD_DEV=1`, and are tested. `localhost:5174` is still refused. |
| NEW-6 A GET spawns a process | **Fixed** | See NEW-6 notes below the table. |

**NEW-1 notes (duplicate intent)**
- **Server:**
  - `coordinator.ts:714-716` and `748-750`: a duplicate now replies `allowed:false, duplicate:true`. It does not release or finish the unit, and it does not touch the database.
  - The check comes after `activeJob`/`activeBatch`, after the `reconcile` guard and after the pause check, so it is reachable only for the active, non-reconcile unit.
- **Extension:**
  - `refusal.ts` keeps `current`, and so its heartbeats, only when `duplicate === true`.
  - The refused run still gets `allowed:false` through `decisions`, and both drivers `return` without clicking (`click-driver.ts:139,188`, `agent-driver.ts:106`).
- **Schema:** `flow-job.ts` adds `duplicate: z.literal(true).optional()`, so an older extension ignores the field and falls back to the old behaviour. Nothing breaks.
- **Tests:** a server test covers lease extension after a duplicate, plus taking the first run's result and moving on. `refusal.test.ts` covers the extension side.

**NEW-4 notes (pairing badge)**
- `onServerClose` sets the generic badge, then probes `GET /extension/pairing?id=<own chrome.runtime.id>`, with a 3 s timeout.
- The badge changes only when the answer is valid. It shows PAIR for "not paired" and for "paired with another id".
- A stale probe cannot overwrite a newer close or an open link (`closeProbe`, `link.open`).
- The host permission `http://127.0.0.1/*` covers any port, so the fetch from the background works without CORS.

**NEW-6 notes (process spawning)**
- The GET takes no query any more (`strictObject({})`), so `?force=true` gets 400.
- A refresh is now `POST /cli-providers/:provider/models/refresh`. The cross-origin write guard covers it (tested: 403 for a foreign origin).
- The refresh is rate-limited to one load per provider per 30 s, and loads already in flight are shared.
- `which` lookups are cached for 30 s, which also bounds the cross-origin-fireable `GET /cli-providers/roles` (3 × `which` per 30 s).
- The dashboard sends the refresh POST with no body, so it avoids Fastify's empty-JSON-body 400.

## Double submit to Flow: trace

I found no path that submits a job or a batch twice.

**What a duplicate intent can and cannot do**
- A duplicate is refused before `recordSubmitIntent`/`recordBatchSendIntent`. A refused run never reaches `realClick` or `pressEnter`.
- The duplicate branch neither re-queues nor releases. The job keeps `submit_intent_at` and stays active. Only `releaseActive` decides between `requeueQueueJob`, which keeps its `submit_intent_at IS NULL` guard, and `releaseForReconcile`; that logic is unchanged.

**How a second run of the same assignment could arise**
- Content runs are serialized (`content/main.ts:125` `work = work.then`).
- A second run of the same assignment can arise only from a double `deliver()`: the assign message and `tabs.onUpdated` racing while `tabId === null`.
- That second run starts only after the first run returned. In practice the first run has then sent a terminal message, so the second run gets "not the active job" (no `duplicate` flag) and `endRefused` is a no-op because the ids differ.
- If two intents were ever in flight at once:
  - `awaitDecision` supersedes the first resolver (`allowed:false`);
  - the second run receives the first reply (`allowed:true`);
  - the duplicate reply finds no resolver.

  That is still exactly one click.

**Reconnects**
- A service-worker restart is a new connection. `connect()` calls `dropConnection`, which leads to `releaseForReconcile`, and the new link gets `job.reconcile`. A reconcile run never sends an intent, so the duplicate branch cannot run.

## The 7 mandatory constraints

None is weakened.

- **1-4 (isolated world, no reCAPTCHA access, no header changes, no Flow RPC):**
  - The manifest is unchanged.
  - The scanner is stricter: the new `DIRECT_ONLY` rule. The real extension still gives `PASS`.
  - The new background `fetch` goes only to `serverBaseUrl` (`http://127.0.0.1:<port>`).
- **5 (real input):** `cdp-input.ts` is untouched.
- **6 (stop on warnings):** pause and warning handling is unchanged. The pause check still comes before the duplicate check.
- **7 (one unit at a time):** the duplicate branch keeps the unit active, which strengthens this rule rather than weakening it.

## GET /extension/pairing: can it leak or be abused?

- **What it returns:** `{paired, trusted}` booleans only. The id is checked against `[a-p]{32}` (anything else gets 400). Nothing is written, and the endpoint costs one `app_state` read.
- **Web pages:**
  - GET is a safe method, so the CORS hook passes it, but it adds no `Access-Control-Allow-Origin` header. A cross-origin page cannot read the answer.
  - DNS rebinding is stopped by the root host guard.
  - Even when readable, the answer reveals only "a pairing exists" and "is id X the paired one".
- **Other extensions:**
  - An extension with a 127.0.0.1 host permission can read it, but the WebSocket trust comes from the Chrome-set `Origin`, so knowing the paired id gives an attacker nothing.
  - A hostile extension can only change its own badge, not Scenewright's, because the probe uses Scenewright's own `chrome.runtime.id`.
- **Verdict:** no leak and no abuse vector.

## NEW-6 caching: can stale data be dangerous?

No. The worst cases:

- **A stale "installed".** After `agy` is uninstalled, `validateRoleEntry` still accepts the role for up to 30 s. The review run later fails when it spawns the CLI, which is already handled as a `CliProviderError` (502).
- **A stale "not installed".** After `agy` is installed, the roles page shows `installed:false` for up to 30 s.
- **A stale model list.** The cached list lasts up to 5 min. A newly added model could be rejected with 400 until the user refreshes.
- **A cached empty list.** An empty list (or a failed `agy models`) is cached for 30 s. It means "unknown", so validation accepts any slug.

None of these submits, spends credits or exposes data.

---

## New findings

### Blocking
None.

### Important
None in the diff.

### Nits

**N-A. The scanner's call-site URL check and its new alias check disagree on computed member names, so `x[name](url)` escapes both.**
- **Where:**
  - `apps/extension/tools/constraint-scanner.ts:219` resolves the name through `staticText(..., scope)`.
  - The call-site check at `:220-224` only accepts a *literal* element key.
- **Scenario:** `const n = 'fe' + 'tch'; (globalThis as any)[n]('https://labs.google/x')` gives **PASS**:
  - the alias check sees a direct call, so it does not flag it;
  - the URL check sees no `fetch` name, so the URL is never checked.
- **Other probes that pass:**
  - `Reflect.get(globalThis, 'fetch')(url)`;
  - `g[Object.keys(g).find(...)](url)`.

  Those are undecidable in general.
- **Fix:**
  - Resolve `method` with `staticText(callee.argumentExpression, scope)` in the call-site branch, the same way the alias branch does.
  - Optionally, outside `cdp-input.ts`, flag in background code `Reflect.get`/`Reflect.apply` on `globalThis`/`self`, and element access on `globalThis`/`self`/`window` whose key is not static.
- **Severity:** a nit, because this is defense-in-depth against the project's own code.

**N-B. A forced refresh can join a plain load already in flight and return its result without the fresh PATH lookup.**
- **Where:** `cli-providers.ts:221-223`. `load()` reuses `loading.get(provider)` whatever its `fresh` flag was.
- **Scenario:** the roles page triggers `listModels` and the user clicks refresh at the same moment. The refresh gets the non-fresh result, and then any refresh within 30 s returns that same cached result.
- **Impact:** none beyond UX.
- **Fix:** accept it as is, or chain one fresh load after a non-fresh load in flight.

**N-C. A dead `extension.refused_id` row is left in `app_state` by the key rename.**
- **Where:** `extension-pin-repository.ts:5`.
- **Impact:** harmless, but the old hostile hint id stays on disk.
- **Fix:** optionally `DELETE` it in `pinExtension` or in a migration.

---

## Outside this diff: an existing risk seen while tracing NEW-1 (not caused by it)

**P-1. A Flow tab that is closed or reloaded mid-job can stall the queue indefinitely, and `sw-doctor.md` says the watchdog will release it.**
- **Where:**
  - `apps/extension/src/background/main.ts:252-254`: `tabs.onUpdated` re-delivers only when `current.tabId === null`, and there is no `tabs.onRemoved` handler.
  - The heartbeat (`main.ts:285`) is sent whenever `current` is set.
  - `checkLease` (`coordinator.ts:326`) is the only server-side deadline.
- **Scenario:**
  1. The job is submitted, and then the user reloads or closes the Flow tab.
  2. The content run, including its `timeout_s` timer, dies.
  3. The background keeps `current` (with its `tabId` set) and heartbeats every 20 s.
  4. The lease never expires, and nothing reconciles the job until the service worker or the server restarts.
- **Same path:** the "Reload the Flow tab so Scenewright can reach it" badge (`main.ts:94`) leaves `tabId` set, so the reload it asks for never re-delivers the work.
- **Not a double submit, and not caused by NEW-1:** NEW-1 only applies this existing heartbeat behaviour to the duplicate case, which I could not reach with the first run already dead.
- **Fix:**
  - Clear `tabId` on `tabs.onRemoved` and on a navigation or reload of the work's tab.
  - Re-deliver as reconcile when the submit already happened: ask the server for `job.reconcile`, or stop heartbeating so that lease expiry leads to `releaseForReconcile`.
  - Optionally, add a server-side absolute deadline of `timeout_s` plus a margin per unit.
- **Severity if tracked separately:** important. It is a liveness problem, not a safety one.

## Unresolved questions
- P-1: should a tab reload after submit lead to reconcile (the safe choice) or wait for the user? That is a product decision. Either way the doctor doc should match.

Status: DONE
Summary: All 6 findings are fixed (NEW-3 with residual scanner gaps). New in the diff: 0 blocking, 0 important, 3 nits (N-A scanner computed-key gap, N-B refresh joins a non-fresh load, N-C stale app_state key). No double submit path found, and none of the 7 constraints is weakened. 444/444 tests pass; lint and typecheck are clean.
Concerns/Blockers: P-1 (existing, outside the diff): closing or reloading the Flow tab mid-job keeps heartbeats alive and stalls the queue indefinitely. It is worth a separate fix before the live acceptance run.
