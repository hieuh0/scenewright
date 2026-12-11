# Scenewright — Generation workflow (agent reference)

This file is for AI agents that change the generation code. It describes the
four core stages as the code actually runs them, where each rule lives, and the
known gaps between the intended workflow and the code. Read it before you change
a pipeline, the click driver or the character driver. It covers only these
stages. The rest of the film pipeline (review, TTS, assembly, publishing) is in
[project-workflow.md](project-workflow.md), and the routes are in
[api-reference-flow.md](api-reference-flow.md).

Checked against the working tree of `develop` on 2026-12-11. Line numbers drift,
so search for the function name if a line does not match.

## 1. The workflow

```mermaid
flowchart TD
  subgraph S1["1. Project"]
    P1["POST /projects<br/>(entities: character, creature, location, prop)"]
    P2["POST /projects/:id/videos<br/>POST /videos/:id/scenes"]
    P3{"Flow project linked?"}
    P4["PUT /projects/:id/flow-project<br/>(made by hand)"]
    P5["POST /projects/:id/flow-project<br/>job kind=flow_project"]
    P1 --> P2 --> P3
    P3 -- "by hand" --> P4
    P3 -- "let the extension make it" --> P5
  end

  subgraph S2["2. Character (character, creature only)"]
    C0["Choose voice<br/>GET /flow-voices, POST .../flow-voices/preview<br/>PATCH /entities/:id {flow_voice, voice_style}"]
    C1{"Portrait source"}
    C1a["portrait_path<br/>(Upload on the character page)"]
    C1b["Entity reference image already in Flow<br/>(Add from project)"]
    C1c["entity.image_prompt<br/>(Describe your character...)"]
    C2{"Body"}
    C2a["body_path → Create body → Upload"]
    C2b["views:[body] + body_prompt → Create body draws it"]
    C2c["no body"]
    C3["Name, personality, voice + performance → Done<br/>job.character_saved → flow_character row"]
    C0 --> C1
    C1 --> C1a & C1b & C1c --> C2
    C2 --> C2a & C2b & C2c --> C3
  end

  subgraph S3["3. Scene images"]
    R0["Reference images for locations and props<br/>POST /projects/:id/reference-images<br/>(location = HORIZONTAL, others = VERTICAL)"]
    I0{"scene.chain_type"}
    I1["ROOT / INSERT, no characters<br/>character_names = location/prop only or empty<br/>driver agent or click"]
    I2["ROOT / INSERT with a Flow character<br/>runs on the click driver (chosen automatically)<br/>character attached as ingredient or @mention"]
    I3["CONTINUATION<br/>edit_image of the parent image, click only<br/>no @mentions"]
    U0["Or upload your own scene image<br/>POST /projects/:id/uploads/file?scene_id="]
    R0 --> I0
    I0 --> I1 & I2 & I3
  end

  subgraph S4["4. Scene videos (click driver only)"]
    V0{"model_label"}
    V1["Veo 3.1 - Lite<br/>duration_s = 8 only<br/>does not keep the character voice"]
    V2["Omni 1.2 Flash<br/>duration_s 3-15<br/>speaks in the character's flow_voice"]
    M0{"mode"}
    M1["first_frame (i2v, Frames)<br/>start = this scene's image"]
    M2["first_last / chain (i2v, Frames)<br/>start = this scene, end = NEXT scene's image<br/>prompt = transition_prompt"]
    M3["reference (r2v, Ingredients)<br/>character_names refs + scene image, at most 7"]
    M4["text (t2v)"]
    MX["@Name in the prompt → typed as a Flow mention<br/>(every mode)"]
    V0 --> V1 & V2 --> M0
    M0 --> M1 & M2 & M3 & M4 --> MX
  end

  S1 --> S2 --> S3 --> S4
  C3 -. "Flow character" .-> I2
  C3 -. "Flow character" .-> MX
  I1 & I2 & I3 & U0 -. "scene image in Flow" .-> M1
  I1 & I2 & I3 & U0 -. "scene image in Flow" .-> M2
```

Every step only queues jobs. The queue coordinator hands them to the extension
one unit at a time, and the extension drives the visible Flow tab. A step never
fails on an unmet prerequisite: the scene or entity comes back in `skipped[]`
with a `reason`.

## 2. Stage by stage

### 2.1 Create the project

