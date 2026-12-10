---
name: sw-concat
description: Join all scene clips of a video into one film with their original sound, using the server's film endpoint in plain-concat mode; use it when you want every scene at full length without narration fitting.
---

Join every scene video into a single film, keeping each clip's own sound (Flow's sound effects).

Usage: `/sw-concat <video_id> [--orientation VERTICAL|HORIZONTAL] [--with-tts] [--4k]`

Default: plain concat (`fit_narration: false`), full scene length, original audio preserved.
The server does the work in one call: `POST /videos/<VID>/film`. No ad-hoc ffmpeg scripts.

## Step 1: Get project, video, and scenes

```bash
curl -s http://127.0.0.1:8787/videos/<VID>
# Get project_id from the video response
curl -s http://127.0.0.1:8787/projects/<PID>
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

Note: project name, video title (the film file is named after it), orientation (`HORIZONTAL` or `VERTICAL`).
Scenes come back in `display_order`.

Orientation is resolved by the server in this order: the `orientation` you send, the video's
`orientation`, then whichever slot (`horizontal_video_url` / `vertical_video_url`) the scenes filled
first. Pass `--orientation` explicitly when a video has clips in both orientations.

## Step 2: Check every scene has a video

For each scene check `<ori>_video_status = COMPLETED` (`<ori>` is `horizontal` or `vertical`).

The server picks each scene's clip from local files, in this order:
1. `<ori>_upscale_url` (only set on projects imported from an older tool; Scenewright cannot upscale)
2. `<ori>_video_url` (the clip downloaded from Flow)
3. `<project dir>/4k/scene_NNN_<SID>.mp4`
4. `<project dir>/scenes/scene_NNN_<SID>.mp4`

Files are stored locally under the project output dir (`$SCENEWRIGHT_OUTPUT_DIR`, default
`~/.scenewright/output/`), so there is nothing to download and nothing expires.

**ABORT** if any scene has no completed video. Tell the user to run `/sw-gen-videos` first.
(The film endpoint also refuses with 409 and lists `missing_display_orders`.)

## Step 3: Output resolution

The film takes the first clip's resolution; every other clip is scaled to fit and padded to it, so a larger clip is downscaled.

`--4k`: Not available in Scenewright: Flow's UI has no video upscale (`POST /videos/<VID>/upscale`
always answers 422 `UNSUPPORTED`), so there is no 4K source to prefer. 4K clips that already exist
locally (for example from an imported project) are used as-is and kept at 4K.

## Step 4: Build the film

### Option A: Without narration (default)

Preserve the original video audio (sound effects from Google Flow), full clip length, hard cuts:

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/film \
  -H 'Content-Type: application/json' \
  -d '{
    "orientation": "HORIZONTAL",
    "fit_narration": false,
    "skip_head_s": 0,
    "crossfade_chains": false,
    "text_overlays": false
  }'
```

Why these fields:
- `fit_narration: false`: plain concat, no trimming to narration, narration WAVs ignored.
- `skip_head_s: 0`: keep the whole clip (the film endpoint skips 1 s of static head by default).
- `crossfade_chains: false`: hard cuts everywhere, like a plain concat.
- `text_overlays: false`: do not burn saved overlays (set it to `true` if you want them).

What the server does per scene: scale and pad to the output frame, 24 fps (`fps` changes it),
H.264 CRF 18, AAC 192k at 48 kHz stereo. Clips without an audio track get silence so the concat
never drops audio. It never strips audio.

The call renders synchronously and can take minutes for long videos; renders run one at a time.
Do not add a short `-m` timeout to curl.

### Option B: With narration (`--with-tts`)

Not available in Scenewright as a plain concat: narration is mixed only when `fit_narration` is
`true`, which also trims each scene to its narration. Closest equivalent, keeping scenes almost at
full length:

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/film \
  -H 'Content-Type: application/json' \
  -d '{
    "orientation": "HORIZONTAL",
    "fit_narration": true,
    "buffer_s": 5,
    "skip_head_s": 0,
    "sfx_volume": 0.3,
    "narration_volume": 1.5,
    "crossfade_chains": false,
    "text_overlays": false
  }'
```

The mix is the same as before: video SFX at 30% + narrator at 150% (`amix`, `duration=first`).
Each scene is cut at `min(narration + buffer_s, clip length)`, so with a 5 s buffer almost every
scene keeps its full length. Narration WAVs come from `/sw-gen-narrator`
(`<project dir>/tts/scene_NNN_<SID>.wav`); scenes without one keep their own sound only.
For the real narration-fitted cut, use `/sw-concat-fit-narrator`.

## Step 5: Read the result

The response:

```json
{
  "video_id": "<VID>",
  "output": "<project dir>/videos/<VID>/<title-slug>_final.mp4",
  "duration": 312.4,
  "width": 1920,
  "height": 1080,
  "orientation": "HORIZONTAL",
  "scenes": [{"scene_id": "...", "display_order": 0, "source": "...", "narration": null,
              "narration_duration": null, "cut_duration": 8.0, "start": 0, "overlays": 0}],
  "subtitles": {"srt": "...", "vtt": "...", "burned": false},
  "music": null
}
```

The video record's `horizontal_url` or `vertical_url`, `duration` and `resolution` are updated.
When scenes have `narrator_text`, SRT and VTT files are written next to the film as well.

## Step 6: Verify (optional, read-only)

```bash
ffprobe -v quiet -show_entries stream=width,height,codec_name,codec_type -of csv=p=0 "<output>"
ls -lh "<output>"

# Verify audio is present (not silent)
ffmpeg -t 10 -i "<output>" -af "volumedetect" -f null /dev/null 2>&1 | grep "mean_volume"
# mean_volume should be between -30 and -10 dB (not -inf, which means silent)
```

Print:
```
Concat complete: <project_name>
  Output: <output>
  Duration: X:XX
  Resolution: WxH
  Audio: AAC (SFX + narrator) or AAC (SFX only)
  Size: XXX MB
  Scenes: N
```

Next: `/sw-brand-logo` for intro, outro and logo, then `/sw-youtube-seo`.

## Common Issues

| Issue | Cause | Fix |
|-------|-------|-----|
| 409 "No local ... clip for scene(s)" | Scene video not generated or not downloaded | Run `/sw-gen-videos`; check `GET /jobs?project_id=<PID>` for `DOWNLOAD_FAILED` |
| Wrong orientation used | Video has clips in both orientations | Pass `orientation` explicitly |
| First second missing | `skip_head_s` default is 1 | Send `"skip_head_s": 0` |
| Overlays burned unexpectedly | `text_overlays` default is true | Send `"text_overlays": false` |
| Video is 1080p not 4K | Source clips are 1080p | Expected: Scenewright cannot upscale |
| Scene order wrong | `display_order` wrong | Fix with `PATCH /scenes/<SID>` (`display_order`) and rebuild |
| Any other error | | Run `/sw-doctor` |
