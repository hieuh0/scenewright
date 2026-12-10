---
name: sw-monitor
description: Watch a project's generation pipeline (queue, jobs, Flow Agent batches, scene and entity statuses) every 30-60 s, report milestones and failures (optionally to Telegram), and stop and hand over to /sw-doctor when the queue pauses.
---

# sw-monitor — Full Pipeline Monitor

Check project pipeline status every 30-60 seconds, detect state changes across all stages, send Telegram notifications, and stop at the first Flow warning.

Usage: `/sw-monitor [project_id] [orientation] [--interval N]`

- `project_id` — omit to use the active project (`GET /active-project`)
- `orientation` — `HORIZONTAL` or `VERTICAL` (auto-detected from video.orientation if omitted)
- `--interval N` — seconds between checks, 30-60 (default: 30)

Not available in Scenewright: `--download`. The extension saves every result as a
local file in the project output dir while the job runs, so there is nothing to
download. Video upscale is not available either (Flow's UI has none), so there is
no 4K stage.

**How checking works:** each check is a handful of single `curl` calls made by you,
the agent. Wait 30-60 s between checks. Never write a polling script, a `while`
loop or a background watcher over the API.

## When to Use

- Long-running batch: queued reference, image or video jobs and want to be notified when stages complete
- Unattended generation: step away and get Telegram pings at milestones
- Debugging: spot a stalled queue, a disconnected extension or failed jobs early
- Safety: notice a queue pause (Flow warning) immediately and stop

## Prerequisites

```bash
curl -s http://127.0.0.1:8787/health
curl -s http://127.0.0.1:8787/queue
# extension_connected must be true, pause.paused must be false
```

If the queue is already paused, do not start: send the user to `/sw-doctor`.

Telegram notifications require the `mcp__telegram__reply` tool to be available in this session.

---

## Step 1: Resolve project and output dir

If no `project_id` supplied, use the active project:

```bash
curl -s http://127.0.0.1:8787/active-project
# project_id, project_name, video_id, orientation
```

The project's files live in `$SCENEWRIGHT_OUTPUT_DIR` (default
`~/.scenewright/output/`), in a folder named `<project-slug>_<id8>` (first 8
characters of the project id). The slug is the project name with diacritics
stripped, lowercased, non-alphanumerics turned into `_`:

```python
import unicodedata, re

def slugify(name):
    # Strip diacritics (Đ/đ has no decomposition, map it first)
    name = name.replace('Đ', 'D').replace('đ', 'd')
    normalized = unicodedata.normalize('NFD', name)
    ascii_only = normalized.encode('ascii', 'ignore').decode()
    # Lowercase, replace non-alphanum with underscore
    slug = re.sub(r'[^a-z0-9]+', '_', ascii_only.lower())
    # Collapse and trim
    slug = re.sub(r'_+', '_', slug).strip('_')
    return slug
```

Examples:
- "My Project - Edition" → `my_project_edition`
- "Chiến dịch giải cứu F-15E" → `chien_dich_giai_cuu_f_15e`

Confirm the folder exists with `ls ~/.scenewright/output/ | grep <id8>` and store
it as `OUTDIR`.

---

## Step 2: Resolve video_id and scene count

```bash
curl -s http://127.0.0.1:8787/projects/<PID>/videos
# Use the active video (or the first) → id, orientation

curl -s http://127.0.0.1:8787/videos/<VID>/scenes
# Total scene count = N
```

---

## Step 3: Get Telegram chat_id

The monitor sends all notifications to one chat. Ask the user for their Telegram chat_id if not already known:

```
To send Telegram notifications, I need your Telegram chat_id.
You can find it by messaging @userinfobot on Telegram.
```

Store as `CHAT_ID` for all `mcp__telegram__reply` calls.

---

## Step 4: Send start notification

```
mcp__telegram__reply(
  chat_id=CHAT_ID,
  text="🔍 Monitor started: <project_name>\n"
       "Orientation: <ORIENTATION> | Interval: <N>s\n"
       "Stages: ref images, scene images, videos, TTS"
)
```

