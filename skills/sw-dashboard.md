---
name: sw-dashboard
description: Show live Scenewright status (active project, extension, queue, pause) in the Claude Code statusline with a curl and jq recipe, and point to the Scenewright dashboard app for the visual view.
---

Show live Scenewright status in the Claude Code statusline.

Usage: `/sw-dashboard`

The Scenewright statusline shows real-time project and queue status at the bottom
of Claude Code:

```
Opus | SW: ext:on Operation Hormu q:3 run:1 fail:0 ▶batch
Opus | SW: ext:on Operation Hormu q:12 run:0 fail:0 PAUSED(unusual_activity)
```

For the full visual view (projects, scenes, queue and the review board), use the
Scenewright dashboard app in `apps/dashboard`. Build it with `pnpm build`; the
server then serves it at `http://127.0.0.1:8787/dashboard/`.

## What it shows

- **Claude Code info**: the model name (from the JSON Claude Code passes on stdin)
- **Scenewright info**:
  - `ext:on` / `ext:off` — whether the browser extension is connected (`GET /queue` → `extension_connected`)
  - project name — the active project (`GET /active-project` → `project_name`)
  - `q:` queued, `run:` claimed or running, `fail:` failed jobs (`GET /queue` → `counts`; these
    counts cover the whole queue, all projects)
  - `▶job` / `▶batch` / `▶collect` — a click job, a Flow Agent batch or a scan of the Flow grid is running in the Flow tab now (`active.kind`)
  - `PAUSED(<reason>)` — a Flow warning or the user paused the queue; run `/sw-doctor`, only the
    user resumes
  - `SW: server off` — the Scenewright server is not answering

For per-scene progress (images, videos), run `/sw-status`.

## Setup

Requires `jq` and `curl` installed.

### 1. Save the script

Save this as `~/.scenewright/statusline.sh` and make it executable
(`chmod +x ~/.scenewright/statusline.sh`). If `SCENEWRIGHT_PORT` is not 8787,
change the port in both URLs.

```bash
#!/usr/bin/env bash
# Scenewright statusline: active project + queue state. Two quick GETs, 1 s timeout each.
input=$(cat)
model=$(printf '%s' "$input" | jq -r '.model.display_name // empty' 2>/dev/null)
prefix="${model:+$model | }"

queue=$(curl -s -m 1 http://127.0.0.1:8787/queue)
if [ -z "$queue" ]; then
  echo "${prefix}SW: server off"
  exit 0
fi
active=$(curl -s -m 1 http://127.0.0.1:8787/active-project)

name=$(printf '%s' "$active" | jq -r '.project_name // "no project"' 2>/dev/null | cut -c1-24)
status=$(printf '%s' "$queue" | jq -r '
  (if .extension_connected then "ext:on" else "ext:off" end) as $ext
  | "q:\(.counts.QUEUED // 0) run:\((.counts.CLAIMED // 0) + (.counts.RUNNING // 0)) fail:\(.counts.FAILED // 0)" as $counts
  | (if .active then " ▶" + .active.kind else "" end) as $unit
  | (if .pause.paused then " PAUSED(" + (.pause.reason // "?") + ")" else "" end) as $pause
  | "\($ext)|\($counts)\($unit)\($pause)"')

echo "${prefix}SW: ${status%%|*} ${name} ${status#*|}"
```

### 2. Point Claude Code at it

In `.claude/settings.local.json` (project) or `~/.claude/settings.json` (user), add:

```json
{
  "statusLine": {
    "type": "command",
    "command": "~/.scenewright/statusline.sh"
  }
}
```

The statusline refreshes as the conversation updates. Each refresh makes two GET
requests to the local server; it never changes anything and never touches Flow.

### 3. Check it

```bash
echo '{"model": {"display_name": "Opus"}}' | ~/.scenewright/statusline.sh
```

You should see one line like the examples above. `SW: server off` means the
Scenewright server is not running on that port.
