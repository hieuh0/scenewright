---
name: sw-youtube-seo
description: Generate SEO-optimized YouTube metadata (hook titles, 3-zone description, hashtags, tags, chapter timestamps) for a project video; use before uploading to YouTube.
---

# sw-youtube-seo — Generate YouTube Metadata (SEO-Optimized)

Generate SEO-optimized YouTube metadata: hook title, description, hashtags, and niche keywords.

Usage: `/sw-youtube-seo <project_id> [--video <VID>] [--channel <CHANNEL>] [--language vi] [--niche military-documentary]`

How the work is split in Scenewright:
- **You (or the `seo_writer` CLI role)** write the creative draft: titles, hook,
  summary, background, chapter names, hashtags and tags (Steps 2-7).
- **The server** (`POST /videos/<VID>/seo`) applies the channel rules, fits the
  title and the 500-character tag limit, merges channel hashtags and default tags,
  computes chapter timestamps from scene durations, assembles the 3-zone
  description and saves `youtube_seo.json` in the video's output folder.

## Step 1: Load project context + channel rules

```bash
curl -s http://127.0.0.1:8787/projects/<PID>
curl -s http://127.0.0.1:8787/projects/<PID>/videos
curl -s http://127.0.0.1:8787/videos/<VID>/scenes
curl -s http://127.0.0.1:8787/projects/<PID>/entities
```

Extract:
- **Story**: full narrative arc — what happens, conflict, resolution
- **Characters**: key names (for title/description keyword density)
- **Language**: target audience language (vi, en, etc.)
- **Material/genre**: realistic, anime, etc. → determines niche
- **Video duration**: from scene count × avg duration

### Load channel rules (if channel specified)

If `--channel <CHANNEL>` is provided (or inferred from context), read the channel's
rules (the server loads `channel_rules.json` from
`~/.scenewright/youtube/channels/<CHANNEL>/`):

```bash
curl -s http://127.0.0.1:8787/youtube/channels/<CHANNEL>
```

Extract from `rules.seo`:
- **`niche`** → use as niche in Step 2 (skip guessing)
- **`default_tags`** → merged into tags (the server puts them first)
- **`always_include_hashtags`** → prepended to the hashtag list (the server does it)
- **`hashtag_language`** → language mix strategy for you to follow (e.g., `mixed_vi_en`); the server does not use it
- **`title_max_chars`** → hard limit in Step 3 (default: 65; the server cuts longer titles)
- **`default_category`** → YouTube category ID (default `25`); the server does not return it, so set the category in YouTube Studio
- **`content_policy.ai_disclosure`** → inserted verbatim in Zone 3 of the
  description by the server. If present, this AI disclosure appears in every
  generated description. It discloses that visuals are AI-generated while content
  is based on real events.

If the channel has no `channel_rules.json`, the server uses defaults; detect the
niche from project content.

## Step 2: Identify the NICHE

The niche determines which keywords, hashtags, and competitors to target.

**If channel rules loaded** and `seo.niche` exists, use it directly (e.g., `geopolitics-military-documentary`). Skip classification below.

**Otherwise**, based on project genre + content, classify into a niche:

| Content Type | Niche | Example Keywords |
|-------------|-------|-----------------|
| Military story | military-documentary | chiến tranh, hải quân, tàu chiến, quân sự |
| Romance | drama-romance | tình yêu, phim tình cảm, cảm động |
| Action/Heist | action-thriller | hành động, kịch tính, phim hành động |
| Historical | history-education | lịch sử, sự kiện, phim tài liệu |
| Fantasy | fantasy-animation | phép thuật, phiêu lưu, anime |
| Horror | horror-suspense | kinh dị, rùng rợn, bí ẩn |

Pass it as `niche` in Step 8.

## Step 3: Generate HOOK TITLE

The title is the #1 SEO factor. It must:

### Rules:
- **`seo.title_max_chars` from channel rules** (default: 65) — hard limit. YouTube truncates at ~70
- **Primary keyword in first 5 words** (YouTube weighs early words higher)
- **Power word** to trigger click: SHOCKING, SECRET, IMPOSSIBLE, ATTACK, DEADLY, LAST
- **Curiosity gap** — promises information viewer doesn't have yet
- **Number or specificity** — "2 Million Barrels" is stronger than "lots of oil"
- **Brackets/parentheses** boost CTR: [FULL MOVIE] (Eng Sub) {4K}
- **Language match** — title in target language, but include English keywords if audience searches bilingually

### Title formulas (pick best fit):

1. **Question hook**: `Tại Sao Iran Tấn Công Tàu Dầu Mỹ? | Chiến Dịch Hormuz Shield [Phim Tài Liệu]`
2. **Statement shock**: `Iran Tấn Công Tàu Dầu Mỹ — Hải Quân Mỹ Phản Ứng Thế Nào? [4K]`
3. **Number + stakes**: `2 Triệu Thùng Dầu vs 6 Tàu Tấn Công Iran | Eo Biển Tử Thần Hormuz`
4. **Challenge/Impossible**: `Vượt Qua Eo Biển Tử Thần — Nhiệm Vụ Bất Khả Thi Của Hải Quân Mỹ`
5. **Revelation**: `Bí Mật Chiến Dịch Hormuz Shield — Khi Iran Phong Tỏa Eo Biển Hormuz`

### Generate 3 title variants, ranked by SEO strength.

For each title, explain:
- Primary keyword and position
- Power word used
- Estimated search volume reasoning
- Character count

They go into the draft as `titles` (1-5 entries, best first).

## Step 4: Generate DESCRIPTION

YouTube description has 3 zones with different SEO purposes. You write the
creative parts (`hook`, `summary`, `background`); the server assembles the zones.

### Zone 1: Above the fold (first 150 chars — visible without "Show more")

```
[HOOK SENTENCE — restate the title promise with more detail]
[CALL TO ACTION — subscribe/like]
```

This zone MUST contain:
- Primary keyword (same as title)
- Secondary keyword
- Emotional hook matching title

Write the hook sentence as `hook`; the server adds the call to action.

### Zone 2: Main body (150-2000 chars)

```
[STORY SUMMARY — 3-5 sentences, keyword-rich but natural]

[CHAPTER TIMESTAMPS — if video has clear sections]
00:00 — [Section name with keyword]
01:23 — [Section name with keyword]
...

[CONTEXT/FACTS — educational value, real-world context]
```

Rules:
- **Timestamps** boost SEO (YouTube indexes them as chapters)
- **Keyword density**: primary keyword 3-5 times, secondary 2-3 times
- **Natural language** — don't keyword-stuff, write for humans
- **Links to related videos** (placeholder for user to fill)

Write the story summary as `summary` and the context/facts as `background`.

### Zone 3: Footer (2000-5000 chars)

```
[AI DISCLOSURE — from channel rules]
[TAGS/KEYWORDS — natural sentence form]
[HASHTAGS]
[COPYRIGHT/DISCLAIMER]
```

### Full description layout (assembled by the server):

```
[Zone 1 — Hook + CTA]
{hook}

Like & Subscribe for more {niche} content!
Turn on notifications to never miss a video.

[Zone 2 — Body]
{summary}

Timestamps:
{timestamps_from_chapters}

Background:
{background}

[Zone 3 — AI Disclosure + Footer]
{ai_disclosure_from_content_policy_if_present}

#hashtag1 #hashtag2 #hashtag3 ... #hashtag15

© {year} {channel_name}. All rights reserved.
```

Keyword-rich sentences and social-link placeholders are not added by the server;
if the user wants them, paste them into YouTube Studio or append them to the
printed description before upload.

## Step 5: Generate HASHTAGS

YouTube allows up to 15 hashtags (first 3 shown above title).

**If channel rules loaded**: the server prepends `seo.always_include_hashtags`
(e.g., `#PhimTàiLiệu #QuânSự`) as the first hashtags in Tier 1. Use
`seo.hashtag_language` to control language mix (`mixed_vi_en` = Vietnamese + English).

### Hashtag strategy (3 tiers):

