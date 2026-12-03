# Code review recheck: fixes for 261204-0110 (`9d391c8..da76ab1`)

Date: 2026-12-04 (Asia/Saigon). Reviewer: code-reviewer (independent; `261204-0112-fix-review-findings.md` not used as proof).

## Scope and checks
- **Fix diff:** `git diff 9d391c8..da76ab1` covers 50 files, +1581/-167. The fix commits run from `70f176b` to `36a9a6f`; `da76ab1` is docs only.
- **Code read:**
  - host guard, CORS/origin hook, extension pin repository, pair CLI, WebSocket `verifyClient`, self-check result route;
  - the whole coordinator dispatch/release/refuse/defer path and the batch/job repositories;
  - extension background (`main.ts`, `downloads.ts`, `cdp-input.ts`), the content drivers and `content/main.ts`;
  - the constraint scanner, `checkedOutputPath`, statusline.
- **Gates** (run through `ak host gate`):
  - `pnpm test`: 420/420 passed (shared 23, extension 98, dashboard 17, server 282).
  - `pnpm lint`: 0 problems.
  - `pnpm typecheck`: clean.
- **Probes** (scratch under `/private/tmp/.../scratchpad/rereview`, deleted afterwards; no processes left running):
  - **Scanner:** I copied the real manifest and `src` and added 12 bypass files, one at a time. They covered the old I2 list plus new tricks: aliased `chrome`, `['deb','ugger'].join`, `new URL(...)`/`new Request(...)` to Google hosts, and an aliased `fetch`. 11 of 12 are caught; see NEW-3 for the one that is not. The real extension (src + dist) still gives `PASS`.
  - **Statusline:** 150 concurrent runs of `statusline.ts` with piped Claude JSON all printed the full `Opus ctx:14% rl:18%/5h 67%/7d | SW: down` (150 of 150; before the fix 52 of 150 lost the Claude segment).

## The 7 mandatory constraints
None of the fixes weakens any of them.

**1-4 (isolated world, no reCAPTCHA access, no header changes, no Flow RPC)**
- The manifest is unchanged.
- The scanner is now AST-based and much harder to get past. The build (`scripts/build.mjs:72`) and the tests (`constraints.test.ts`) both run it.

**5 (real input)**
- `cdp-input.ts:70-72` now spells out both `sendCommand` methods as literals. The runtime allow-list is still there.
- `chromeDebugger()` keeps every `chrome.debugger` reference inside that file.

**6 (stop on warnings)**
- Strengthened in three places:
  - `pauseForWarning` now aborts the running unit (`coordinator.ts:683`).
  - Both drivers call `run.guard()` again between approval and the input (`click-driver.ts:190`, `agent-driver.ts:108`).
  - `locate` refuses to return a rect while a restriction is visible (`content/main.ts:99-106`).
- Resume still requires the user (`{confirm:true}`), and web pages can no longer reach it (B1).

**7 (one unit at a time)**
- Unchanged. `refuseActive` and `dropIfDeleted` go through `finishUnit()`, so the random delay still applies.

**No double submit to Flow.** I traced every new refuse, re-queue and defer path. I found no path where a unit whose intent was recorded goes back to `QUEUED`:
- `requeueQueueJob` keeps its `submit_intent_at IS NULL` guard.
- Batch members get `submit_intent_at` inside `recordBatchSendIntent`, so `liveJobsWithoutIntent` never touches deferred batch jobs.
- Deferred jobs keep `batch_id`, so `jobsNeedingReconcile` skips them. Only `batchesNeedingReconcile` picks them up.
- Content drivers `return` on any denial and never click.
- The only intent denial that does not release the unit is a duplicate intent, and the first submit stands there.

---

## Old findings: status

