---
name: sw-gen-text-overlays
description: Extract key data points (dates, names, stats, costs) from each scene's narrator text and save them as the video's text overlays for the film render; use it after /sw-gen-narrator and before /sw-concat-fit-narrator.
---

# sw-gen-text-overlays — Generate Text Overlays from Narrator Text

Analyze the narrator text of each scene and extract key data points (dates, locations, statistics,
milestones, costs) into the video's text overlays, which `/sw-concat-fit-narrator` burns into the film.

Usage: `/sw-gen-text-overlays <video_id> [--language vi]`

- `video_id` — the video to generate overlays for
- `--language` — target language code (default: auto-detect from narrator text). **All overlay text
  MUST be in this language with proper diacritics/characters.**

## Step 1: Load project, video, scenes

```bash
curl -s http://127.0.0.1:8787/videos/<VID>
# Get project_id
curl -s http://127.0.0.1:8787/projects/<PID>
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
# Existing overlays of this video, if any ({} when none)
curl -s http://127.0.0.1:8787/videos/<VID>/text-overlays
```

Scenes come back sorted by `display_order`.

## Step 2: Detect target language

If `--language` is not provided, auto-detect from the first scene's `narrator_text`:
- Vietnamese diacritics (ắ, ề, ổ, ử, ơ, etc.) → `vi`
- Spanish characters (ñ, á, é, etc.) → `es`
- Default → `en`

**CRITICAL RULE: All overlay text MUST be written in the detected language with full diacritics and
proper characters. NEVER strip diacritics or romanize.**

Examples:
- Vietnamese: "Chiến dịch Tapalpa" NOT "Chien dich Tapalpa"
- Vietnamese: "Tiền thưởng" NOT "Tien thuong"
- Spanish: "Operación Tapalpa" NOT "Operacion Tapalpa"

## Step 3: Analyze each scene's narrator text

For each scene with `narrator_text`, extract data points that fit these overlay categories:

### Overlay styles

| Style | What to extract | Color |
|-------|----------------|-------|
| `date` | Dates, times, timestamps, time references | Cyan |
| `name` | Locations, operation names, people, organizations | White |
| `stat` | Numbers, quantities, distances, technology milestones | White |
| `cost` | Casualties, monetary values, damage, human cost | Gold |

### Extraction rules

1. **NOT every scene needs overlays.** Only add overlays when there's a clear, impactful data point.
2. **Target ~40-50% of scenes** having overlays (e.g., 25-30 out of 60 scenes).
3. **Max 2 text items per scene** — one primary, one secondary.
4. **Keep text SHORT** — max 40 characters per overlay item (one line). Abbreviate if needed.
5. **Prioritize hard data** — numbers, dates, names, costs over descriptive text.
6. **Avoid repeating** the same information across adjacent scenes.

### What makes a good overlay

Good:
- "22 tháng 2, 2026" (specific date)
- "Tiền thưởng: $15,000,000" (hard number)
- "Guadalajara, Jalisco" (specific location)
- "25 lính hy sinh — 70+ người chết" (casualty stats)
- "Net-Centric Warfare" (tech milestone — keep original English terms)

Bad:
- "Mọi thứ thay đổi" (too vague)
- "Tình hình rất căng thẳng" (no data point)
- "Chiến dịch tiếp tục" (no specific info)

### Special handling

- **Technical terms** (Net-Centric Warfare, RPG, DEA, CJNG, FIFA): keep in original language/acronym.
- **People names**: keep original spelling (El Mencho, El Pelón, Nemesio Oseguera Cervantes).
- **Currency**: use `$X,XXX,XXX` format with dollar sign.
- **Casualty numbers**: pair with context (e.g., "25 lính hy sinh" not just "25").

## Step 4: Build the overlay map

A JSON object whose keys are scene `display_order` values (as strings) and whose values are arrays
of overlay items:

```json
{
  "0": [
    {"text": "22 tháng 2, 2026", "style": "date"},
    {"text": "Tapalpa, Jalisco, Mexico", "style": "name"}
  ],
  "8": [
    {"text": "Mật danh: Chiến dịch Tapalpa", "style": "name"},
    {"text": "6 trực thăng — hàng trăm đặc nhiệm", "style": "stat"}
  ]
}
```

## Step 5: Validate and save

Before saving, validate:
1. All text is in the correct target language with proper diacritics
2. No text exceeds 40 characters
3. No scene has more than 2 overlay items (and none has an empty list)
4. Every key is the `display_order` of a scene of this video
5. All styles are one of: `date`, `name`, `stat`, `cost`

The server enforces 1-2 items per scene and at most 40 characters per item, and answers 400 (with `unknown_display_orders` for bad keys).

Print a validation table:

```
Scene | Style | Text (40 char max)
------|-------|-------------------
  000 | date  | 22 tháng 2, 2026
  000 | name  | Tapalpa, Jalisco, Mexico
  008 | name  | Mật danh: Chiến dịch Tapalpa
  ...
Total: X overlays across Y scenes (Z% coverage)
```

Save (this replaces the video's whole overlay map):

```bash
curl -s -X PUT http://127.0.0.1:8787/videos/<VID>/text-overlays \
  -H 'Content-Type: application/json' \
  -d '{"0": [{"text": "22 tháng 2, 2026", "style": "date"}, {"text": "Tapalpa, Jalisco, Mexico", "style": "name"}],
       "8": [{"text": "Mật danh: Chiến dịch Tapalpa", "style": "name"}]}'
# → {"file": "<project dir>/videos/<VID>/text_overlays.json", "scenes": 2, "items": 3}
```

Verify:

```bash
curl -s http://127.0.0.1:8787/videos/<VID>/text-overlays
```

## Step 6: Report

```
Text overlays generated: <project_name>
  Language: <detected_language>
  Scenes with overlays: X/Y (Z%)
  Total overlay items: N
  Styles: date=A, name=B, stat=C, cost=D
  Output: <file from the save response>

Ready for /sw-concat-fit-narrator
```

The film render burns them by default (`text_overlays: true` on `POST /videos/<VID>/film`).

## Common Issues

| Issue | Cause | Fix |
|-------|-------|-----|
| Text without diacritics | Language not detected | Pass `--language vi` explicitly |
| Too many overlays | Over-extraction | Aim for 40-50% scene coverage |
| Text too long (400) | Not abbreviated | Keep under 40 chars, use short forms |
| 400 `unknown_display_orders` | Keys are list indexes, not `display_order` | Use each scene's `display_order` |
| Overlays feel repetitive | Adjacent scenes have similar data | Space out overlays, skip adjacent scenes |
| Overlays on the wrong scenes after reordering | Keys follow `display_order` | Regenerate the map after inserting or moving scenes |
