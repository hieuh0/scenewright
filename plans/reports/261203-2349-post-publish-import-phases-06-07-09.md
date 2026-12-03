# Phases 06, 07 and 09 report: post-production, publishing, Flow Kit import

Date: 2026-12-04 (Asia/Saigon). Branch: `feat/post-publish-import`. Status: done;
three features need a live run by the user (listed at the end).

## What was built

### Phase 06: post-production (`apps/server/src/post-production`, `media`, `review`)

- **Final film** (`POST /videos/:id/film`). For each scene it takes the best
  local clip (upscale, then video, then Flow Kit's `4k/scene_NNN_<id>.mp4`).
  It skips the 1 s static head and cuts the scene to narration length plus a
  0.5 s buffer, never past the clip's end. Narration is mixed over the clip's
  own sound (SFX 0.3, narration 1.5, as in `/fk-concat-fit-narrator`). Every clip
  is normalised to the first clip's resolution (never downscaled), with h264,
  AAC at 48 kHz stereo and a fixed fps. Then it burns text overlays,
  cross-dissolves CONTINUATION chains (xfade/acrossfade), stream-copy
  concatenates the parts, lays a looped and faded music bed underneath, and
  burns subtitles. The SRT and WebVTT files are always written. The video row
  gets the film's path, duration and resolution. With `fit_narration: false`
  the same endpoint is a plain concat.
- **Text overlays** (`GET/PUT /videos/:id/text-overlays`). They follow Flow
  Kit's `text_overlays.json` rules: at most 40 characters, at most 2 per scene,
  and the styles `date`, `name`, `stat` and `cost` with Flow Kit's colours and
  1080p and 4K sizes. Alignment cycles left, centre and right by
  `display_order % 3`.
- **Subtitles** (`POST /videos/:id/subtitles`, plus inside the film step). This
  ports `generate_subtitles.py`: two-line wrapping at 42 characters, SRT and
  VTT output, and the four burn styles.
- **TTS with OmniVoice** (`POST /tts/generate`, `POST /videos/:id/narrate`, and
  voice templates through `GET/POST/DELETE /tts/templates[/:name]` and
  `POST /tts/templates/import`). It runs `python3.10 -c <script> <json>` the way
  `tts.py` does, keeping the tail fade and pad and the batch mode that loads the
  model once. `TTS_PYTHON_BIN` overrides the interpreter. Voice import copies a
  WAV into `~/.scenewright/tts-templates/`; the transcript comes from the
  request or from faster-whisper in the same interpreter. A missing
  interpreter returns 503 with instructions. Reference audio must be a
  template or a file under the output directory.
- **Suno music** (`/music/*`). This ports the client and every route:
  generate, lyrics, extend, vocal removal, WAV conversion, task, poll, download
  into the project's `music/`, callback and credits. The key is read only from
  `SUNO_API_KEY`. Without it the routes return 503.
- **AI review** (`POST /videos/:id/review`, `POST /scenes/:id/review`,
  `review-sheets`, `review-submit`). The server builds contact sheets and calls
  the CLI configured for the `video_review` role (`claude` may only Read, `agy`
  is steered to its file tool and its tool denials are rejected, `codex` runs
  read-only with `-i` images). The answer is parsed and scored with Flow Kit's
  rules: key repairs, severity validation, the CRITICAL cap, weights, verdict
  and fix guide (the comments). Roles live in `app_state`
  (`GET/PATCH /cli-providers/roles`, `GET /cli-providers/:provider/models`),
  and there are two roles: `video_review` and `seo_writer`.

### Phase 07: publishing (`apps/server/src/publishing`)

- **Thumbnail job** (`POST /projects/:id/thumbnail-jobs`). It inserts a QUEUED
  `provider_job` (`kind: image`, `driver: agent` by default,
  `extra.purpose: thumbnail`) validated with the shared
  `ProviderJobCreateSchema`. The queue and extension belong to the other branch.
- **Thumbnail compositing** (`POST /thumbnails/compose`). sharp letterboxes the
  image to 1280x720, draws the hook line (gold) and the context line (white),
  and places a 72 px logo 16 px from the bottom-right corner.
- **Channel branding** (`POST /brand/video`). This ports `/fk-brand-logo`: an
  optional intro and outro picked by resolution, normalised to the main video,
  then the logo bottom-right (220/40 at 4K, 130/24 at 1080p, 110/16 at 720p,
  scaled below that) and the 4K badge top-right on 4K masters.
- **SEO** (`POST /videos/:id/seo`). The creative draft (titles, hook, summary,
  chapters, hashtags, tags) comes from the request or from the `seo_writer`
  CLI role. The server enforces the channel title limit, deduplicates
  hashtags (`#NoSpaces`, at most 15), merges the channel default tags, applies
  the **tag rule that counts quotes** (`sum(len + 2 if the tag has a space) +
  commas <= 500`, counted in code points), builds chapter timestamps only when
  YouTube would accept them, and assembles the three-zone description with the
  AI disclosure. A copy is saved as `youtube_seo.json`.
- **YouTube upload** (`POST /youtube/channels/:channel/upload`, plus `GET` status
  and `/schedule`). It uses `@googleapis/youtube`. The OAuth secrets and token
  live in `~/.scenewright/youtube/channels/<channel>/`, and the token is written
  with mode 0600. `scenewright youtube-auth <channel>` runs the loopback consent
  flow. `privacy_status` is a parameter (default `private`); `schedule_at`
  forces private plus `publishAt`. #Shorts is added for vertical clips under
  61 s, the thumbnail is set, and the upload history and channel rules (per day,
  minimum gap, avoided hours) are kept.

### Phase 09: Flow Kit import (`apps/server/src/import`, `src/cli.ts`)

- `scenewright import-flowkit <db> [--target] [--project <id>]... [--backup-dir] [--flowkit-output] [--json]`.
- First it backs the source up with SQLite's backup API to
  `~/.scenewright/backups/flow_agent-<UTC stamp>.db`. The copy is switched to a
  rollback journal so it is one file, and it is checked with `quick_check`.
  The source is opened `readonly` with `query_only`.
- It copies projects, linked entities (an entity already in Scenewright is
  linked, not duplicated), videos and scenes with their original ids, statuses,
  media ids, narration and chain links. Custom materials come along with their
  project. Invalid enum values fall back to the defaults and produce a warning.
  A CONTINUATION whose parent is in another video becomes ROOT, with a warning.
- Media: a `file://` URL or absolute path that exists is linked by path. A
  signed URL with a downloaded 4K copy in Flow Kit's `output/<slug>/4k/` uses the
  copy. Any other signed URL leaves the slot empty and is recorded as
  `NEEDS_REDOWNLOAD` in `media_redownload`, keeping the media id. Flow is never
  called. A local file that is gone is recorded as `MISSING_LOCAL_FILE`.
- Runtime state (`request`, `provider_job`) is not imported. Each project is
  imported in its own transaction and recorded in `flowkit_import`. A project
  that was already imported is skipped.

## Verification

- `pnpm install && pnpm -r build && pnpm test && pnpm lint && pnpm typecheck` all
  pass from the worktree: 193 server tests and 9 shared tests.
- **Phase 06 acceptance** (`test/film.integration.test.ts`). It makes two 4 s
  `testsrc`/`testsrc2` clips with their own tones, two narration WAVs (24 kHz
  mono) and a 1.5 s music track. The film is checked with ffprobe: h264
  640x360, AAC 48 kHz stereo, exactly one video and one audio stream, and a
  duration of 4.2 s (2.0 + 2.7 − 0.5 crossfade). `volumedetect` shows the audio
  is not silent. The burned cyan overlay and white subtitle are confirmed by
  pixel comparison against the source frame. Review scoring is tested on the
  sample answers in `test/fixtures/review/` (claude fenced JSON, agy envelope,
  agy denial, codex output file) through an injected process runner.
- **Phase 07**: the tag rule (exact 500 boundary, quotes, code points,
  deduplication), SEO assembly from a sample `seo_writer` answer, compositing
  (size, logo pixel, gold text), the logo watermark on a video (pixel under
  the logo, outro appended), queuing the thumbnail job, schedule rules in the
  channel's time zone, and upload through an injected `YoutubeApi` covering
  privacy, scheduling, title cutting with #Shorts, tag fitting, thumbnail and
  history. A channel without OAuth returns 409.
- **Phase 09, real run.** I ran
  `node dist/cli.js import-flowkit /Users/hieuho/Desktop/flowkit/flow_agent.db --target <temp>/scenewright.db`.
  The backup is `~/.scenewright/backups/flow_agent-20261203-171832Z.db` (quick_check ok).
  Project `72da1ed2-b6c8-4b31-aae9-fecaf509cf67` came in with **5 entities, 1
  video and 2 scenes** (ROOT, then CONTINUATION with its parent). The API serves
  them (`/projects/:id/entities` returns 5). The SHA-256 of `flow_agent.db`,
  `-wal` and `-shm` is the same before and after. The test DB was a temporary
  file and has been deleted.

## Decisions

- **Text is rendered with sharp, not drawtext or libass.** Homebrew ffmpeg 9 on
  this machine has neither `drawtext` nor `subtitles`, a problem Flow Kit also
  hit. Overlays and subtitles become transparent PNG layers (SVG through
  librsvg and fontconfig, so Vietnamese diacritics render), composited with
  `overlay=...:enable='between(t,a,b)'`. Contact-sheet timestamps are drawn the
  same way, so they are present on every ffmpeg build.
- **Subtitles are timed from the real cut lengths** of the assembled film
  (including crossfade offsets), not from fixed 8 s scenes.
- **`amix` uses `duration=first`**, as in Flow Kit. The music bed uses
  `normalize=0`, so the film's audio stays at full level, which matches Flow
  Kit's amerge-and-pan sum.
- **The review backend is CLI only.** The Anthropic SDK backend (it needs an
  API key and costs money) and the Flow `get_media` re-fetch (an RPC) were not
  ported. Reviews use local clips only. Flow Kit's `muse` provider is now
  `manual` (sheets plus hand scores). The `review-regenerate` endpoint was not
  ported, because enqueuing regenerations belongs to the queue phases (03-05).
- **Roles are stored in `app_state`** (key `cli_roles`) instead of
  `providers.json`. A new `seo_writer` role lets SEO copy come from a CLI.
  The routes are under `/cli-providers/*` so they do not collide with a media
  `/providers` route from the queue branch.
- **The YouTube package is `@googleapis/youtube`**, googleapis' official
  per-API package, rather than the full `googleapis` bundle (about 150 MB). The
  client code is the same.
- **Channel rules are evaluated in the channel's time zone** (default
  `Asia/Ho_Chi_Minh`). Flow Kit compared UTC hours with local `avoid_hours`.
