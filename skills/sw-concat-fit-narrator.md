---
name: sw-concat-fit-narrator
description: Build the final film with each scene trimmed to its narration, narration mixed over the scene sound, text overlays burned and chains cross-dissolved, via the server's film endpoint; use it after /sw-gen-narrator.
---

Trim each scene video to fit its narration, burn text overlays, cross-dissolve chains, then
concatenate into the final film. Optional music bed and burned subtitles.

Usage: `/sw-concat-fit-narrator <video_id> [--buffer 0.5] [--orientation VERTICAL|HORIZONTAL] [--subtitles cinematic_gold] [--music <path>] [--4k]`

Default: trims each scene to `narration_duration + 0.5s`, keeps the source resolution, mixes
SFX + narration, burns the video's saved text overlays (from `/sw-gen-text-overlays`).
The server does all of it in one call: `POST /videos/<VID>/film` with `fit_narration: true`
(the default). No ad-hoc ffmpeg scripts.

## Step 1: Get project, video, and scenes

```bash
curl -s http://127.0.0.1:8787/videos/<VID>
# Get project_id from the video response
curl -s http://127.0.0.1:8787/projects/<PID>
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
```

Note: project name, video title (the film is named after it).

**CRITICAL: Never hardcode VERTICAL or HORIZONTAL.** The server resolves orientation from the
`orientation` you send, then the video's `orientation`, then the slot the scenes filled first.
Read the video's `orientation` and pass it explicitly when scenes have clips in both orientations.
Below, `<ori>` is the lowercase orientation (`horizontal` or `vertical`).

Scenes come back sorted by `display_order`.

## Step 2: Locate video + narration for each scene

**Video source** (the server's priority order, all local files):
1. `<ori>_upscale_url` (only on projects imported from an older tool; Scenewright cannot upscale)
2. `<ori>_video_url` (the clip downloaded from Flow)
3. `<project dir>/4k/scene_NNN_<SID>.mp4`
4. `<project dir>/scenes/scene_NNN_<SID>.mp4`

**Narration source:** `<project dir>/tts/scene_NNN_<SID>.wav`, written by `/sw-gen-narrator`
(`POST /videos/<VID>/narrate`). A WAV of 1 KB or less counts as missing.

`NNN` = zero-padded 3-digit `display_order` (000, 001, ...). The project dir is under
`$SCENEWRIGHT_OUTPUT_DIR` (default `~/.scenewright/output/`). Files are local; nothing expires.

**ABORT** if any scene has no completed video (`<ori>_video_status` not `COMPLETED`). Tell the user
to run `/sw-gen-videos` first. The film endpoint also refuses with 409 and `missing_display_orders`.

If a scene has no narration WAV, it keeps its full length (minus the head skip) and its own sound at
full volume. That is how on-screen dialogue scenes (Omni 1.2 Flash speaking in the characters' Flow
voices) stay audible: leave them without narration. A narrated scene's own sound is ducked to
`sfx_volume`.

## Step 3: Preview the cut for each scene

The server computes, per scene:

```
available = clip_duration - skip_head_s          # skip_head_s defaults to 1
cut       = min(narration_duration + buffer_s, available)   # no narration: cut = available
```

Before rendering, print the plan. Narration durations are in the `/sw-gen-narrator` report
(`duration` per scene from `POST /videos/<VID>/narrate`), or read them yourself:

```bash
ffprobe -v quiet -show_entries format=duration -of csv=p=0 "<project dir>/tts/scene_000_<SID>.wav"
```

```
Scene | TTS Duration | Cut Duration | Video Source
------|-------------|-------------|-------------
  000 |       6.30s |       6.80s | scene_000_8fdb...mp4
  001 |       5.86s |       6.36s | scene_001_4151...mp4
  002 |       5.63s |       6.13s | scene_002_faeb...mp4
  003 |       3.95s |       4.45s | scene_003_d6ba...mp4
  ...
Total estimated duration: XXXs (vs 320s at 8s each)
```

Ask the user to confirm before rendering.

## Step 4: Output resolution

The film takes the first clip's resolution; every other clip is scaled to fit and padded to it, so a larger clip is downscaled.

`--4k`: Not available in Scenewright: Flow's UI has no video upscale (`POST /videos/<VID>/upscale`
always answers 422), so the film cannot be raised to 4K.

## Step 5: Render the film

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/film \
  -H 'Content-Type: application/json' \
  -d '{
    "orientation": "VERTICAL",
    "fit_narration": true,
    "buffer_s": 0.5,
    "skip_head_s": 1,
    "sfx_volume": 0.3,
    "narration_volume": 1.5,
    "crossfade_chains": true,
    "crossfade_s": 0.5,
    "text_overlays": true,
    "fps": 24
  }'
