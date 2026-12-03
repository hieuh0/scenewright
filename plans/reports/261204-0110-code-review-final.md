# Code review: Scenewright monorepo (`7070a8f..HEAD`, apps/ packages/ skills/)

Date: 2026-12-04 (Asia/Saigon). Reviewer: code-reviewer (independent; plans/reports not trusted as proof).

## Scope
- 321 files, about 37k lines added. I read the extension (manifest, background, content, flow, tools), the server queue (coordinator, repositories, migration 004, routes), the server security surface (CORS, WS origin, local-media, dashboard static, selfcheck, process spawning, CLI runner, ffmpeg builders, publishing tags) and flowkit-import.
- Checks run (through `ak host gate`): `pnpm lint` passed, `pnpm typecheck` passed, `pnpm test` gave 1 failure out of 368 tests (the statusline flake, reproduced; see I6).
- I ran probes from scratch files outside the repo against the real app or scanner: the scanner bypass, the pause wedge, the project-delete wedge, the cross-origin and DNS-rebinding requests, and the statusline race under load. I deleted the scratch files afterwards and left no processes running.

## Constraint check (the 7 mandatory rules)
These held up when I checked them in code:
- **1 (isolated world).** The manifest has no `world`, no `scripting` permission, no `web_accessible_resources` and no `externally_connectable`.
- **2 (reCAPTCHA).** No reCAPTCHA access. Captcha detection only reads the page's text.
- **3 (headers).** No `declarativeNetRequest` and no `webRequest`.
- **4 (Flow RPC).** No `batchexecute` and no fetch to Flow.
- **5 (real input).**
  - `cdp-input.ts` is the only file that calls `chrome.debugger.sendCommand`.
  - It allows only the two `Input.*` methods at runtime and refuses tabs that are not Flow tabs.
  - It never hides the infobar, and it does not re-detach after the user cancels.
- **6 (stop on warnings).** A warning pauses the queue and is stored in `app_state`. Only `resume()` clears it, and that requires `{confirm:true}`.
- **7 (one unit at a time).** Work goes out one job or batch at a time, with a random delay between units. The credit check runs before the intent is recorded.

The remaining risks are a scanner that is easy to get past (I2) and a way for web pages to reach `resume` (B1).

---

## Blocking

### B1. No Host-header check: DNS rebinding gives any website full API access, including `/queue/resume`
- **Where:** `apps/server/src/app.ts:44-61`. No `onRequest` hook checks `Host`. `apps/server/src/index.ts:5` binds to `127.0.0.1` only.
- **Verified:** with `fastify.inject`, sending `Host: evil.example:8787` and `Origin: https://evil.example` to `POST /queue/resume` with `content-type: application/json` and `{"confirm":true}` returned **200**.
- **Failure scenario:**
  1. The user visits an attacker page whose DNS name re-resolves to 127.0.0.1. The browser then treats the requests as same-origin, so CORS does not block them.
  2. The page reads `GET /queue` and calls `POST /queue/resume` after Flow showed a captcha or unusual-activity warning. That defeats constraint 6 ("only the user resumes").
  3. The same page can also:
     - read every project;
     - make ffmpeg write anywhere through the unchecked `output_path` (`/thumbnails/compose`, `/brand/video`);
     - upload any local video to the user's YouTube channel (`/youtube/channels/:c/upload`, where `video_path` is any file);
     - start AI CLI runs.