- **State lives outside the repo.** `SCENEWRIGHT_HOME` (default
  `~/.scenewright`) holds output, templates, YouTube credentials and backups.
  `SONG_TEMPLATES_DIR` defaults to `~/.scenewright/song-templates`, because the
  templates are skill data for phase 08 to bring over.
- **Migrations.** Mine is `003-flowkit-import.sql`. The runner now sorts by
  number, then by name, and still rejects duplicates and gaps, so a collision
  with the queue branch fails loudly until it is renumbered. I added
  `flowkit_import` and `media_redownload` to the table list in
  `test/migrate.test.ts`, so expect a one-line conflict there at merge.
- **The thumbnail job is a direct `INSERT` into `provider_job`**
  (`publishing/thumbnail.ts`). Once the queue branch adds its job repository,
  this should call that repository instead.

## Flow Kit `scripts/` review

| Script | Decision |
|---|---|
| `generate_subtitles.py` | Kept: ported (subtitles module and film step) |
| `statusline.sh`, `sync_skills.py`, `validate_skills.py` | Kept for phase 08 (statusline, `sw-*` skill sync and lint) |
| `build_master_film.py` | Kept as a follow-up: multi-chapter master with bumpers and dip-to-black, used by `/fk-concat-fit-narrator --master`. Not ported here |
| `series_manifest.py` | Kept as a follow-up: per-project series manifest; needs a Scenewright API rewrite |
| `sfx_layering.py` | Kept as a follow-up: procedural SFX from prompt keywords, used by `/fk-sound-design` |
| `cancel_video_requests.py`, `update_scene1_video.py`, `upgrade_scene_1.py`, `inspect_processing.py`, `inspect_video_progress.py`, `search_db_ids.py` | Dropped: one-off DB edits and inspections with hard-coded ids |
| `check_op.py`, `check_3_ops.py`, `debug_op_lookup.py`, `inspect_flow_cache.py`, `test_video_gen.py` | Dropped: Flow RPC debugging, against constraint 4 |
| `create_hong_nhat_entities.py`, `create_hong_nhat_scenes.py`, `populate_entities_via_api.py`, `created_*.json` | Dropped: data for one project, which import-flowkit now covers |

