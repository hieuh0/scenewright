# Scenewright HTTP API: guide for AI agents

Load this file into any AI tool or app that drives Scenewright through its HTTP
API (a third-party app, a ChatGPT or Gemini agent, an automation script). It is
self-contained: it does not assume the tool has read the `skills/` folder or the
source code. It covers the four core stages: project, characters, scene images,
and scene videos. Full route details are in [api-reference.md](api-reference.md)
and [api-reference-flow.md](api-reference-flow.md).

Last checked against the server code on 2026-12-11 (driver fallback, waiting reasons and the chain limit added the same day).

## 1. How the API behaves

- Base URL: `http://127.0.0.1:8787`. JSON in, JSON out, with
  `Content-Type: application/json`. No token: the server only listens on
  loopback. Do not send an `Origin` header from a server-side tool.
- Bodies are strict: an unknown field is rejected with `400`. Send only the
  fields listed here or in the API reference.
- Generation is **asynchronous**. A generation route answers `202` with
  `{ "queued": QueueJob[], "skipped": [{ "id", "reason" }] }` (some routes answer
  one `QueueJob`). Nothing is generated inside the HTTP call: a Chrome extension
  later drives the visible Google Flow tab, one job at a time, with pauses of
  20 to 45 seconds between submits.
- **Always read `skipped`, and `warnings` when present.** A route never fails because a prerequisite is
  missing. It skips that scene or entity and says why in `reason`. Fix the cause
  the reason names, then call the route again; already finished items are
  skipped as done, so repeating a call is safe. `warnings` lists items that
  were queued but will probably not come out as intended (for example a Veo
  video whose character speaks); tell the user, or cancel the job
  (`POST /jobs/:id/cancel`) before it runs and queue it again correctly.
- Follow a job with `GET /jobs/:id` until `status` is `SUCCEEDED`, `FAILED` or
  `CANCELLED`, or list them with `GET /jobs?project_id=<PID>`. Poll every 15 to
  30 seconds. A video can take several minutes.