| What | Where |
|---|---|
| Project with its entities, then videos and scenes | `apps/server/src/routes/projects.ts:14`, `routes/videos.ts`, `routes/scenes.ts` |
| Link a Flow project made by hand | `PUT /projects/:id/flow-project`, `apps/server/src/routes/flow-pipelines.ts` |
| Let the extension make the Flow project | `queueCreateFlowProject`, `apps/server/src/pipelines/flow-project-pipeline.ts:19`; driver `apps/extension/src/content/project-driver.ts`; result `onFlowProjectCreated` in `apps/server/src/queue/coordinator.ts` |

Rules: a project links to at most one Flow project. `POST` answers 409 when a
link or an open `flow_project` job already exists, and a hand-made link that
appears while the job runs is kept.

### 2.2 Create a character (portrait, body, voice)

Only entities whose `entity_type` is `character` or `creature` become Flow
characters (`CHARACTER_TYPES`, `character-pipeline.ts`). Locations and props keep
a plain reference image.

| Part | Input | Code |
|---|---|---|
| Voice (chosen before the character is made) | `entity.flow_voice`, `entity.voice_style` (Flow's "Customize performance", ≤ 500 chars) | `voice-pipeline.ts` (catalogue and preview), `chooseVoice` in `apps/extension/src/content/character-driver.ts:75` |
| Portrait, first match wins | 1. `portrait_path` upload; 2. the entity's reference image already in Flow; 3. `entity.image_prompt` typed into "Describe your character…" | `queueFlowCharacters`, `character-pipeline.ts:91`; `runCharacterJob`, `character-driver.ts:257` |
| Body | `body_path` (uploaded into the Body slot), or `views: ["body"]` with an optional `body_prompt` (default `characterBodyPrompt(entity)`) | `uploadBody` `character-driver.ts:153`, `makeView` `character-driver.ts:171` |
| Name, personality | `entity.name`, `entity.personality` | `runCharacterJob` |
| Saved | `job.character_saved` writes the `flow_character` row (name, voice, views); an uploaded portrait becomes the entity's dashboard picture | `onCharacterSaved`, `coordinator.ts:1524` |

Invariants:

- One Flow character per entity, and names are unique per project. A second
  request is skipped with a hint to `POST .../flow-characters/discard` first.
- `portrait_path`, `body_path` and `body_prompt` need exactly one entity in
  `entity_ids`. `body_path` and the `body` view exclude each other.
- After the submit intent, a failure moves the draft character to Flow's trash.
  Character jobs are never reconciled or resubmitted.
- Changing the voice of an existing character means discarding it and making it
  again. The voice is read only when the character is made.

### 2.3 Scene images

There are two kinds, both made by `queueSceneImages`
(`apps/server/src/pipelines/image-pipeline.ts:132`):

| Kind | How the code makes it |
|---|---|
| Location without characters | `character_names` lists only locations or props (or nothing). Each name resolves to its reference image by Flow title (`resolveReferences`, `job-factory.ts:154`). Works with the `agent` and the `click` driver. |
| Location with a created character | `character_names` lists the character, or the prompt says `@Name`. Such a scene runs on the `click` driver, which attaches the Flow character (look and voice carry over). When the request leaves `driver` out, the pipeline picks `click` for these scenes, and for scenes whose reference has another shape than the requested orientation (Flow Agent drew a 9:16 scene with a 16:9 reference as 16:9, twice on 11/12; `shapeDiffers`), and `agent` for the rest (`showsFlowCharacter`, `queueSceneImages`). Flow Agent attaches references by image title and cannot attach a Flow character, so an explicit `driver: "agent"` needs the entity's reference image with a title no other entity shares, or the scene is skipped with the reason. With `driver` left out, a scene Flow Agent cannot take for either reason goes to `click`, which attaches Flow characters and picks references by their picture. |
| `CONTINUATION` | Edits the parent's image in Flow (`edit_image`, click only). It needs the parent's image in Flow. After a first edit, Flow shows the parent and its edit as one stack (the grid shows only the selected version), so the driver selects the parent in the stack's History before editing it again (`showVersion`, `flow-page.ts`); regenerating a CONTINUATION scene works. Mentions are typed as plain words on purpose: a mention in an edit redrew the character alone. |
| Uploaded | `POST /projects/:id/uploads/file?scene_id=…` makes the upload the scene image. |

Reference images (`queueReferenceImages`, `image-pipeline.ts:66`) are portrait
(`VERTICAL`) for every entity type except `location`, which is `HORIZONTAL`.
Entities that have a Flow character are skipped unless named in `entity_ids`.

### 2.4 Scene videos (Veo 3.1 - Lite, Omni 1.2 Flash)

`queueSceneVideos`, `apps/server/src/pipelines/video-pipeline.ts:83`. Video jobs
always use the `click` driver.

| | Veo 3.1 - Lite (default) | Omni 1.2 Flash |
|---|---|---|
| `duration_s` | 8 only (no length control in Flow) | 3 to 15 |
| Character voice | Says lines, not in the character's voice; may drift from the look | Speaks each mentioned character in its `flow_voice` |
| Use for | B-roll, action, closed-mouth narration shots | On-screen dialogue (`@Name says: ...`) |

The allowed lengths are in `allowedDurations` (`video-pipeline.ts:61`). The
default model is `VEO_3_1_LITE` (`DEFAULTS`, `services/model-catalog.ts:37`).

| `mode` | Job kind, Flow tab | Start frame | End frame | Prompt |
|---|---|---|---|---|
| `first_frame` (default) | `i2v`, Frames | this scene's image | none | `video_prompt` ?? `prompt` |
| `first_last`, or `chain: true` | `i2v`, Frames | this scene's image | the image of the **next scene in `display_order`**; the last scene of a chain falls back to `first_frame` | `transition_prompt` ?? `video_prompt` ?? `prompt` |
| `reference` | `r2v`, Ingredients | none | none | `video_prompt`; ingredients are the `character_names` references (Flow characters first) plus the scene image, at most 7 |
| `text` | `t2v` | none | none | `video_prompt` |

Mentions: see rules R2 and R3 below. In Frames mode a mention is the only way to
bring a character in, because Frames has no ingredient button (`attachInputs`,
`click-driver.ts:92`).

Frames and ingredients are found in Flow's picker by title, and when several share it, by their
picture: an option's thumbnail URL matches the grid tile that carries the media id, up to the
size suffix after "=" (`optionMediaId`, `flow-page.ts`; seen 11/12). So a shared title skips a
scene only for a ref without a media id. Start and end frames from one edit stack work too (G7).

### 2.5 Rules every caller must follow (agents, skills and third-party apps)

These are decided rules, not gaps. The code relies on them; write prompts and
requests that follow them, and keep them when you change the code.

**R1. A scene's end frame is the next scene's start frame.** In `first_last`
(or `chain: true`) the end frame is always the image of the scene right after it
in `display_order`, which is also that scene's start frame, so the clips join
without a cut (`video-pipeline.ts:126`). The last scene of a video has no end
frame and falls back to `first_frame`. To change an end frame, change or
regenerate the next scene's image, then queue the video again; there is no field
for another end image, by design.

**R2. A character is in a video only if the prompt says `@Name`.**
`scene.character_names` does not mention anyone in `first_frame`, `first_last`
or `text`; it is read only in `reference` mode. For every Flow character who
appears in the shot, write `@Name` in the prompt that the mode uses
(`video_prompt`, or `transition_prompt` for `first_last` and `chain`), with the
exact name of the Flow character (`GET /projects/:id/flow-characters`):

```text
Wrong: Mai smiles and says: "Con về rồi."
Right: @Mai smiles and says: "Con về rồi."
```

The click driver types each `@Name` as a Flow mention chip, which attaches the
character's look, and on Omni its voice (`withMentionedCharacters`,
`job-factory.ts:130`; `typePromptWithMentions`, `flow-page.ts`). An `@Name` with
no Flow character of that name stays plain text. Mentions count toward the
7-reference limit. Do not put `@Name` in a `CONTINUATION` scene's image prompt:
edits type names as plain words on purpose.

