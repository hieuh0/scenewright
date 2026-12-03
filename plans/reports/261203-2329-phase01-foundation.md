# Phase 01 report: foundation

Date: 2026-12-03. Status: done.

## What was built

- pnpm workspace (pnpm 12, Node >= 22): `apps/server`, `apps/extension` and
  `apps/dashboard` (placeholders with passing build, test, lint and typecheck),
  and `packages/shared`. TypeScript 6 strict (`NodeNext`), ESLint 10 flat config
  with type-checked rules, and Vitest 5.
- Root scripts: `build`, `test`, `lint`, `typecheck`. `test`, `lint` and
  `typecheck` build `@scenewright/shared` first, because the other packages
  consume its `dist`.
- `packages/shared`: zod schemas and inferred types for project, entity, video,
  scene (ROOT, CONTINUATION and INSERT chains, vertical and horizontal slots),
  request, provider job (with `driver: 'agent' | 'click'`, default `agent`),
  material, active project and model catalog.
- `apps/server`: Fastify 5 with better-sqlite3. It runs numbered SQL migrations
  (`src/db/migrations/NNN-name.sql`, recorded in `schema_migration`, each applied
  in its own transaction). `buildApp({ dbPath, logger?, extraRoutes? })` is the
  factory, and `src/index.ts` listens on `127.0.0.1:${SCENEWRIGHT_PORT:-8787}`
  with the database at `${SCENEWRIGHT_DB:-~/.scenewright/scenewright.db}`.
- Routes are split one file per resource in `src/routes/`. They are registered
  from the `routeModules` list in `src/routes/index.ts`, so a later phase adds one
  file and one line there.

## API

| Method and path | Purpose |
|---|---|
| `GET /health` | Liveness check, including the database |
| `GET /projects?status=`, `POST /projects` | List projects, or create one (optional `entities[]`, created atomically) |
| `GET/PATCH/DELETE /projects/:id` | Read, edit or delete; deletion cascades |
| `GET/POST /projects/:id/entities` | List the project's entities, or create one with its profile built |
| `PUT/DELETE /projects/:id/entities/:entityId` | Link or unlink an existing entity |
| `GET/PATCH/DELETE /entities/:id` | Read, edit (raw fields; a rename re-slugs) or delete |
| `GET/POST /projects/:id/videos` | List videos, or create one (appended by default) |
| `GET/PATCH/DELETE /videos/:id` | Read, edit or delete a video |
| `GET/POST /videos/:id/scenes` | List scenes, or create one (scene prefix, chain rules, INSERT shift) |
| `DELETE /videos/:id/scenes?source=system\|user` | Bulk-remove scenes from one source, then renumber |
| `GET/PATCH/DELETE /scenes/:id` | Read, edit or delete a scene |
| `GET/PUT/DELETE /active-project` | Explicit choice, else the newest project |
| `GET/POST /materials`, `GET/DELETE /materials/:id` | 13 built-in materials plus custom ones (at most 50) |
| `GET/PATCH /models` | Flow model catalog by UI label, and persisted defaults |

Errors come back as `{ error, details? }`. Invalid input returns 400, a missing
resource 404, and a slug, material or constraint conflict 409.

## Decisions

- **Bug fix, double period.** `asSentence()` ends the description with exactly
  one terminator (`.`, `!` or `?`) before " Story context" and in the image
  prompt prefix.
- **Bug fix, character descriptors.** Each built-in material keeps Flow Kit's
  `style_instruction` verbatim and adds an optional
  `environment_style_instruction`. Characters, creatures, troops and factions get
  the full text. Locations and props (`visual_asset`) get the environment
  variant. Eight materials have one: 3d_pixar, anime, ghibli, stop_motion,
  minecraft, comic_book, claymation and lego. Custom materials can supply one
  too. Negative prompts are unchanged; for example, claymation's "NOT smooth
  skin" is an exclusion, not a descriptor.
- **Parity evidence.** `test/fixtures/flowkit-golden.json` is the output of Flow
  Kit's own `_build_character_profile` and `materials.py`, produced by
  `generate-flowkit-golden.py`. The script reads Flow Kit as text and writes
  nothing to the Flow Kit tree. It covers 47 cases. 28 of them are
  byte-identical, including the characters in all 13 materials. The others
  differ only by the two fixes.
- **Single-entity creation** builds `description` and `image_prompt` from the
  project's story and material, exactly as creation together with the project
  does.
- **Project deletion** cascades through SQLite to videos, scenes, links and
  requests. It also deletes entities that are no longer linked to any project.
  Entities shared with another project are kept.
- **Scene chain rules.** A ROOT scene has no parent. A CONTINUATION needs a
  parent in the same video, and no cycles are allowed. Deleting a parent turns
  its CONTINUATION children into ROOT scenes. Without `display_order`, a new
  scene or video goes to the end; Flow Kit used 0.
- **Scene prefix.** The material's `scene_prefix` is prepended on create, as in
  Flow Kit. It is not prepended on PATCH, which also matches Flow Kit.
- **Active project and model defaults** live in a new `app_state` table instead
  of a JSON file.
- **Model catalog.** Flow Kit's model set is mapped to Flow UI labels. Only
  "Nano Banana 2.1" and "Omni 1.2 Flash" are marked `verified_in_ui` (seen in
  the 03/12 probe). The other labels need checking during phases 03 to 05.
  Defaults follow Flow Kit: Nano Banana Pro and Veo 3.1 Lite.
- **Removed.** Flow Kit's legacy `style` field, `flow_project_id` and
  `tool_name` on project creation, and every Flow RPC path.

## Verification

`pnpm install && pnpm -r build && pnpm -r test && pnpm -r lint && pnpm -r typecheck`
pass from the repo root: 131 server tests and 5 shared tests. The built server
was smoke-tested on a temporary port and database, then stopped.

## Open questions

- Should a project's entity prompts be rebuilt when its story or material
  changes? Flow Kit did not rebuild them, and this phase does not either.
- The unverified Flow UI model labels still need confirming.