| # | Status | Evidence |
|---|--------|----------|
| **B1** DNS rebinding | **Fixed** | See B1 notes below the table. |
| **B2** Pause during prepare jams the queue | **Fixed** | See B2 notes below the table. |
| **I1** Project delete jams the queue | **Fixed** | See I1 notes below the table. |
| **I2** Scanner bypasses | **Fixed** (one minor residual, NEW-3) | AST walk, wider file glob (`.tsx/.jsx/.cjs/.cts/.mjs`), `debugger`/`sendCommand` banned outside `cdp-input.ts`, bare `recaptcha` banned, `Headers.set/append`, header objects, `chrome` aliasing/computed access, Google hosts through concatenation, templates, variables and `new URL/Request`, and network globals in page code. 28 new negative fixtures. My probes: 11 of 12 caught. |
| **I3** Default CORS for :5173 | **Fixed** | `cors.ts:16-24`: the list is empty by default. `SCENEWRIGHT_DASHBOARD_DEV=1` adds `http://127.0.0.1:5173`; otherwise origins come only from `SCENEWRIGHT_DASHBOARD_ORIGINS`. Tested: `localhost:5173` gets 403. |
| **I4** Any extension can take the socket | **Fixed** | See I4 notes below the table. |
| **I5** First download taken as the result | **Fixed** | See I5 notes below the table. |
| **I6** Statusline stdin race | **Fixed** | `statusline.ts:149-178`: stdin is read to `end` before `collect()`, with a 2 s guard only. Probe: 150 of 150 runs correct. |
| **N1** Bodyless cross-site POST | **Fixed** | `cors.ts:56-62`: any non-GET/HEAD/OPTIONS request with a foreign `Origin` (including `null`) gets 403 before routing, body or not. Same-origin, the paired extension and requests without an `Origin` pass. |
| **N2** Stale heartbeat extends the next unit | **Fixed** | `extendLeaseFor` (`coordinator.ts:369-374`) checks the id. The background also clears `current` on a denial (`main.ts:128-135`). Tested. |
| **N3** Warning pause does not abort | **Fixed** | `coordinator.ts:683` calls `abortActive` before `releaseActive`. Tested with a self-check warning that has no job id. |
| **N4** No warning re-check before the click | **Fixed** | `run.guard()` runs after the decision in both drivers, and `locate` checks for a restriction (`content/main.ts:99-106`). |
| **N5** Batch timeout re-queues to click immediately | **Fixed** | See N5 notes below the table. |
| **N6** Unchecked `output_path` | **Fixed** | `publishing.ts:45-57`: the path must be absolute and inside `outputRoot()` (after `resolve`), with a `.png`/`.mp4` extension. A leading `-` cannot pass the absolute-path check. Tests added. Minor: symlinks inside the output root are not resolved (local-only risk now that B1 is fixed). |
| **N7** Upload failure after intent reported as PREPARE_FAILED | **Fixed** | `click-driver.ts:140-147`: the phase is set to `after_submit` before `uploadFile`, and a failure is reported as `NOT_ACCEPTED` with guidance. |
| **N8** No batch-total ceiling | **Fixed** | `max_credits_per_batch` (default 500) is in the schema and the defaults. `creditCheck` uses cost times count. An existing stored config merges with the defaults (`queue-state-repository.ts:66-70`), so the new required field does not break old databases. Tested. |

**B1 notes (DNS rebinding)**
- `http/host-guard.ts`: a root `onRequest` hook runs before every route, WebSocket upgrades included.
- `index.ts:19` passes the real port, so `Host` must be `127.0.0.1|localhost|[::1]:<port>`; anything else gets 421.
- A refused upgrade socket is destroyed after the reply.
- Tests cover a rebound `/queue/resume` (421), a foreign port, and a WebSocket upgrade with a foreign Host (421).
- Legitimate callers still work:
  - The extension uses `ws://127.0.0.1:<port>` and `fetch('http://127.0.0.1:<port>/…')`.
  - The CLI (`cli.ts:108`) and the statusline (`statusline.ts:44`) use `127.0.0.1:<port>`.
  - The served dashboard is same-origin.

