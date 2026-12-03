---
name: sw-youtube-upload
description: Upload videos (Shorts and long-form) to a YouTube channel with channel-rule enforcement, auto-scheduling, batch and dry-run support; use when a finished video is ready to publish.
---

# sw-youtube-upload — Upload Video to YouTube (Shorts + Long-form)

Upload videos to YouTube with channel rule enforcement, auto-scheduling, and batch support.

Usage: `/sw-youtube-upload <channel_name> <video_path_or_dir> [--schedule "time"] [--batch] [--dry-run] [--public|--unlisted]`

Privacy defaults to `private`. Only set `public` or `unlisted` when the user asks
for it. A scheduled upload is always `private` until its publish time.

## Step 0: Channel setup and authorisation

Channel files live outside the repository, in
`~/.scenewright/youtube/channels/<CHANNEL>/` (under `$SCENEWRIGHT_HOME` if set).

```bash
curl -s http://127.0.0.1:8787/youtube/channels/<CHANNEL>
# {"channel", "dir", "client_secrets": true|false, "authorised": true|false, "icon": true|false, "rules": {...}}
```

- `client_secrets: false` → the user downloads a "Desktop app" OAuth client from
  Google Cloud Console (YouTube Data API v3 enabled) and saves it as
  `client_secrets.json` in the channel directory.
- `authorised: false` → the user runs, in a terminal:

```bash
scenewright youtube-auth <CHANNEL>
```

It opens Google's consent page and saves the channel's OAuth credentials in the
channel directory. This is a person's step; never handle the OAuth credentials
yourself and never print them.

## Step 1: Parse input and detect video type

```bash
# Single video
VIDEO="<project output dir>/subclips/clip_01_branded.mp4"

# Batch: directory of *_branded.mp4 files
VIDEO_DIR="<project output dir>/subclips/"
ls "$VIDEO_DIR"*_branded.mp4
```

**Short vs Long** is detected by the server when `is_short` is omitted:
- `short` if under 61 s AND vertical (9:16)
- `long` otherwise

Pass `"is_short": true|false` to override an edge case.

## Step 2: Load channel rules

The rules are in the `rules` field of `GET /youtube/channels/<CHANNEL>`, read from
`channel_rules.json` in the channel directory.

| Rule | Short | Long | Purpose |
|------|-------|------|---------|
| `max_per_day` | 3 | 1 | YouTube algorithm favors spacing |
| `optimal_times` | 07:00, 12:00, 17:00 | 19:00 | Peak audience hours (channel `timezone`) |
| `min_gap_hours` | 4 | 4 | Min hours between any uploads |
| `avoid_hours` | 0-5 | 0-5 | Dead hours — never post |

If no `channel_rules.json` exists, warn and use the defaults shown above
(timezone `Asia/Ho_Chi_Minh`, title limit 65, category `25`).

## Step 3: Validate against rules

The server validates every `schedule_at` on upload against the channel rules and
the upload history. A rejected schedule answers 409:
`Schedule rejected by channel rules: <reason>`.

Validation checks (in order):
1. **Max per day** — count uploads on target date from `upload_history.json`
2. **Min gap** — time since last upload of any type
3. **Avoid hours** — schedule hour in the channel's timezone

If validation fails, print the reason and suggest the next valid slot:

```bash
curl -s -X POST http://127.0.0.1:8787/youtube/channels/<CHANNEL>/schedule \
  -H 'Content-Type: application/json' -d '{"count": 1, "is_short": true}'
# {"channel": "...", "slots": ["2026-04-07T00:00:00Z"]}
```

## Step 4: Schedule (single or batch)

### Single upload with explicit schedule:
```bash
/sw-youtube-upload chiensudachieu <output dir>/clip_01_branded.mp4 --schedule "2026-04-07T07:00:00+07:00"
```

### Single upload at next optimal slot:
```bash
/sw-youtube-upload chiensudachieu <output dir>/clip_01_branded.mp4
# Ask the schedule endpoint for count 1 and use the returned slot
```

### Batch upload (auto-schedule all):
```bash
curl -s -X POST http://127.0.0.1:8787/youtube/channels/<CHANNEL>/schedule \
  -H 'Content-Type: application/json' -d '{"count": 5, "is_short": true}'
# Returns slots like ["2026-04-07T00:00:00Z", "2026-04-07T05:00:00Z", ...]
# Respects max_per_day, optimal_times, min_gap_hours, spreads across days
```

**Batch flow:**
1. Scan `<dir>/*_branded.mp4`, sort by name
2. Ask the schedule endpoint for N slots
3. Print schedule table for confirmation
4. Upload each with assigned time

## Step 5: Generate or load SEO metadata

Before uploading, ensure each video has metadata. Two modes:

### Mode A: SEO already generated (recommended)
User ran `/sw-youtube-seo` first. Use the printed title, description and tags (also
saved as `youtube_seo.json` in the video's output folder).

### Mode B: Auto-generate per clip
If no metadata is provided, run `/sw-youtube-seo` for each clip first.

**Required metadata per upload:**
- `title` — max 65 chars (from channel rules `seo.title_max_chars`)
- `description` — with hashtags from `seo.always_include_hashtags`
- `tags` — merged with `seo.default_tags` from rules (done by the server)
- `category_id` — defaults to `seo.default_category`

## Step 6: Upload

```bash
curl -s -X POST http://127.0.0.1:8787/youtube/channels/<CHANNEL>/upload \
  -H 'Content-Type: application/json' \
  -d '{
    "video_path": "/abs/path/clip_01_branded.mp4",
    "title": "Title here",
    "description": "Description with hashtags...",
    "tags": ["tag1", "tag2"],
    "category_id": "25",
    "privacy_status": "private",
    "schedule_at": "2026-04-07T00:00:00Z",
    "thumbnail_path": "/abs/path/thumbnail_v1_yt.png",
    "is_short": true,
    "video_id": "<VID>"
  }'
```

Only `video_path` and `title` are required. Upload automatically:
- Adds `#Shorts` to the title of a Short if not already present, and cuts the
  title to the channel limit while keeping `#Shorts`
- Sets privacy to `private` + publish time for scheduled uploads
  (`schedule_at` must be in the future)
- Merges `seo.default_tags` and fits tags to 500 characters (`dropped_tags`)
- Sets the custom thumbnail when `thumbnail_path` is given (make one with
  `/sw-thumbnail`)
- Records the YouTube id on the Scenewright video when `video_id` is given
- Logs to `~/.scenewright/youtube/channels/<CHANNEL>/upload_history.json`

The answer holds `youtube_id`, `url`, `title`, `privacy_status`, `publish_at`,
`tags`, `dropped_tags`, `is_short`, `thumbnail_set`.

Uploads run one at a time; wait for each answer before the next.

## Step 7: Verify and report

Print results to terminal (take the URL from the `url` field of each answer):

```
YouTube Upload Complete — chiensudachieu
═══════════════════════════════════════════

 #  | Video              | Type  | Privacy | Schedule (local) | YouTube ID  | URL
----|--------------------|-------|---------|------------------|-------------|----
 1  | clip_01_branded    | Short | private | Apr 6 17:00      | nhXfNzh12FA | <url>
 2  | clip_02_branded    | Short | private | Apr 7 07:00      | abc123def   | <url>
 3  | clip_03_branded    | Short | private | Apr 7 12:00      | ghi456jkl   | <url>
 ...

Upload history saved: ~/.scenewright/youtube/channels/chiensudachieu/upload_history.json
```

## Step 8: `--dry-run` mode

If `--dry-run` is passed, ask the schedule endpoint for the slots and print the
schedule table WITHOUT uploading:

```
DRY RUN — No uploads will be made
═══════════════════════════════════

 #  | Video              | Type  | Schedule (local) | Validation
----|--------------------|-------|------------------|----------
 1  | clip_01_branded    | Short | Apr 7 07:00      | OK
 2  | clip_02_branded    | Short | Apr 7 12:00      | OK
 3  | clip_03_branded    | Short | Apr 7 17:00      | OK
 4  | clip_04_branded    | Short | Apr 8 07:00      | OK

Confirm with /sw-youtube-upload chiensudachieu <output dir>/subclips/ --batch
```

## Batch Example (full workflow)

```bash
# 1. Generate SEO for all clips (run /sw-youtube-seo per clip)
# 2. Brand all clips (run /sw-brand-logo)
# 3. Upload batch with auto-schedule:

/sw-youtube-upload chiensudachieu <output dir>/subclips/ --batch --dry-run
# Review schedule, then:
/sw-youtube-upload chiensudachieu <output dir>/subclips/ --batch
```

## Channel Directory Reference

```
~/.scenewright/youtube/channels/<CHANNEL>/
  client_secrets.json    — OAuth2 Desktop client (required, local-only, never in the repo)
  (OAuth credentials)    — written by `scenewright youtube-auth <CHANNEL>`, refreshed automatically
  channel_rules.json     — Upload rules + SEO defaults
  <CHANNEL>_icon.png     — Brand logo for /sw-brand-logo and /sw-thumbnail
  upload_history.json    — Upload log (auto-created on upload)
```

Not available in Scenewright: `channel_info.json` (channel statistics are not fetched).

## Common Issues

| Issue | Cause | Fix |
|-------|-------|-----|
| 409 "not authorised yet" | No OAuth credentials for the channel | Run `scenewright youtube-auth <CHANNEL>` |
| 409 "client_secrets.json not found" | Missing OAuth client file | Save the Desktop OAuth client in the channel directory |
| "Max 3 shorts/day reached" | Already uploaded 3 today | Wait for next day or adjust rules |
| "Min gap 4h not met" | Too soon after last upload | Wait or reduce `min_gap_hours` |
| OAuth credentials revoked or expired | Access removed in the Google account | Run `scenewright youtube-auth <CHANNEL>` again, retry the failed upload |
| Wrong video type detected | Edge case duration/ratio | Pass `"is_short": true` or `false` |
| Upload quota exceeded | YouTube daily API limit | Wait 24h, YouTube resets quota at midnight PT |