---

## Step 5: One check

Run these steps once per check, then wait 30-60 s and run them again.

### 5a. Fetch all data

```bash
curl -s http://127.0.0.1:8787/queue > /tmp/sw_queue.json
curl -s http://127.0.0.1:8787/projects/<PID>/entities > /tmp/sw_entities.json
curl -s http://127.0.0.1:8787/videos/<VID>/scenes > /tmp/sw_scenes.json
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>&status=QUEUED" > /tmp/sw_queued.json
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>&status=RUNNING" > /tmp/sw_running.json
curl -s "http://127.0.0.1:8787/jobs?project_id=<PID>&status=FAILED" > /tmp/sw_failed.json
curl -s http://127.0.0.1:8787/batches > /tmp/sw_batches.json
```

### 5b. Check the queue first

Read `/tmp/sw_queue.json` before anything else:

- **`pause.paused: true`** → Flow showed a warning (`pause.reason`:
  `unusual_activity`, `captcha`, `extension_warning`, `agent_error`, or `user`).
  **Stop monitoring now.** Send the pause notification (5d), print `pause.detail`,
  `pause.job_id`, `pause.batch_id`, and hand over to `/sw-doctor`. Never resume the
  queue yourself; only the user resumes it after checking the Flow tab
  (`scenewright queue resume`).
- **`extension_connected: false`** → the extension lost the server or the Flow
  tab. Notify; ask the user to check that the browser and the Flow project tab
  are open. Jobs wait until it reconnects.
- `active` shows the unit of work in Flow now (a job, a Flow Agent batch, or a `collect` scan of the Flow grid),
  `next_dispatch_at` when the next one may start (random 20-45 s gap), `counts`
  the job totals by status.

### 5c. Compute snapshot

Detect orientation: if not passed as argument, read `orientation` from the video
(Step 2). Fall back to `HORIZONTAL` only if it is null. Set `PREFIX` = detected
orientation lowercase.

```python
import json, glob

queue    = json.load(open('/tmp/sw_queue.json'))
entities = json.load(open('/tmp/sw_entities.json'))
scenes   = json.load(open('/tmp/sw_scenes.json'))
queued   = json.load(open('/tmp/sw_queued.json'))
running  = json.load(open('/tmp/sw_running.json'))
failed   = json.load(open('/tmp/sw_failed.json'))
batches  = json.load(open('/tmp/sw_batches.json'))

PREFIX = video_orientation.lower()  # from the video's orientation field; fall back to 'horizontal'
OUTDIR = '<project output dir>'
TOTAL  = len(scenes)

snapshot = {
    # Stage 1: ref images
    'refs_done': sum(1 for e in entities if e.get('media_id')),
    'refs_total': len(entities),

    # Stage 2: scene images
    'images_done': sum(1 for s in scenes if s.get(f'{PREFIX}_image_status') == 'COMPLETED'),
    'images_total': TOTAL,

    # Stage 3: scene videos
    'videos_done': sum(1 for s in scenes if s.get(f'{PREFIX}_video_status') == 'COMPLETED'),
    'videos_total': TOTAL,

    # Stage 4: TTS narration (local files written by /sw-gen-narrator)
    'tts_done': len(glob.glob(f'{OUTDIR}/tts/scene_*.wav')),
    'tts_total': TOTAL,

    # Queue
    'paused': queue['pause']['paused'],
    'extension_connected': queue['extension_connected'],
    'queued_count': len(queued),
    'running_count': len(running),

    # Flow Agent batches of this project still in flight
    'open_batches': [b['id'] for b in batches
                     if b.get('project_id') == '<PID>' and b['status'] in ('ASSIGNED', 'SENT', 'DOWNLOADING')],

    # Failures
    'failed_count': len(failed),
    'failed_codes': sorted({j.get('error_code') or 'unknown' for j in failed}),
}
```