**B2 notes (pause during prepare)**
- `refuseActive` (`coordinator.ts:697-700`) calls `releaseActive` and `finishUnit` in three cases:
  - "queue is paused", for both jobs and batches;
  - "intent could not be recorded", for both jobs and batches.
- What a release does:
  - A job without an intent returns to `QUEUED`.
  - A batch without an intent is marked `FAILED` and its members return to `QUEUED`.
- The background's `endRefused` (`main.ts:105,110,128-135`) clears `current`, so heartbeats stop.
- Tests:
  - pause → intent → `QUEUED`, active is null, a stale heartbeat does not re-lease, and resume dispatches again;
  - the same flow for a batch.

**I1 notes (project delete)**
- `dropIfDeleted` (`coordinator.ts:345-354`) runs in `checkLease`, `dispatch`, `activeJob` and `activeBatch`. It sends `abort` and calls `finishUnit`.
- `DELETE /projects/:id` calls `queue.kick()`.
- Tests:
  - delete during a run: abort is sent, the next job is assigned, and a late `job.failed` is ignored;
  - the watchdog drops a row that was deleted directly.

**I4 notes (extension socket)**
- No extension is trusted until one is paired. The id comes from `SCENEWRIGHT_EXTENSION_ID` or from `scenewright pair-extension <id>`, which stores it in `app_state`.
- `checkExtensionOrigin` reads the database on every check, so pairing needs no restart.
- `verifyClient` (`routes/queue.ts:134-143`) and `/selfcheck/:id/result` (`selfcheck.ts:59-61`) both use it.
- Tests: unpaired → 403, the refused-id hint, pairing, the env override, other extensions → 403.

**I5 notes (download matching)**
- `downloads.ts:44-52`: a download counts as the result only if:
  - it was not started by an extension;
  - its `startTime` is at or after `begin` (2 s skew allowed);
  - its URL or final URL is a Flow, labs, storage or googleusercontent URL (including `blob:` of those), or its referrer is Flow;
  - its MIME type is `kind/*` or generic.
- After completion the file extension must match the expected type; a file of the wrong type is skipped and the next candidate is tried.
- A test covers a user download that should be ignored.

**N5 notes (batch timeout)**
- `coordinator.ts:922-934`: after a timeout, the first pass leaves missing jobs `RUNNING` (`deferred`).
- The batch is kept `SENT` with an expired lease, so the dispatcher reconciles it next.
- `reconcileAgentBatch` waits up to `agent_timeout_s` again (`agent-driver.ts:44`, where `expected` counts every item).
- Only jobs still missing after that pass go to click. Tested both ways.

---

## New findings

### Blocking
None.

### Important
None.

### Nits

**NEW-1. A duplicate-intent denial now strands the unit until the lease expires (up to `lease_ttl_s`, 300 s by default).**
- **Where:**
  - `coordinator.ts:712` and `744`: the server returns `deny` without releasing; the unit stays active and its intent is recorded.
  - `background/main.ts:105` and `110`: `endRefused` clears `current` on every denial, so heartbeats for that unit stop.
- **Scenario:** the service worker restarts mid-job.
  1. The old content run and the re-assigned run of the same job are both in the tab's `work` chain.
  2. The old run's intent is accepted.
  3. The second run's intent gets "submit intent already recorded" → the background drops `current`.
  4. The first run is still generating, but no background heartbeat is sent for it any more.
  5. After 300 s the lease expires → `releaseForReconcile` → the real result is ignored and the job is reconciled later.
- **Impact:** nothing is submitted twice, but the queue is slower and does more reconcile work.
- **Fix:** in `endRefused`, skip clearing `current` when `reason` starts with "submit intent already recorded" / "send intent already recorded". Or have the server send a distinct reason code that the background can recognise.

**NEW-2. The pairing hint can recommend a hostile extension id.**
- **Where:**
  - `routes/queue.ts:141`: `recordRefusedExtension` runs on every refused extension connection, even after a pairing exists.
  - `pair-extension-cli.ts:33-35`: the CLI then prints a ready-to-run `scenewright pair-extension <that id>`.