## Needs a live run by the user

1. **OmniVoice TTS.** Install Python 3.10 with `omnivoice`, `torch` and
   `torchaudio` (and `faster-whisper` for voice import with `transcribe: true`),
   or set `TTS_PYTHON_BIN`. Then try `POST /tts/templates` and
   `POST /videos/:id/narrate`. Only the command construction and the
   missing-interpreter error were tested.
2. **Suno.** Export `SUNO_API_KEY`, then try `POST /music/generate` with
   `poll: true` and `POST /music/tasks/:id/download`. This spends Suno credits.
3. **YouTube private upload.** Put a Desktop OAuth `client_secrets.json` in
   `~/.scenewright/youtube/channels/<channel>/`, run
   `scenewright youtube-auth <channel>`, then
   `POST /youtube/channels/<channel>/upload` with `privacy_status: private`, a
   title, description, tags and `thumbnail_path`. The phase 07 acceptance
   criterion (a private test video with full metadata) is only met after this
   run.
4. **AI review with a real CLI.** Use `POST /videos/:id/review` on a scene with a
   local clip, once for each provider you plan to use. The sample answers were
   written to match each CLI's documented output format; they were not captured
   from live calls.

## Open questions

- Should `/videos/:id/film` also update `video.status`? It currently records
  only the URL, duration and resolution.
- Should `build_master_film.py` and `sfx_layering.py` be ported in phase 08 or
  in a later phase?
