---
name: sw-brand-logo
description: Apply channel branding to a finished film (intro, outro, logo over the watermark corner, 4K badge) and optionally stamp the logo on thumbnails, via the server's brand endpoints; use it before uploading to YouTube.
---

# sw-brand-logo — Apply Channel Branding (Intro + Outro + Logo + 4K Badge)

Full channel branding: prepend intro, append outro, overlay the brand logo, and add a 4K badge to
the final video. One server call does it: `POST /brand/video`. No ad-hoc ffmpeg scripts.

Usage: `/sw-brand-logo <channel_name> <video_path> [--size 220] [--thumbnails] [--no-intro] [--no-outro]`

- `channel_name` — matches the directory `~/.scenewright/youtube/channels/<channel_name>/`
- `video_path` — the final film to brand (the `output` of `/sw-concat-fit-narrator` or `/sw-concat`,
  e.g. `<project dir>/videos/<VID>/<title-slug>_final.mp4`)
- `--size N` — override the brand logo size (default: from the resolution)
- `--thumbnails` — also stamp the logo on thumbnail PNGs
- `--no-intro` — skip the intro
- `--no-outro` — skip the outro

## Channel Directory Structure

```
~/.scenewright/youtube/channels/<channel_name>/
  <channel_name>_icon.png     # Brand logo (square, transparent bg) — required
  4k_icon.png                 # Optional 4K badge (auto-applied for 4K videos)
  intro_4k.mp4                # 4K intro video (optional)
  intro_4k_2x.mp4             # 2x speed intro variant (optional, preferred for 4K)
  intro_1080.mp4              # 1080p intro (optional)
  outro_4k.mp4                # 4K outro video (optional)
  outro_1080.mp4              # 1080p outro (optional)
  channel_rules.json          # SEO rules (see /sw-youtube-seo)
```

The directory lives under `$SCENEWRIGHT_HOME` (default `~/.scenewright`), outside the repository —
local only per machine, next to the channel's OAuth credentials. Channel names: letters, digits,
`-` and `_`.

## Step 1: Check channel assets

```bash
ls ~/.scenewright/youtube/channels/<channel_name>/
curl -s http://127.0.0.1:8787/youtube/channels/<CHANNEL>
```

**ABORT** if the icon doesn't exist (the server answers 400 with the same message):
```
Icon not found: place <channel_name>_icon.png in ~/.scenewright/youtube/channels/<channel_name>/
```

## Step 2: How the server picks assets and sizes

It reads the main video's resolution and picks by it:

| Frame | Logo Size (by short side) | Pad | Intro (by width) | Outro (by width) |
|-----------|-----------|-----|-------|-------|
| 2160 (4K) | 220x220 | 40 | `intro_4k_2x.mp4` → `intro_4k.mp4` → `intro_1080.mp4` | `outro_4k.mp4` → `outro_1080.mp4` |
| 1080 (1080p) | 130x130 | 24 | `intro_1080.mp4` → `intro_4k_2x.mp4` → `intro_4k.mp4` | `outro_1080.mp4` → `outro_4k.mp4` |
| 720 | 110x110 | 16 | as 1080p | as 1080p |
| smaller | scaled down from 110/16 | | as 1080p | as 1080p |

The logo size uses the short side, so vertical (9:16) videos get the same logo as horizontal ones. The intro, the outro and the 4K badge use the frame **width** (4K means width ≥ 3840), so a vertical 4K film (2160x3840) gets the 1080p intro and outro first.

**Intro priority for 4K:** `intro_4k_2x.mp4` (speed-up variant — preferred for pacing), then
`intro_4k.mp4`, then `intro_1080.mp4` (scaled up). For smaller videos the 1080p file comes first.

If no intro/outro file is found → that part is skipped (no abort).

## Step 3: Brand the video

```bash
curl -s -X POST http://127.0.0.1:8787/brand/video \
  -H 'Content-Type: application/json' \
  -d '{
    "channel": "<channel_name>",
    "video_path": "<absolute path to the film>",
    "intro": true,
    "outro": true
  }'
```