**Tier 1 — High volume, broad (5 hashtags):**
Niche-level tags that get massive search. Place first 3 here (shown above title).
Start with `always_include_hashtags` from channel rules if available.
```
#PhimTàiLiệu #QuânSự #HảiQuân
```

**Tier 2 — Medium volume, specific (5 hashtags):**
Topic-specific tags matching this video's content.
```
#EoBiểnHormuz #IranVsMỹ #TàuChiến #ChiếnDịchHormuzShield #TàuDầu
```

**Tier 3 — Long-tail, niche (5 hashtags):**
Highly specific tags with less competition — easier to rank.
```
#USSArleighBurke #IRGC #StraitOfHormuz #NavalEscort #OilTanker
```

### Hashtag rules:
- NO spaces in hashtags: `#PhimTàiLiệu` not `#Phim Tài Liệu`
- Mix languages if audience is bilingual: Vietnamese + English
- First 3 hashtags = most important (shown above title)
- Don't use irrelevant trending tags (YouTube penalizes this)
- Include both Vietnamese and English versions of key terms

They go into the draft as `hashtags`.

## Step 6: Generate KEYWORDS (Tags)

YouTube tags (different from hashtags) are hidden metadata. Max 500 characters total, counted as YouTube does: a comma between tags counts 1 and a tag containing a space counts 2 more for its quotes; `<`, `>`, `,` and `"` are replaced by spaces.

**If channel rules loaded**: the server merges `seo.default_tags` (e.g.,
`["phim tài liệu", "quân sự", "lịch sử", ...]`) first, then your video-specific
tags, deduplicates, and drops what does not fit in 500 characters (reported as
`dropped_tags`). Put your most important tags first.

### Keyword research approach:

**1. Primary keywords (exact match — highest priority):**
What would someone TYPE to find this video?
```
eo biển hormuz, iran tấn công tàu dầu, hải quân mỹ, chiến dịch hormuz shield
```

**2. Secondary keywords (broad match):**
Related topics that expand reach.
```
phim tài liệu quân sự, chiến tranh iran mỹ, tàu khu trục, strait of hormuz
```

**3. Long-tail keywords (low competition, high intent):**
Specific phrases people search for.
```
iran đóng cửa eo biển hormuz, uss arleigh burke, tàu dầu vlcc, irgc navy
```

**4. Trending/seasonal keywords:**
Current events that make this topic relevant.
```
iran 2024, trung đông căng thẳng, giá dầu tăng, chiến tranh trung đông
```

**5. English crossover keywords:**
For bilingual audiences and international reach.
```
strait of hormuz, iran navy, us navy, oil tanker escort, hormuz shield
```

### Keyword rules:
- Total max 500 characters
- Most important keywords first
- Mix exact match + broad match
- Include common misspellings if relevant
- Include both singular and plural forms
- Don't repeat keywords already in title/description

They go into the draft as `tags`.

## Step 7: Generate TIMESTAMPS

Name the chapters; the server computes the times from scene durations.

```
For each scene group (every 4-5 scenes = 1 chapter):
  first scene's display_order = where the chapter starts
  chapter title = summarize what happens in those scenes (keyword-rich)
```

Draft form: `"chapters": [{"scene": 0, "title": "Giới thiệu — Eo biển Hormuz tử thần"}, ...]`.
The first chapter must start at scene 0, and YouTube only shows chapters when
there are at least 3, each lasting at least 10 s (otherwise the server writes no timestamps).

Resulting format:
```
00:00 Giới thiệu — Eo biển Hormuz tử thần
00:25 Lầu Năm Góc ra lệnh — Chiến dịch Hormuz Shield
01:05 Hải quân Mỹ xuất kích — USS Arleigh Burke
01:45 Iran triển khai IRGC — Căng thẳng leo thang
02:20 Đối đầu trên biển — Tàu cao tốc Iran tấn công
03:00 Phát hiện thủy lôi — Nguy hiểm chết người
03:35 Kết thúc — Vượt qua eo biển tử thần
```

## Step 8: Build the metadata