```

Optional additions:
- `"subtitles": {"style": "cinematic_gold"}`: burn subtitles (see Step 8).
- `"music": {"path": "<absolute path to track>", "volume": 0.3, "fade_in_s": 2, "fade_out_s": 3}`:
  lay a music bed (a track you supply) under the whole film.

The call renders synchronously (minutes for long videos; renders run one at a time). Do not add a
short `-m` timeout to curl.

### What happens per scene (trim + normalise + mix, one pass)

**Scene WITH narration:**
- Input seek of `skip_head_s` (1 s) on the video only: skips Flow's static first frame. The
  narration starts at 0 s, so it plays from the very beginning of the trimmed scene.
- Output length `cut` (narration + buffer).
- Audio: `[video]volume=0.3` (SFX) and `[narration]volume=1.5` mixed with
  `amix=inputs=2:duration=first`; cut = min(narration + buffer_s, clip − skip_head_s),
  so the narration plays fully unless the clip is too short, in which case it is truncated. No `apad` (it generates infinite silence and stalls the render).
- Video: scaled and padded to the output frame, `fps` (24), H.264 CRF 18, yuv420p.

**Scene WITHOUT narration:** same head skip and normalisation, full remaining length, original audio.

**Audio is never stripped.** Output audio is always AAC 48 kHz stereo: narration models often write
24 kHz mono, which causes audio dropouts when concatenated with intros or outros. Clips without an
audio track get silence.

## Step 6: Text overlays (burned per scene)

Overlays are the video's saved map (`GET /videos/<VID>/text-overlays`, written by
`/sw-gen-text-overlays` with `PUT /videos/<VID>/text-overlays`). With no saved overlays this step is
skipped. Send `"text_overlays": false` to skip it on purpose.

### Text style mapping

| Style | Font Size (4K) | Font Size (1080p) | Color | Border |
|-------|---------------|-------------------|-------|--------|
| `stat` | 84 | 42 | white | black, 4 px at 1080p scale |
| `cost` | 84 | 42 | #FFD700 (gold) | black |
| `date` | 78 | 39 | #00FFFF (cyan) | black |
| `name` | 78 | 39 | white | black |

Sizes scale with the frame's short side (1080 = the 1080p sizes, 2160 = the 4K sizes).

### Horizontal position

Cycles deterministically by `display_order % 3`:
- `0` → **left** (40 px margin at 1080p, 80 px at 4K)
- `1` → **center**
- `2` → **right** (same margin)

### Vertical position

Upper-middle area, not the bottom: first line at 25% of the height, second line one line-height
below (60 px at 1080p, 120 px at 4K).

### Timing

Visible from 0.5 s until 0.5 s before the scene's cut.

The server draws overlays as transparent image layers, so quotes, colons and percent signs need no
escaping.

## Step 7: Chain cross-dissolve and final concat

Consecutive scenes are grouped into **segments**:
- A **chain segment** = consecutive scenes where each is a CONTINUATION of the previous one.
- A **standalone segment** = a single ROOT (or INSERT) scene not chained to its neighbours.

Single-scene segments are used as they are. Multi-scene chain segments get a cross-dissolve
(`xfade=transition=fade`, plus `acrossfade` on the audio) of `crossfade_s` (0.5 s) between each
pair. Then all segments are concatenated.

Result: smooth cross-dissolves within continuous action, hard cuts between independent scenes
(for example interview → cinematic → interview). Send `"crossfade_chains": false` for hard cuts
everywhere.

## Step 8: Subtitles and music

- SRT and VTT are always written next to the film when scenes have `narrator_text`, timed from each
  scene's start in the final film (after crossfades); each cue lasts its scene minus `buffer_s`, at
  least 2 s and never past the scene.
- `"subtitles": {"style": "..."}` also burns them in. Styles: `cinematic_gold` (antique gold
  `#E6C280` with dark shadow), `clean_white` (crisp white), `cyber_amber` (amber gold),
  `emerald_hud` (sci-fi HUD green).
- To write SRT/VTT without rendering, use `POST /videos/<VID>/subtitles`
  (`orientation`, `buffer_s`, `default_scene_duration_s`).
- `music`: the track loops if shorter than the film, fades in and out, and sits under the film's
  audio at `volume` (default 0.3).

## Step 9: Verify and report

The response lists the output and a per-scene breakdown:

```json
{
  "output": "<project dir>/videos/<VID>/<title-slug>_final.mp4",
  "duration": 248.6, "width": 2160, "height": 3840, "orientation": "VERTICAL",
  "scenes": [{"scene_id": "...", "display_order": 0, "source": "...",
              "narration": ".../tts/scene_000_<SID>.wav", "narration_duration": 6.3,
              "cut_duration": 6.8, "start": 0, "overlays": 2}],
  "subtitles": {"srt": "...", "vtt": "...", "burned": true},
  "music": null
}
```

The video record's `<ori>_url`, `duration` and `resolution` are updated.

Optional read-only checks:

```bash
ffprobe -v quiet -show_entries stream=width,height,codec_name,codec_type -of csv=p=0 "<output>"
ls -lh "<output>"
ffmpeg -t 10 -i "<output>" -af "volumedetect" -f null /dev/null 2>&1 | grep "mean_volume"
# mean_volume should be between -30 and -10 dB (not -inf)
```

Print:
```
Narrator-fit film complete: <project_name>
  Output: <output>
  Duration: X:XX (saved Ys vs full 8s scenes)
  Resolution: WxH
  Audio: AAC (SFX 30% + narrator 150%)
  Size: XXX MB
  Scenes: N (N with narration, M without)
  Buffer: 0.5s

Per-scene breakdown:
  000: 6.30s TTS → 6.80s cut (saved 1.20s)
  001: 5.86s TTS → 6.36s cut (saved 1.64s)
  ...
  Total saved: XXs
```

Note: the older tool named this file `<slug>_narrator_cut.mp4`; Scenewright writes `<title-slug>_final.mp4`
in the video's folder for both plain and narration-fitted films.

Next: `/sw-brand-logo`, then `/sw-youtube-seo`.

## Step 10: Multi-chapter master film (`--master`)

Not available in Scenewright: the multi-chapter master assembly (`build_master_film.py` in the older tool)
was not ported, and no endpoint joins several videos into one master.

If you need it, it is a manual and optional ffmpeg technique on the finished `_final.mp4` of each
chapter video (one Scenewright video per chapter):

1. **Chapter interstitial bumpers (3.5 s):**
   - 1280x720 / 3840x2160 title plates: obsidian background `#08080A`, antique gold dividing line
     `#B4914B`, dignified serif typography.
   - Ken Burns micro-zoom from 1.0x to 1.04x over 3.5 s
     (`zoompan=z='min(zoom+0.0003,1.04)':d=88:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`).
   - Acoustic tone: 40–60 Hz brown-noise sub-bass drone for a solemn, cinematic atmosphere.

2. **Dip-to-black transitions:**
   - Outgoing chapter tail: 0.8 s fade to black (`fade=t=out:st=<DUR-0.8>:d=0.8` and
     `afade=t=out:st=<DUR-0.8>:d=0.8`).
   - Incoming chapter head: 0.8 s fade from black (`fade=t=in:st=0:d=0.8` and `afade=t=in:st=0:d=0.8`).
   - The bumper sits between chapters as an acoustic and visual bridge.

3. **Multi-layer audio balance:**
   - Narration: `volume=1.40` (+2.9 dB for presence). In Scenewright set this per chapter with
     `narration_volume` on the film call.
   - Flow ambient / foley: `volume=0.25` (-12 dB, so background never fights the voice); per chapter
     via `sfx_volume`.
   - Bumper drone / chapter stinger: `volume=0.50`.

4. **Subtitles:** render each chapter with `"subtitles": {"style": "cinematic_gold"}` (or another
   style) so they are already burned in before you join the chapters.

Always give bumpers an audio stream (drone or silence), keep every part at the same resolution, fps
and 48 kHz stereo AAC before concatenating.

---

## Common Issues

| Issue | Cause | Fix |
|-------|-------|-----|
| Narration cuts out mid-sentence | Buffer too small, or the clip is shorter than the narration | Increase `buffer_s` (e.g. `1.0`); if the clip length is the limit, shorten `narrator_text`, use a longer clip or set `skip_head_s` to 0 |
| Narration missing on some scenes | No WAV, or WAV under 1 KB | Re-run `/sw-gen-narrator` for those scenes |
| 409 "No local ... clip" | Scene video not generated or downloaded | Run `/sw-gen-videos`; check `GET /jobs?project_id=<PID>` |
| Wrong orientation | Clips in both orientations | Pass `orientation` explicitly |
| Video is 1080p not 4K | Source clips are 1080p | Expected: Scenewright cannot upscale |
| Scene order wrong | `display_order` wrong | Fix with `PATCH /scenes/<SID>` and render again |
| Overlays missing | Nothing saved for this video | Run `/sw-gen-text-overlays` |
| 400 "Music file not found" | Wrong `music.path` | Use the absolute path of an existing track |
| Any other error | | Run `/sw-doctor` |