Flow Agent batches (`GET /batches`, or `GET /batches/<BATCH_ID>` for one batch with
its message, verification and jobs) move `ASSIGNED` → `SENT` → `DOWNLOADING` →
`DONE` or `FAILED`. After a batch, results that are missing or mismatched are
re-made automatically as `click` jobs; they show up as new QUEUED jobs, which is
normal, not a failure.

### 5d. Diff with previous snapshot and emit notifications

Keep the previous snapshot in your notes between checks.

```python
# Milestone thresholds
MILESTONE_STEP = 10

def milestone_crossed(prev, curr, total):
    """Returns milestone value if a multiple of MILESTONE_STEP was crossed."""
    if total == 0:
        return None
    prev_m = (prev // MILESTONE_STEP) * MILESTONE_STEP
    curr_m = (curr // MILESTONE_STEP) * MILESTONE_STEP
    if curr_m > prev_m and curr < total:
        return curr_m
    return None

notifications = []

STAGES = [
    ('refs',   'Ref images',    snapshot['refs_done'],   snapshot['refs_total']),
    ('images', 'Scene images',  snapshot['images_done'], snapshot['images_total']),
    ('videos', 'Scene videos',  snapshot['videos_done'], snapshot['videos_total']),
    ('tts',    'TTS narration', snapshot['tts_done'],    snapshot['tts_total']),
]

for key, label, curr, total in STAGES:
    prev = prev_snapshot.get(f'{key}_done', 0) if prev_snapshot else 0

    if total == 0:
        continue

    # 100% completion
    if curr == total and prev < total:
        notifications.append(f'✅ {label} complete: {curr}/{total}')

    # Milestone every 10
    elif (m := milestone_crossed(prev, curr, total)):
        notifications.append(f'🔄 {label}: {curr}/{total}')

# Queue paused: stop and hand over
if snapshot['paused']:
    notifications.append(
        f'⛔ Queue paused ({queue["pause"]["reason"]}): {queue["pause"]["detail"]}\n'
        f'Check the Flow tab. Run /sw-doctor. Only you can resume the queue.'
    )

# Extension disconnected
if not snapshot['extension_connected'] and (not prev_snapshot or prev_snapshot['extension_connected']):
    notifications.append('🔌 Extension disconnected — check the browser and the Flow project tab.')

# Stall detection: work queued, nothing running, no unit active, nothing scheduled, for > 120 s
if (snapshot['queued_count'] > 0
        and snapshot['running_count'] == 0
        and queue['active'] is None
        and queue['next_dispatch_at'] is None
        and seconds_since_last_change > 120):
    notifications.append(
        f'⚠️ Queue stalled! {snapshot["queued_count"]} jobs queued but nothing running.\n'
        f'Run /sw-doctor.'
    )

# New failures
prev_failed = prev_snapshot.get('failed_count', 0) if prev_snapshot else 0
if snapshot['failed_count'] > prev_failed:
    new_n = snapshot['failed_count'] - prev_failed
    codes_str = ', '.join(snapshot['failed_codes']) or 'unknown'
    notifications.append(f'❌ {new_n} new failure(s) detected: {codes_str} — see /sw-doctor')

# All complete check
all_done = all(
    snapshot[f'{k}_done'] >= snapshot[f'{k}_total']
    for k in ['refs', 'images', 'videos']
    if snapshot[f'{k}_total'] > 0
)
if all_done and not prev_all_done:
    notifications.append(
        '🎉 Project complete! All pipeline stages done.\n'
        'Ready for /sw-concat'
    )
```

Failed jobs are never retried by the monitor. Retrying is the user's decision
(`POST /jobs/<JOB_ID>/retry`, or re-running the pipeline with `force: true`);
`/sw-doctor` explains each `error_code`.

### 5e. Send notifications

For each notification string:

```
mcp__telegram__reply(
  chat_id=CHAT_ID,
  text="[<project_name>]\n" + notification_text
)
```

Send a combined status summary every 5 checks regardless of changes:

```
mcp__telegram__reply(
  chat_id=CHAT_ID,
  text=(
    f"[<project_name>] Status update\n"
    f"Refs:      {refs_done}/{refs_total}\n"
    f"Images:    {images_done}/{images_total}\n"
    f"Videos:    {videos_done}/{videos_total}\n"
    f"TTS:       {tts_done}/{tts_total}\n"
    f"Queue:     {queued_count} queued / {running_count} running\n"
    f"Batches:   {len(open_batches)} open | Failed: {failed_count}"
  )
)
```

---

## Step 6: Stop conditions

Stop checking when ANY of these are true:

1. **Queue paused**: `pause.paused` is true → hand over to `/sw-doctor`
2. **All videos done**: `videos_done == videos_total` and nothing queued or running for this project
3. **User interrupts**: the user asks to stop or the task is cancelled

On stop, send final summary:

```
mcp__telegram__reply(
  chat_id=CHAT_ID,
  text=(
    f"[<project_name>] Monitor stopped\n"
    f"Final state:\n"
    f"  Refs:      {refs_done}/{refs_total}\n"
    f"  Images:    {images_done}/{images_total}\n"
    f"  Videos:    {videos_done}/{videos_total}\n"
    f"  TTS:       {tts_done}/{tts_total}\n"
    f"  Failed:    {failed_count}\n"
    f"  Paused:    {paused}"
  )
)
```

---

## Check Cycle Structure

```
check = 0
prev_snapshot = none

repeat (one check per turn, 30-60 s apart; not a script):
    check += 1
    1. Fetch all data (5a)
    2. Queue first (5b): paused → notify, final summary, hand to /sw-doctor, STOP
    3. Compute snapshot (5c); note the time of the last change
    4. Diff + emit notifications (5d, 5e)
    5. Every 5 checks: send the summary
    6. Check stop conditions (Step 6)
    7. prev_snapshot = snapshot; wait 30-60 s
```

---

## Console Output (each check)

Print a compact status line to console each check so progress is visible:

```
[check 12 | 14:32:01] <project_name>
  Ext: connected | Paused: no | Active: batch 3f2a... | Next unit: 14:32:38
  Refs:    5/5  ✓  | Images: 23/40  | Videos: 18/40  | TTS: 0/40
  Queue:   3 queued / 1 running | Batches open: 1 | Failed: 0
  Next check in 30s...
```

---

## Common Issues

| Issue | Cause | Fix |
|-------|-------|-----|
| Queue paused | Flow warning (unusual activity, verification challenge, extension warning, Flow Agent error) | Stop. User checks the Flow tab, then `/sw-doctor`; only the user resumes |
| `extension_connected: false` | Browser closed, extension reloaded, or Flow tab gone | Reopen the browser and the Flow project tab |
| Jobs queued, nothing runs | Waiting for the random 20-45 s gap (`next_dispatch_at`) | Normal; a stall is only reported after 120 s with nothing scheduled |
| Jobs fail `CREDIT_COST_UNKNOWN` | Flow shows no cost for that model | Set `credit_cost_estimates` with `PATCH /queue/config` (see `/sw-provider`) |
| Jobs fail `CREDIT_CEILING` | Cost above `max_credits_per_job` | Raise the ceiling or pick a cheaper model (user's decision) |
| `media_id` missing on refs | Ref image job failed | Check `GET /jobs?project_id=<PID>&status=FAILED`, then `/sw-doctor` |
| `ASSET_NOT_FOUND` | Reference title missing or duplicated in Flow | Check `duplicate_title` in `GET /projects/<PID>/flow-assets` |
| Scene count shows 0 | Wrong `video_id` | Verify `GET /projects/<PID>/videos` returns the correct video |
| Telegram notifications not sent | `mcp__telegram__reply` not available | Ensure Telegram MCP is connected in this session |

---

## Next Steps After Monitor Completes

| Scenario | Next Skill |
|----------|------------|
| All videos done | `/sw-concat` |
| Need narration first | `/sw-gen-narrator` → `/sw-concat` |
| Check quality | `/sw-review-video` or the review board (`/sw-review-board`) |
| Prepare for YouTube | `/sw-youtube-seo`, then upload in YouTube Studio |
| Queue paused or jobs failed | `/sw-doctor` |