### Mode A: you wrote the draft (Steps 3-7)

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/seo \
  -H 'Content-Type: application/json' \
  -d '{
    "channel": "<CHANNEL>",
    "language": "vi",
    "niche": "military-documentary",
    "draft": {
      "titles": ["<title 1>", "<title 2>", "<title 3>"],
      "hook": "<hook sentence>",
      "summary": "<3-5 sentence story summary>",
      "background": "<2-3 sentences of real-world context>",
      "chapters": [{"scene": 0, "title": "<chapter 1>"}, {"scene": 4, "title": "<chapter 2>"}, {"scene": 9, "title": "<chapter 3>"}],
      "hashtags": ["#Tag1", "#Tag2"],
      "tags": ["keyword one", "keyword two"]
    }
  }'
```

### Mode B: let the `seo_writer` CLI role write the draft

Omit `draft`; the server asks the CLI configured for `seo_writer` (see
`/sw-change-provider`) using the same rules. If `seo_writer` is set to `manual`,
the call answers 400: write the draft yourself (Mode A).

The answer holds `titles` (`title`, `chars`), `description`, `hashtags`, `tags`,
`tag_chars`, `dropped_tags`, `timestamps`, `written_by` and `file` (the saved
`youtube_seo.json`).

## Step 9: Output all metadata

**CRITICAL: Print ALL metadata directly to terminal as plain text.**
The user needs to copy-paste from the terminal into YouTube Studio.
Do NOT just point to the file — the user should NOT need to open any file.
Print each section with clear separators so they can copy individual parts.

```
═══════════════════════════════════════════
  YouTube SEO Metadata — {project_name}
═══════════════════════════════════════════

📌 TITLE OPTIONS (pick one):

  1. {title_v1} ({char_count} chars)
     Keywords: {primary}, {secondary}

  2. {title_v2} ({char_count} chars)
     Keywords: {primary}, {secondary}

  3. {title_v3} ({char_count} chars)
     Keywords: {primary}, {secondary}

📝 DESCRIPTION:
─────────────────
{full_description}

#️⃣ HASHTAGS (copy all):
─────────────────
{all_15_hashtags_on_one_line}

🏷️ TAGS (paste into YouTube Studio):
─────────────────
{comma_separated_tags_under_500_chars}

⏱️ TIMESTAMPS (paste into description):
─────────────────
{timestamp_list}

📊 SEO SCORE:
─────────────────
  Title keyword position: {1st/2nd/3rd word}
  Description keyword density: {X}%
  Hashtag coverage: {broad}% / {specific}% / {longtail}%
  Tag character usage: {tag_chars}/500 (dropped: {dropped_tags})
  Timestamp chapters: {N}
  Estimated niche: {niche_name}
  Written by: {written_by}
```

## Step 10: Backup

The server already saved a backup: `file` in the answer (`youtube_seo.json` in the
video's folder under the project output dir). The primary output is the terminal
print in Step 9. Paste the title, description and tags into YouTube Studio when you upload.

## SEO Best Practices Reference

| Factor | Weight | Optimization |
|--------|--------|-------------|
| Title | 30% | Primary keyword in first 5 words, power word, 60-70 chars |
| Description | 25% | Keyword in first 150 chars, timestamps, 2000+ chars total |
| Tags | 15% | Mix exact + broad + long-tail, max 500 chars |
| Hashtags | 10% | First 3 = broad niche, next 12 = specific + long-tail |
| Timestamps | 10% | Chapter markers boost watch time + SEO |
| Thumbnail | 10% | (Handled by /sw-thumbnail) |

## Common Mistakes

| Mistake | Why it hurts | Fix |
|---------|-------------|-----|
| Keyword stuffing in title | YouTube penalizes unnatural titles | Use 1-2 keywords naturally |
| Generic description | Missed SEO opportunity | Write 2000+ chars with keywords |
| No timestamps | Loses chapter indexing benefit | Add timestamps every 30-60s (at least 3 chapters) |
| English-only tags for VN audience | Misses local search | Mix Vietnamese + English |
| Too many broad hashtags | Competes with giant channels | Use 5 broad + 10 specific/long-tail |
| Title > 70 chars | Gets truncated on mobile | Keep under 65 chars ideally |
| No CTA in description | Lower engagement signals | The server adds one above the fold |
