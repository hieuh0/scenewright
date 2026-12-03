---
name: sw-status
description: Show a full status dashboard for a project (server, queue, Flow link, references, scenes, jobs) or list all projects; use to see where a project stands and what to run next.
---

Show full status dashboard for a project.

Usage: `/sw-status <project_id>` or `/sw-status` (lists all projects)

## If no project_id: list all projects

```bash
curl -s http://127.0.0.1:8787/projects
```

Print table: ID | Name | Tier (`user_paygate_tier`) | Material | Status

## With project_id: full dashboard

### 1. Server health and queue
```bash
curl -s http://127.0.0.1:8787/health
curl -s http://127.0.0.1:8787/queue
```

Show: `extension_connected`, `pause.paused` (with `pause.reason` and
`pause.detail`), `active` work, `next_dispatch_at`, and job `counts`.
If the queue is paused, say so first and send the user to `/sw-doctor`; only the
user resumes it.

### 2. Project info and Flow link
```bash
curl -s http://127.0.0.1:8787/projects/<PID>
curl -s http://127.0.0.1:8787/projects/<PID>/flow-project
```

If no Flow project is linked, generation cannot start: the user creates the
project in the Flow UI and links it with `PUT /projects/<PID>/flow-project`.

### 3. Entities (references)
```bash
curl -s http://127.0.0.1:8787/projects/<PID>/entities
```

Print table:
| Entity | Type | media_id | reference_image_url | Ready? |
|--------|------|----------|---------------------|--------|

Ready = has `media_id`. `reference_image_url` is a local file path.

Also check reference titles:
```bash
curl -s http://127.0.0.1:8787/projects/<PID>/flow-assets
```
List any asset flagged `duplicate_title` (the user renames one in Flow, then
`PATCH /flow-assets/<ASSET_ID>`).

### 4. Videos + Orientation Detection
```bash
curl -s http://127.0.0.1:8787/projects/<PID>/videos
```

**CRITICAL:** Read the `orientation` field from the video response. This determines which scene fields to read:
- `HORIZONTAL` → use `horizontal_image_status`, `horizontal_video_status`
- `VERTICAL` → use `vertical_image_status`, `vertical_video_status`
- `null` → auto-detect: check first scene's fields, prefer whichever has a non-PENDING status

Set `ORI` = the detected orientation (lowercase: `horizontal` or `vertical`). Display it in the header.

### 5. For each video — scenes
```bash
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

Print table (sorted by display_order), using `${ORI}_*` prefix fields:
| # | Chain | Prompt (50 chars) | Refs | Image (${ORI}) | Video (${ORI}) |
|---|-------|-------------------|------|----------------|----------------|

Where Image/Video show: `COMPLETED`, `PENDING`, `PROCESSING`, `FAILED`
Read from: `${ORI}_image_status`, `${ORI}_video_status`

Not available in Scenewright: video upscale (Flow's UI has none), so there is no
upscale column.

### 6. Queued and running jobs
```bash
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>&status=QUEUED"
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>&status=RUNNING"
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>&status=FAILED"
```

For failed jobs show `kind`, `driver`, `error_code` and the scene or entity it
belongs to. Retrying is the user's decision (`/sw-doctor`).

### 7. Summary

Print orientation and counts: `Orientation: ${ORI}` then X/Y refs ready, X/Y images done, X/Y videos done, queue: N queued / N running / N failed.
Use `${ORI}_image_status`, `${ORI}_video_status` for counting.

Suggest next action:
- If queue paused or jobs failed → "Run /sw-doctor"
- If Flow project not linked → "Create the project in Flow, then link it (see /sw-create-project)"
- If refs missing → "Run /sw-gen-refs <PID>"
- If images missing → "Run /sw-gen-images <PID> <VID>"
- If videos missing → "Run /sw-gen-videos <PID> <VID>"
- If all done → "Run /sw-concat <VID>"

## Statusline Integration

A compact version of this status can live in Claude Code's statusline at the
bottom, showing live project progress. See `/sw-dashboard` for the recipe:

```
SW: ext:on Operation Hormu 40sc img:40 vid:40 q:0/2
```

**Note:** Default orientation for TTS narration is **HORIZONTAL** (landscape, 16:9). For VERTICAL (portrait, 9:16) projects, explicitly pass `orientation: "VERTICAL"` to `/sw-gen-narrator`.