**R3. Mentions work on both video models; only Omni keeps the voice.** Veo 3.1 -
Lite and Omni 1.2 Flash both take mention chips (seen in the live UI on
2026-12-04). With Veo the mention carries the character's look, but Veo speaks
lines in its own voice and may drift from the look. So: a shot where a character
speaks on screen uses `Omni 1.2 Flash` and `@Name says: "..."`; Veo is for
B-roll, action and closed-mouth shots, with narration added later by TTS. Give
dialogue scenes no `narrator_text`.

## 3. Known gaps between the workflow and the code

Status on 2026-12-11. Each gap names what a fix has to change. Fix the shared
schema first (`packages/shared`), then the server, then the extension, and update
the skill that documents the route (`apps/server/test/skills.test.ts` checks
skills against routes). Third-party apps call the HTTP API directly and never
read the skills, so a gap is fixed only when the API itself behaves correctly.

### G1. Fixed on 2026-12-11: scene images with a Flow character

`POST /videos/:id/scene-images` used to default to `driver: "agent"`, which
cannot attach a Flow character, so a scene with a character made from a
portrait was skipped for API callers that did not send `driver: "click"`. Now
`driver` is optional and chosen per scene (see 2.3), and an explicit `agent`
skip names the fix. Covered by `apps/server/test/flow-characters.test.ts`
("sends scene images that show a Flow character to the click driver"). Keep
this behaviour: third-party apps rely on the default.