Optional: `"logo_size": 220` (`--size`), `"output_path": "<absolute .mp4 path inside the
output folder>"` (other paths are refused with HTTP 400; default: `<video name>_branded.mp4`
next to the input). `--no-intro` → `"intro": false`,
`--no-outro` → `"outro": false`.

The call renders synchronously (minutes for long films; renders run one at a time). Do not add a
short curl timeout.

### What the server does

1. **Normalise intro, main and outro** to the main video's resolution and fps: scale to fit + pad
   (a 1080p intro is scaled up for a 4K film; a larger part is scaled down), H.264 CRF 18, yuv420p,
   AAC 192k **48 kHz stereo**. The main video's audio may be 24 kHz mono from narration; all parts
   must match or audio drops out at the joins. Parts without audio get silence.
2. **Concat** intro + main + outro.
3. **Brand logo** bottom-right, `size` px square, `pad` px from the edges. It covers the generator's
   watermark in that corner.
4. **4K badge** (when `4k_icon.png` exists AND the video width is ≥ 3840): 180 px high, top-right,
   40 px from the edges.

## Step 4: Apply to thumbnails (`--thumbnails`)

For each thumbnail PNG made by `/sw-thumbnail` (paths in its report):

```bash
curl -s -X POST http://127.0.0.1:8787/thumbnails/compose \
  -H 'Content-Type: application/json' \
  -d '{
    "image_path": "<thumbnail.png>",
    "channel": "<channel_name>",
    "output_path": "<thumbnail without _yt>_final.png"
  }'
```

This stamps the channel icon at 72x72, 16 px from the bottom-right corner, on a 1280x720 image.
Leave out `line1`/`line2` when the thumbnail already has its text, or the text is drawn again.

## Step 5: Verify

The response:

```json
{"output": ".../<name>_branded.mp4", "duration": 268.4, "width": 3840, "height": 2160,
 "intro": ".../intro_4k_2x.mp4", "outro": ".../outro_4k.mp4",
 "logo": {"path": ".../<channel_name>_icon.png", "size": 220, "pad": 40},
 "badge4k": ".../4k_icon.png"}
```

Optional read-only checks:
```bash
ffprobe -v quiet -show_entries format=duration -of csv=p=0 "<output>"
ffprobe -v quiet -show_entries stream=width,height -of csv=p=0 "<output>"
ls -lh "<output>"
```

Print:
```
Channel branding applied: <channel_name>
  Output: <output>
  Duration: X:XX (intro Xs + main Xs + outro Xs)
  Resolution: WxH
  Intro: <intro_file> (Xs)
  Outro: <outro_file> (Xs)
  Brand logo: <size>x<size> at bottom-right
  4K badge: 180px at top-right (if applied)
  Size: XXX MB
```

Next: `/sw-youtube-seo`, then upload the branded file in YouTube Studio.

## Common Issues

| Issue | Cause | Fix |
|-------|-------|-----|
| 400 "Icon not found" | No `<channel_name>_icon.png` | Place the icon in the channel directory |
| 400 "Video not found" | Wrong `video_path` | Use the absolute `output` path from the film call |
| Audio gap at intro/main join | Different audio formats | Handled: every part is re-encoded to 48 kHz stereo AAC |
| Resolution mismatch glitch | Intro is 1080p, main is 4K | Handled: parts are scaled to the main frame |
| Intro too long | Full-length intro | Provide `intro_4k_2x.mp4` (2x speed) or a trimmed intro |
| No intro/outro found | Files not in channel dir | Place `intro_4k.mp4` / `outro_4k.mp4` (or 1080 variants) in the channel directory |
| Logo covers content | Size too large | Use `--size N` (`logo_size`) |
| No 4K badge | Film is not 4K | Expected: Scenewright cannot upscale, so only 4K sources get the badge |
| Any other error | | Run `/sw-doctor` |
