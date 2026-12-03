# Fixes for the recheck nits NEW-1 to NEW-6

Date: 2026-12-04 (Asia/Saigon). Source: `261204-0139-code-review-recheck.md`. Branch `main`, commits `ff700d8..c2c6b56` on top of `da76ab1`.

## Gate
`ak host gate -- sh -c 'pnpm install && pnpm -r build && pnpm test && pnpm lint && pnpm typecheck'`: exit 0.
- Tests: 444 passed (shared 23, dashboard 17, extension 114, server 290). Before these fixes there were 420.
- The extension build passed its constraint scan.
- Lint and typecheck are clean.
- No processes were left running.

## Finding, commit and test

| Finding | Commit | Fix | Regression test |
|---|---|---|---|
| NEW-1: a duplicate intent stalled the queue for about 300 s | `c2c6b56` fix(queue) | See NEW-1 notes below the table. | `apps/server/test/queue-coordinator.test.ts`: "a duplicate submit intent keeps the first submit running, with its lease, and never resubmits", and "a duplicate send intent keeps the sent batch active". `apps/extension/test/refusal.test.ts` |
| NEW-2: the pairing hint could recommend a hostile id | `50a996a` fix(server) | See NEW-2 notes below the table. | `apps/server/test/request-security.test.ts`: "trusts no extension until the user pairs one, and lists seen ids only as unverified", and "records and suggests no refused id once an extension is paired" |
| NEW-3: an aliased `fetch` passed the scanner | `ff700d8` fix(extension) | See NEW-3 notes below the table. | `apps/extension/test/constraints.test.ts`: 8 new failing fixtures (7 of them failed before the fix), plus a passing fixture for the legitimate patterns. The real extension still passes. |
| NEW-4: an unpaired extension showed "server not reachable" | `50a996a` (server endpoint) and `7c613e9` fix(extension) (badge) | See NEW-4 notes below the table. | `apps/extension/test/pairing-hint.test.ts`, and `request-security.test.ts`: "tells an extension whether it is paired, without recording the id" |
| NEW-5: the dev opt-in covered only 127.0.0.1:5173 | `b3599e9` fix(server) | `SCENEWRIGHT_DASHBOARD_DEV=1` also allows `http://localhost:5173`. `sw-doctor` is updated. | `apps/server/test/dashboard-routes.test.ts`: a preflight test for both origins, and the expected list of allowed origins |
| NEW-6: a cross-origin GET with `?force=true` spawned a process | `e8902e2` fix(server) | See NEW-6 notes below the table. | `apps/server/test/review.test.ts`, "provider model catalog": cache, rate limit and shared load in flight; a missing binary is cached; a forced GET gets 400 and a cross-site POST gets 403. `apps/dashboard/test/api-client.test.ts`. `skills.test.ts` passes. |

**NEW-1 notes**
- The server marks a duplicate-intent refusal with `duplicate: true`. This is an optional field in the shared decision schemas.
- The unit stays active, and its lease is still extended.
- The background's `refusalEndsWork` keeps `current`, and so its heartbeats, when the refusal is a duplicate.
- The refused run still returns without clicking. Nothing is ever resubmitted.

**NEW-2 notes**
- Refused ids are recorded only while no extension is paired, through the env variable or the database. At most 5 are kept, and pairing clears them.
- Before pairing, `pair-extension` lists those ids as UNVERIFIED and tells the user to compare them with `chrome://extensions`. It prints no ready-to-run command with a seen id.
- After pairing, it prints only the paired id.
- The reason in the server log no longer names an id.

**NEW-3 notes**
- Outside the bundle, `fetch` and `XMLHttpRequest` may only be called or constructed where they are written, so the URL check always runs.
- The rule rejects:
  - aliases;
  - `globalThis.fetch` or `self['fe'+'tch']` used as a value;
  - destructuring;
  - `.call`;
  - passing either one as a value.
- Type queries and member names are still allowed.

**NEW-4 notes**
- New endpoint `GET /extension/pairing?id=` returns `{paired, trusted}`. It records nothing and accepts only a valid extension id.
- After a socket close, the background asks this endpoint about `chrome.runtime.id`. The badge then shows one of:
  - `PAIR`: "Scenewright extension not paired — run scenewright pair-extension <own id>";
  - "paired with another extension";
  - `OFF`: not reachable.

**NEW-6 notes**
- The refresh is now `POST /cli-providers/:provider/models/refresh`. The existing cross-origin write guard covers it.
- The GET reads the cache only and rejects query parameters.
- `ProviderCatalog` changes:
  - concurrent loads are shared;
  - empty lists and PATH lookups are cached for 30 s;
  - a forced refresh runs at most once per 30 s per provider.
- Updated to match: the dashboard client, `sw-review-video`, `sw-change-provider` and `reference/api.md`.

## Constraints
- None of the 7 constraints is weakened.
- No new path can submit to Flow twice. The NEW-1 change only stops the background from dropping a unit the server keeps active. The refused run still returns before any click, and the server's intent guard is unchanged.

## Notes
- **NEW-4 needs a live check.** Confirm that the badge shows `PAIR` in Chrome. It depends on the background `fetch` to `http://127.0.0.1:<port>`, which is already allowed by `host_permissions`.
- **The `/cli-providers/roles` GET still runs `which`.** It now goes through the 30 s cache, so a page that floods it spawns at most one lookup per binary every 30 s.