### G4. Fixed on 2026-12-11: dialogue queued on Veo

`POST /videos/:id/scene-videos` now answers `warnings` as well as `queued` and
`skipped`. A scene gets one when the model is Veo, the prompt mentions a Flow
character that has a voice, and the prompt holds a spoken line
(`veoDialogueWarning`, `video-pipeline.ts`). The job is still queued: the model
is never switched silently, because Omni costs more credits. Covered by
`flow-characters.test.ts` ("warns when a voiced Flow character speaks in a Veo
video"). The `warnings` field is optional on `QueuedResult` (`job-factory.ts`);
other pipelines can use it for the same kind of advice.

### G5. The 7-reference limit is Omni's, but it is applied to Veo too

`MAX_VIDEO_REFERENCES = 7` (`video-pipeline.ts:45`) comes from Omni Flash and is
applied to every model. Veo's limit in Flow's Ingredients mode has not been
checked in the live UI. Before changing it, record the real limit from a live
run in `plans/reports/`.

### G6. Fixed on 2026-12-11: hand-overs that waited forever, and re-edits of a hidden source

- A Flow Agent batch's download (`batch.download`) now carries `flow_project_url`. Before, the
  background's watchdog skipped it (no URL) and a hand-over that missed the tab's load-complete
  waited for the server's 900 s stall limit (live: 15 min). `WorkTracker.deliver` also remembers a
  load-complete or content-ready that lands during an attempt and tries again (`work-tracker.test.ts`).
- Every time the background waits for a tab or takes a recovery step it sends `work.waiting` with the
  reason; the server logs it and puts it in the jobs' `progress_message`, so a stalled hand-over is never
  silent again (`work-tracker.test.ts`, `queue-coordinator.test.ts`).
- An `edit_image` whose source is an older version of an edit stack selects it first (`showVersion`),
  so a CONTINUATION scene can be regenerated (`click-driver.test.ts`).

### G7. Fixed on 2026-12-11: start and end frames from one edit stack

Flow lists an edit stack once, as the version its History selects, in the grid and in the frame
picker, so a scene and its CONTINUATION were never both in the picker and the server skipped such
a `first_last`/chain video. Seen live 11/12: a frame attached to Start stays in the composer while
the page visits a detail page and returns. So `attachInputs` (`click-driver.ts`) attaches the start
(its version selected first, as before), then selects the end's version with `showVersion` and
attaches it; each frame is picked by its picture. The server no longer skips the pair. Test:
`click-driver.test.ts` ("runs a scene into its CONTINUATION"); live: Veo 3.1 - Lite, 8 s, first
frame = the parent's image, last frame = the continuation's framing. The same applies to Omni 1.2
Flash (frames work the same; not run live for this case).
Ingredients (`reference`) also select a hidden version before attaching it (same loop in
`attachInputs`; test "attaches a stack-hidden scene image as an ingredient"; live: Omni 8 s,
SUCCEEDED, the clip is a new shot of the same characters rather than the scene image).

G2 (end frame) and G3 (mentions) from the first review were decided as rules R1
and R2 above, not code changes. Callers outside this repository get the same
rules in [ai-api-guide.md](ai-api-guide.md).

## 4. Before you call a change done

- Narrow tests first: `pnpm --filter @scenewright/server test` (pipelines:
  `apps/server/test/flow-pipelines.test.ts`, `flow-characters.test.ts`), and
  `pnpm --filter @scenewright/extension test` for drivers.
- A change to an extension driver needs a live run on Flow, with its log saved
  to `plans/reports/`.
- Update this file when a gap is closed or a rule above changes.