- Before you start, check `GET /queue`: `extension_connected` must be `true` and
  `pause.paused` must be `false`. If the queue is paused (captcha, "unusual
  activity"), stop and tell the user. Only a human may resume it
  (`POST /queue/resume` with `{"confirm": true}`).
- **Never retry on your own.** Every submit spends Flow credits. When a job
  fails, report `error_code` and `error_message` to the user. Retry
  (`POST /jobs/:id/retry`) only when the user asks.

## 2. The workflow

```text
1. Project      POST /projects (with entities)  →  POST /projects/:id/videos
                →  POST /videos/:id/scenes  →  link a Flow project
2. Characters   choose a voice  →  POST /projects/:id/flow-characters
                (portrait, body, name, personality, voice)
3. Scene images POST /projects/:id/reference-images (locations, props)
                →  POST /videos/:id/scene-images
4. Scene videos POST /videos/:id/scene-videos  (Veo 3.1 - Lite or Omni 1.2 Flash)
```

Each stage needs the results of the one before. Wait until its jobs succeed
before you start the next stage.

### 2.1 Project

```bash
curl -s -X POST http://127.0.0.1:8787/projects -H 'Content-Type: application/json' -d '{
  "name": "Grandma'\''s kitchen",
  "story": "Mai visits her grandfather on a rainy afternoon.",
  "language": "vi",
  "entities": [
    { "name": "Mai", "entity_type": "character", "description": "Girl, 8, short black hair, yellow raincoat", "personality": "Curious", "flow_voice": "Kore" },
    { "name": "Grandpa", "entity_type": "character", "description": "Man, 75, round glasses, brown cardigan" },
    { "name": "Old kitchen", "entity_type": "location", "description": "Small tiled kitchen, wooden table, rain on the window" }
  ]
}'
```

- `entity_type`: `character` or `creature` for those who act and speak (they get
  a Flow character); `location` or `visual_asset` (for props/objects; they get a
  reference image). The server builds each entity's `image_prompt` from its
  `description` and the project's visual style.
- Then `POST /projects/<PID>/videos` with `{"title": "...", "orientation": "VERTICAL"}`
  (or `HORIZONTAL`), and one `POST /videos/<VID>/scenes` per shot, in order (see 2.5).
- Link a Flow project, once per project: either the user makes one on
  flow.google.com and you send `PUT /projects/<PID>/flow-project` with
  `{"flow_project_id": "<uuid from the URL>"}`, or you queue
  `POST /projects/<PID>/flow-project` with `{}` and the extension makes and links
  it. Check with `GET /projects/<PID>/flow-project`.

### 2.2 Characters: portrait, body, voice

1. **Voice first.** The voice is set when the character is made and cannot be
   changed later without making the character again. List voices with
   `GET /flow-voices`. Optionally hear a line with
   `POST /projects/<PID>/flow-voices/preview`
   `{"voice": "Kore", "text": "Ông ơi, con về rồi!"}`. Save the choice with
   `PATCH /entities/<EID>` `{"flow_voice": "Kore", "voice_style": "Bright, quick, a little out of breath"}`.
2. **Make the character:** `POST /projects/<PID>/flow-characters`.

| You have | Body |
|---|---|
| Nothing: let Flow draw from the description | `{"entity_ids": ["<EID>"]}` |
| Nothing, and a full-body view too | `{"entity_ids": ["<EID>"], "views": ["body"]}` |
| A portrait picture | first `POST /projects/<PID>/files?file_name=mai-face.png` with the image as raw body (`Content-Type: image/png`); it answers `{"path"}`. Then `{"entity_ids": ["<EID>"], "portrait_path": "<path>"}` |
| A portrait and a body picture | same, plus `"body_path": "<path>"` |
| A portrait, and Flow draws the body from your text | `"portrait_path": "<path>", "views": ["body"], "body_prompt": "Full body of Mai, yellow raincoat, red boots, plain background"` |

Rules: `portrait_path`, `body_path` and `body_prompt` need exactly one entity in
`entity_ids`. `body_path` and `views: ["body"]` exclude each other. An entity
that already has a Flow character is skipped; to replace it, call
`POST /projects/<PID>/flow-characters/discard` with its `flow_character_id` and
`name` (from `GET /projects/<PID>/flow-characters`), then make it again.
Character names must be unique in the project.

The result is in `GET /projects/<PID>/flow-characters`. Use each `name` exactly
as listed there when you write `@Name` mentions.

### 2.3 Scene images

1. Reference images for places and props:
   `POST /projects/<PID>/reference-images` with `{}`. Characters that have a Flow
   character are skipped: they need no reference image.
2. Scene images: `POST /videos/<VID>/scene-images` with
   `{"orientation": "VERTICAL"}`. **Leave `driver` out.** The server picks per
   scene: a scene that shows a Flow character goes to the `click` driver, which
   attaches the character. So does a scene whose reference image has another
   shape than the image asked for (a landscape location in a vertical scene):
   Flow Agent draws such a scene in the reference's shape. Other scenes go to
   Flow Agent in batches.

| Scene | What to send in the scene |
|---|---|
| A place with no character | `character_names` lists only the location and props, for example `["Old kitchen"]`, or is empty |
| A place with a character | `character_names` lists the character and the place, for example `["Mai", "Old kitchen"]`; writing `@Mai` in `image_prompt` also works |
| The same shot a moment later | `chain_type: "CONTINUATION"` with `parent_scene_id`; the parent's image is edited. Generate the parent first. Do not use `@Name` in this scene's `image_prompt` |
| Your own picture | `POST /projects/<PID>/uploads/file?scene_id=<SID>` with the image as raw body |

If you send `"driver": "agent"` yourself, a scene with a Flow character that has
no reference image is skipped with
`"<Name>" is a Flow character with no reference image; Flow Agent cannot attach a Flow character, use driver "click"`.

### 2.4 Scene videos

`POST /videos/<VID>/scene-videos`:

```json
{ "orientation": "VERTICAL", "model_label": "Omni 1.2 Flash", "duration_s": 8, "mode": "first_frame" }
```

| | `Veo 3.1 - Lite` (the default) | `Omni 1.2 Flash` |
|---|---|---|
| `duration_s` | 8 only, anything else is `400` | any whole number from 3 to 15 |
| `@Name` mention | Accepted: keeps the character's look, but may drift | Accepted: keeps the look |
| Character's voice | Not kept: it speaks lines in its own voice | Kept: speaks in the character's `flow_voice` |
| Use for | B-roll, action, back to camera, closed mouths | Any shot where a character speaks on screen |

| `mode` | Start image | End image | Prompt used |
|---|---|---|---|
| `first_frame` (default) | this scene's image | none | `video_prompt` (else `prompt`) |
| `first_last`, or `"chain": true` | this scene's image | the next scene's image (rule R1) | `transition_prompt` (else `video_prompt`) |
| `reference` | none | none | `video_prompt`; the characters in `character_names` plus the scene image, at most 7 |
| `text` | none | none | `video_prompt` |

If you queue on-screen dialogue on Veo, the answer's `warnings` says so: cancel
those jobs and queue them again with `Omni 1.2 Flash`.

`first_frame` and `first_last` need the scene images (and, for `first_last`, the
next scene's image) to be finished first.

### 2.5 Writing scenes

```json
{
  "prompt": "Mai runs into the kitchen and hugs Grandpa",
  "image_prompt": "Medium shot, @Mai in a wet yellow raincoat hugging @Grandpa by the wooden table, rain on the window",
  "video_prompt": "@Mai hugs @Grandpa and says: \"Ông ơi, con về rồi!\" @Grandpa laughs softly.",
  "transition_prompt": "@Mai lets go and turns toward the window as the rain slows",
  "character_names": ["Mai", "Grandpa", "Old kitchen"],
  "chain_type": "ROOT"
}
```

Leave `narrator_text` empty on scenes where a character speaks on screen. Use it
for narration on B-roll and closed-mouth shots; that audio is added after the
video and cannot match a moving mouth.

## 3. Rules you must follow

**R1. A scene's end image is the next scene's start image.** In `first_last` or
`chain`, the end frame is always the image of the scene right after it in
`display_order`. The clips then join without a jump. The last scene of a video
has no end image. To change a scene's end image, change or regenerate the next
scene's image, then queue the video again. There is no field for any other end
image.

**R2. A character is in a video only if the prompt says `@Name`.**
`character_names` does not bring a character into `first_frame`, `first_last`
or `text` videos. For every Flow character who appears in the shot, write
`@Name` in the prompt that the mode uses (`video_prompt`, or
`transition_prompt` for `first_last` and `chain`), with the exact name from
`GET /projects/<PID>/flow-characters`.

```text
Wrong: Mai smiles and says: "Con về rồi."
Right: @Mai smiles and says: "Con về rồi."
```

An `@Name` that matches no Flow character stays plain text. Each mention counts
toward the limit of 7 references.

**R3. Mentions work on both video models; only Omni keeps the voice.** When a
character speaks on screen, use `"model_label": "Omni 1.2 Flash"` and write the
line as `@Name says: "..."`. Use `Veo 3.1 - Lite` for shots without on-screen
speech; write `closed mouth, no one speaking` when a face is visible.

**R4. Shared titles are handled; one case is not.** Flow titles images itself
and repeats titles (a redone image keeps its prompt's title). Images Scenewright
recorded are picked in Flow by their picture, so a shared title does not block
them. An image without a media id that shares a title is skipped until the user
renames one in Flow and records it with `PATCH /flow-assets/<ASSET_ID>`
`{"title": "..."}`.

**A scene can run into its `CONTINUATION`** with `first_last` (or `chain`), on Veo
3.1 - Lite and Omni 1.2 Flash alike. The continuation's image is an edit of its
parent's, and Flow keeps an image and its edits as one stack that its picker lists
once, as one version. The extension attaches the start frame, then selects the end
image's version in the stack and attaches it; an attached frame stays meanwhile
(verified live 11/12 with Veo 3.1 - Lite: the clip's first frame is the parent's image,
its last frame the continuation's framing). `first_frame` remains the simple choice
when a scene should not move into the next one.

`"mode": "reference"` (Ingredients) also accepts a scene image that is a hidden
version of a stack: the driver selects it before attaching it. It is not a way to
join two scenes: Omni gets the characters, the references and the scene image as
ingredients and draws a new shot from them (live 11/12: same characters and sides,
but a wider side angle and a greener, less stylized background than the scene image).
Use `first_last` to join scenes.

**R5. Nothing retries by itself, and neither do you.** Report failures to the
user and wait for their decision.

## 4. What the server and extension do for you

**The driver for scene images.** Leave `driver` out of
`POST /videos/<VID>/scene-images`. Flow Agent is only a speed-up (one message for
up to 10 images); the server sends a scene to the `click` driver whenever Flow
Agent would get it wrong or cannot do it:

| The scene | Why Flow Agent cannot | Driver chosen |
|---|---|---|
| Shows a Flow character (`character_names` or `@Name`) | Flow Agent cannot attach a Flow character | `click` |
| Has a reference image of another shape (a landscape location in a `VERTICAL` scene) | Flow Agent draws the scene in the reference's shape (seen twice, 11/12) | `click` |
| Has a reference whose Flow title another entity's reference shares | Flow Agent picks references by title only | `click`, which picks the reference by its picture |
| None of these | | `agent` |

If you send `"driver": "agent"` yourself, those scenes are skipped with the reason
instead. The only reference that still needs a unique title is the one used to make a
Flow character from an existing image ("Add from project" on Flow's character page).

**Why a job is waiting.** Work goes to the extension, which hands it to the Flow
project's tab. When no tab can take it yet, the extension says why, and the server
shows it on the job: `GET /jobs/<ID>` gives `progress_message` =
`waiting for the Flow tab: <reason>` (the server log has the same line, "extension is
waiting for a Flow tab").

| `<reason>` starts with | Meaning | What happens next |
|---|---|---|
| `no Flow tab shows <url>` | No Chrome tab is open on the project | Waits for one; the user opens the project URL from `GET /projects/<PID>/flow-project` |
| `tab N is loading, not complete` | The tab is still loading | Taken over as soon as it finishes |
| `tab N has no Scenewright content script` | The tab was open before the extension (re)loaded | The extension reloads it once |
| `no tab took the work for 45 s; reloading tab N` | The watchdog's recovery, up to two reloads | Automatic |
| `no tab took the work after 2 reloads; opening a fresh tab` | Last automatic step | Automatic |
| `recovery exhausted` | Even a fresh tab did not take it | Tell the user to reload the Flow project tab |

These messages change nothing by themselves. A unit that makes no progress is given
back by the server after its timeout plus 5 minutes, as before.

## 5. Checklist before each call

- [ ] `GET /queue` shows the extension connected and the queue not paused.
- [ ] The project has a linked Flow project.
- [ ] Every character who appears has a Flow character, or the scene uses only
      places and props that have reference images.
- [ ] Scene images: `driver` left out.
- [ ] Videos: `duration_s` is 8 for Veo, 3 to 15 for Omni; Omni for on-screen dialogue.
- [ ] Every character in a video prompt is written as `@Name` with its exact Flow name.
- [ ] After each call, `skipped` and `warnings` were read and every reason was handled or reported.