- **Scenario:** another installed extension probes the socket every few seconds, so it is always the "last refused" id. A user who is troubleshooting copies the printed command.
- **Mitigation already in place:** the text says "If chrome://extensions shows this id for Scenewright".
- **Fix:** record the refused id only while no pairing exists (`check.reason` is the "No extension is paired yet" case). When a pairing exists, print only the paired id.

**NEW-3. Small scanner residual: an aliased `fetch` in background code is not checked.**
- **Where:** `tools/constraint-scanner.ts:224-225` checks only calls whose callee name is literally `fetch` or `sendBeacon`.
- **Probe:** `const f = fetch; f('https://labs.google/fx/api')` in `src/background/` gives **PASS**. Page code is still covered by the `NETWORK_GLOBALS` identifier ban.
- **Fix:** outside page code, flag the `fetch` / `XMLHttpRequest` identifier when it is used as a value (not the callee of a direct call), the same way `sendCommand` is handled (lines 232-235).

**NEW-4. An unpaired or refused extension shows "Scenewright server not reachable on 127.0.0.1".**
- **Where:** `background/main.ts:155`, in `onServerClose`.
- **Problem:** a first-time user whose server is up but not paired sees a badge that points at the wrong problem. The real reason (403 plus "run `scenewright pair-extension <id>`") appears only in the server log and in `sw-doctor.md`. A browser WebSocket cannot read the 403 body, so this is a hint problem, not a stuck state: the socket retries with backoff and connects once the user pairs.
- **Fix:** have the badge tooltip mention pairing ("server not reachable or extension not paired: run `scenewright pair-extension`"). Or show the extension's own id in the tooltip, from `chrome.runtime.id`, so the user can copy it.

**NEW-5. `SCENEWRIGHT_DASHBOARD_DEV=1` allows only `http://127.0.0.1:5173`.**
- **Where:** `cors.ts:5,23`.
- **Problem:** a developer who opens the Vite server as `http://localhost:5173` gets CORS failures on every call. This is documented in `sw-doctor.md`, but it is an easy trap.
- **Fix:** add `http://localhost:5173` under the same opt-in. It carries the same trust, because the opt-in is explicit.

**NEW-6. Cross-origin GETs stay open, and one of them spawns a process.**
- **Where:** `routes/reviews.ts:65-68`, calling `cli-providers.ts:187-195`.
- **Problem:** `GET /cli-providers/agy/models?force=true` skips the cache and runs `agy models` every time. Any web page can fire it blindly with `<img>` or `fetch(..., {mode:'no-cors'})` (the Host check passes because the page targets 127.0.0.1 directly). This is a nuisance and a resource drain, not a data leak: no CORS header is sent, so the page cannot read the answer.
- **Fix:** refuse `force=true` when a foreign `Origin` is present, or turn the forced refresh into a POST.

## Unresolved questions (need the live acceptance run)
1. **Real Flow download source.** Does it match `FLOW_MEDIA_URL` or a Flow referrer? A `data:` URL download with an empty referrer would be rejected as "no file from Flow". This is already in the checklist.
2. **Captcha detection and false positives.** These two carry over from the previous review:
   - a reCAPTCHA shown only inside its iframe, with no text on the main page, may not be detected;
   - a permanent "protected by reCAPTCHA" notice might match `labels.restriction.captcha`.

   Both are in the checklist.

Status: DONE
Summary: All 16 old findings are fixed (B1, B2, I1-I6, N1-N8), with code evidence, passing tests (420/420; lint and typecheck clean) and probes (scanner 11/12 bypasses caught, statusline 150/150). New: 0 blocking, 0 important, 6 nits. No path that submits a job twice to Flow was found.
Concerns/Blockers: NEW-1 (a duplicate-intent denial stalls the queue up to 300 s) and NEW-2 (the pairing hint can name a hostile id) are the most useful to fix before live acceptance; neither breaks a constraint.