- **Fix:** add an `onRequest` hook that rejects any request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`, and returns 421 or 403. Optionally also refuse state-changing requests whose `Origin` is present but not the server's own origin or an allow-listed one.

### B2. A user pause during "prepare" jams the queue for good; Resume does not recover it
- **Where:**
  - `apps/server/src/queue/coordinator.ts:628`: `deny('queue is paused')` leaves `this.active` set.
  - `apps/extension/src/content/click-driver.ts:192` and `agent-driver.ts:107`: `if (!decision.allowed) return;` sends nothing back.
  - `apps/extension/src/background/main.ts:251-252`: the heartbeat keeps sending while `current` is set.
  - `coordinator.ts:551-553`: the heartbeat extends the lease of whatever is active.
- **Verified:** scratch test against the real coordinator:
  1. Assign job A, call `POST /queue/pause`, have the extension send `job.submit_intent` and get denied with "queue is paused".
  2. Send a heartbeat, then call `POST /queue/resume`.
  3. Result: `active` is still job A, its status stays `CLAIMED`, and job B is never assigned.
- **Failure scenario:** the user presses Pause while the extension is filling in the composer, then Resume. The queue never dispatches again. The lease never expires, because the background keeps sending heartbeats every 20 s for its stale `current`. Only an extension reconnect or a server restart clears it. The same happens for batches (`onBatchSendIntent`, line 654) and for the "intent could not be recorded" denial (lines 645 and 666).
- **Fix:** on any denial that leaves the work unstarted, release it on the server side:
  - call `requeueQueueJob` and `finishUnit()` for jobs;
  - for batches, re-queue the members and mark the batch FAILED, as `releaseActive` does.

  In addition, have the content script report a terminal message after a denial (or have the background clear `current` when it relays a denial), so heartbeats stop.

## Important

### I1. Deleting a project (cascade) while its job or batch is active jams the queue
- **Where:**
  - `004-job-queue.sql:16,60`: `ON DELETE CASCADE` on `agent_batch.project_id` and `provider_job.project_id`.
  - `coordinator.ts:315-326`: `checkLease` only releases when a lease value exists.
  - `coordinator.ts:512-520`: `activeJob` and `activeBatch` return null once the row is gone.
- **Verified:** scratch test.
  1. Assign the job, record the submit intent, then `DELETE /projects/:id` (returns 200).
  2. Send `job.failed` and run `checkLease()`.
  3. Result: `active` still points at the deleted job, so nothing else is dispatched until a reconnect or restart.
- **Fix:** in `checkLease`, release the active unit when its row is missing. Better still, refuse (409) to delete a project that has CLAIMED or RUNNING jobs, or cancel and abort them through the coordinator first.

### I2. The constraint scanner is easy to get past; a violation can ship
- **Where:** `apps/extension/tools/constraint-scanner.ts:33-49,52-61,92-106`.
- **Verified:** I put a scratch `src/content/evil.ts` plus `view.tsx` next to the real manifest. The scanner printed `PASS` while the files contained:
  - `'Runtime' + '.evaluate'` together with `chrome['debugger']['sendCommand'](...)`. The literal-only CDP regex misses it, and the `.sendCommand(` check misses bracket access.
  - `fetch(`${'https://flow.google.com'}/x`)`, which the direct-fetch regex misses.
  - `new Headers().set('Origin', …)` and `headers: { Referer: ref }` (a variable value), which the header regexes miss.
  - `document.querySelector('iframe[src*="recaptcha"]')`. It matches none of `grecaptcha`, `recaptcha/(api|enterprise)` or `recaptcha__`.
  - `insertAdjacentHTML('<script …>')`.
  - `chrome.debugger.attach({tabId})` in a file other than `cdp-input.ts`.
  - A whole `.tsx` file containing `chrome.scripting.executeScript({world:'MAIN'})`. `walk()` only matches `/\.(m?[jt]s|html)$/`, so `.tsx`, `.jsx`, `.cjs` and `.cts` are never scanned.
- **Fix:**
  - Broaden the file glob.
  - Flag any `chrome.debugger` or `chrome['debugger']` reference (and any `sendCommand` or `attach` token) outside `background/cdp-input.ts`.
  - Flag the bare token `recaptcha` (case-insensitive) everywhere except the label regex file.
  - Flag `Headers(` and `.set('Origin'|'Referer'|'Cookie'`.
  - Flag any `flow.google.com` or `google.com` string that appears near `fetch`/`XMLHttpRequest`, or simply ban `fetch` and `XMLHttpRequest` in `src/content/**`.

  Add these cases as negative fixtures in `test/constraints.test.ts`.

### I3. The default CORS allow-list gives any local Vite dev server full API access
- **Where:** `apps/server/src/dashboard/cors.ts:3,18-36`. The defaults are `http://127.0.0.1:5173` and `http://localhost:5173`, and every method is allowed.
- **Verified:** a preflight from `Origin: http://localhost:5173` got 204 with `Access-Control-Allow-Origin: http://localhost:5173`.
- **Failure scenario:** any other project the user runs on Vite's default port can call `/queue/resume {confirm:true}`, `/thumbnails/compose` and similar endpoints from the browser. That includes code from a compromised dependency.
- **Fix:** make the allow-list opt-in (empty unless `SCENEWRIGHT_DASHBOARD_ORIGINS` is set, or only while running `pnpm dev`). Alternatively, give the dashboard dev server a fixed port that is not the Vite default and document it.

### I4. The extension WebSocket accepts any Chrome extension by default, and a newcomer replaces the real one
- **Where:**
  - `apps/server/src/routes/queue.ts:28-40`: `pinnedId` is optional.
  - `coordinator.ts:148-158`: a new connection closes the old one.
  - `routes/selfcheck.ts:60` uses the same check for self-check results.
- **Failure scenario:** another installed extension connects to `ws://127.0.0.1:8787/ws/extension`. It knocks the real extension off and receives prompts and project URLs. It can then:
  - send forged `job.downloaded` paths, which `storeDownloadedFile` accepts for any media file inside `~/Downloads`;
  - forge self-check passes.
- **Fix:** pin the extension ID by default. A key in the manifest gives a stable ID; write that ID into the server config at setup. Refuse unpinned origins unless an explicit development flag is set.

### I5. The download watcher counts the first new download in Chrome as the job's output
- **Where:** `apps/extension/src/background/downloads.ts:28-30,46-50`.
- **Failure scenario:** the user saves an image themselves during the window of up to 90 s after `download-begin`. That file is reported as the job's result. The server copies it into the project and marks the job SUCCEEDED (`coordinator.ts:718-766`). Its checks (orientation, size) can pass, so the scene gets the wrong image without any error.
- **Fix:** filter `onCreated` items. Match `item.url` or `finalUrl` against the Flow and Google storage host, and/or match the expected MIME type. Ignore other downloads instead of taking the first one.

### I6. Flaky `statusline.test.ts`: a real timing bug in `readStdin`, not just a slow test
- **Where:** `apps/server/src/statusline/statusline.ts:144-163,165-168`.
- **Verified:**
  - The full `pnpm test` failed in this review with `expected 'SW: down' to be 'Opus ctx:14% … | SW: down'`, so the Claude segment was lost and not the server segment.
  - Running the script 150 times concurrently with stdin piped gave **52 of 150** outputs of only `SW: down`.
- **Cause:**
  1. `readStdin` arms a 200 ms timer.
  2. `main()` then starts `collect()` at the same moment. Its first `fetch` lazily loads and initialises undici synchronously.
  3. On a loaded machine that synchronous work, plus the cold start, takes more than 200 ms. The timers phase then runs before the poll phase that would deliver the already-buffered stdin.
  4. The timer resolves `''`, and the Claude segment is dropped.

  This also happens in production under load: the statusline sometimes loses the model and rate-limit info.
- **Fix:** start the timeout only as a guard for "no data at all" and make it generous (1-2 s), or resolve on `'end'` alone when stdin is a pipe. Read stdin to completion before calling `collect()`. In the test, keep the end-to-end check but do not rely on a 200 ms window.

## Nits

- **N1.** `POST /queue/pause` and `POST /selfcheck` accept a cross-site POST with no body. The schemas allow `{}`, and `parseInput` turns `undefined` into `{}`. I verified that pause returns 200 for a foreign Origin. Any website can pause the queue or open a Flow tab through the self-check. This is a nuisance, not a safety problem. Fix: require `content-type: application/json` for every write route, which forces a preflight.
- **N2.** `coordinator.ts:551-553`: the heartbeat ignores `job_id` and `batch_id` and extends whatever is active. A stale `current` in the background, for example after a credit-ceiling denial (line 638-641, where content sends nothing), extends the next unit's lease. Fix: only extend when the IDs match `this.active`.
- **N3.** A pause caused by a warning (`coordinator.ts:615-622`) does not send `abort`. The background only sets a badge on `queue.paused` (`main.ts:91-93`). When the warning came from somewhere other than the running driver (the self-check, which sends from `main.ts:229`), the content driver keeps navigating and downloading in Flow until its own `guard()` sees the warning. Fix: send `abort` for the active unit when pausing for a warning.
- **N4.** `click-driver.ts:191-195` and `main.ts:153-165` do not re-check `guard()` between the server's approval and the real click. There is a 400 ms sleep plus a locate step in between. Fix: have the content script check `page.restriction()` while answering `locate`, and refuse to return a rect while a warning is visible.
- **N5.** `coordinator.ts:833-836`: when a batch times out, every missing prompt is re-queued as `click` right away, while Flow Agent may still be generating. Late agent results then become extras, so credits can be spent twice. The plan allows re-queuing to click. Consider waiting, or reconciling once more before re-queuing when `timed_out`.
- **N6.** `ThumbnailComposeSchema`, `BrandVideoSchema` and `output_path` (`publishing/thumbnail.ts:83`, `publishing/brand.ts:100`) are never resolved or checked. A relative path is written relative to the server's working directory. A value starting with `-` is read by ffmpeg as an option, because it is the last argument after `-y`. Fix: `resolve()` the path and require it to be absolute and to have a media extension.
- **N7.** `click-driver.ts:146-150`: an upload that fails after its intent was recorded is reported as `PREPARE_FAILED` (phase is still `prepare`). That hides the fact that Flow may have the file. Fix: set `phase = 'after_submit'` before `uploadFile`.
- **N8.** `coordinator.ts:656-659`: the batch credit check compares the cost of one image (the estimate, since `visible_cost` is always null for the agent driver) with the lowest per-job ceiling. Nothing bounds the batch total. This is acceptable under the plan's per-job wording; it is worth a config `max_credits_per_batch`.

## Checked and correct
- **Submit intent before click:**
  - `recordSubmitIntent` and `recordBatchSendIntent` are conditional updates that succeed once, the batch one inside a transaction.
  - `requeueQueueJob` refuses once an intent exists.
  - `liveJobsWithoutIntent` excludes jobs that have an intent.
  - Reconcile paths (`job.reconcile`, `batch.reconcile`) are denied any intent (`active.reconcile`), and the content side never clicks on reconcile.
- **Lease and heartbeat.** All mutations go through the single `enqueue` chain, so there are no interleaving races inside the process. The watchdog also goes through that chain.
- **Batch verification.** Mismatched and missing prompts become FAILED and get a `click` copy (`retry_of` set). Extras are flagged and never deleted. Media IDs already known in Flow are filtered out.
- **`/local-media`** serves only paths stored in the DB, and only media extensions. `/dashboard/*` uses `resolveInside` with decoding and NUL rejection.
- **`storeDownloadedFile`** requires an absolute path, resolves it with `realpath`, checks it is inside the download roots, and copies without overwriting (`COPYFILE_EXCL` plus a hash comparison).
- **Process spawning** never uses a shell (`media/process.ts`). Input paths go through `requireFile`, which makes them absolute. Concat-list quoting follows ffmpeg's rules. AI CLI prompts are separate argv entries.
- **flowkit-import** opens the source with `readonly: true` and `query_only=ON`, backs it up with the backup API and runs `quick_check` before reading, and imports each project in its own transaction.
- **Migration 004** copies every column of `provider_job` from 001, and nothing referenced the old table.
- **Tag limit** (`publishing/tags.ts`): it counts code points, adds 2 for quoted tags with spaces plus commas, drops duplicates case-insensitively, and drops tags that overflow while still trying later ones.

## Out of scope (not part of the brief)
- `resolveInside` (`dashboard-static.ts:27-37`) does not follow symlinks. That only matters if someone places a symlink inside `apps/dashboard/dist`.

## Unresolved questions
1. Warning detection (`flow-page.ts:60-70`) reads only the main document's `body` text. A reCAPTCHA challenge shown only inside its cross-origin iframe, with no accompanying text, would not be detected. Detecting it by the presence of an `iframe[title*="reCAPTCHA" i]` element (reading only the attribute, not the frame) could stay within constraint 2. Can this be confirmed during the live acceptance run?
2. Conversely, could a permanent "protected by reCAPTCHA" notice on Flow match `labels.restriction.captcha` (`/captcha|…/i`) and pause the queue on every job? This needs to be checked against the live DOM.

Status: DONE_WITH_CONCERNS
Summary: 2 blocking (DNS rebinding reaches `/queue/resume` and file-writing endpoints; a user pause during prepare jams the queue), 6 important (project-delete jam, scanner gaps, default CORS for :5173, unpinned extension WebSocket, download attribution, statusline stdin race reproduced 52 of 150), 8 nits.
Concerns/Blockers: B1 and B2 should be fixed before live acceptance; B2 is reachable through normal use of Pause.
