# Flow voice list and preview

Status: done (live run passed 10/12/2026 14:19)

## Outcome

A caller can list Flow's character voices with their descriptions, to pick
one that suits a character, and can listen to a voice: Flow's stock sample at
once, or Flow speaking a line the caller writes (Vietnamese included).

## Evidence (live Flow, 10/12/2026)

- The composer's ingredient picker has a **Voices** tab. Each option reads
  `voice_selection <Name> <Gender, trait, pitch>`; 30 voices, the same names as
  `FLOW_VOICES`. The list is virtualised: about 15 options render at a time.
- The detail pane (`flow-voice-preview-pane`) has a `Sample dialogue` textarea
  (120 chars), a `Customize performance` textarea and a `Play preview` button.
- With an empty sample, Preview plays
  `https://www.gstatic.com/aitestkitchen/voices/samples/<Name>.wav` (public).
- With a typed sample, Flow calls its TTS RPC (reCAPTCHA-backed) and plays the
  result through the pane's `<audio>` as a `blob:` URL. The page can fetch it:
  a 3.6 s line was 174 808 bytes of `audio/wav`.
- Nothing is saved to the project and no character draft is made.

## Design

- One job kind `voice` (click driver, needs a linked Flow project). The
  extension opens the picker's Voices tab, reads every voice and, when the job
  asks for a preview, picks the voice, types the line (and style), mutes and
  presses Preview, then sends the WAV back as base64 in `job.voice_result`.
  No submit intent: a preview costs no credits and repeating one is harmless.
- The server keeps the last catalog read from Flow in `app_state`
  (`flow_voices`); before any read it serves the built-in list (names plus the
  descriptions seen above). Preview audio is cached on disk under
  `<home>/voice-previews/` by voice, line and style.
- Migration 007 widens the `provider_job.kind` CHECK with `voice`.

## API

- `GET /flow-voices` — voices with gender, description, `sample_url`
  (Flow's stock sample), source (`flow` | `builtin`) and when it was read.
- `POST /projects/:id/flow-voices/refresh` — queue a `voice` job that re-reads
  the list from Flow.
- `POST /projects/:id/flow-voices/preview` `{ voice, text, style? }` — return
  the cached preview, or queue a `voice` job (202) that also refreshes the list.
- `GET /flow-voices/previews/:key` — stream a cached preview WAV.

## Non-goals

- Dashboard UI for the list and preview (offer as follow-up).
- Loosening `flow_voice` validation to voices outside `FLOW_VOICES`.

## Acceptance

- Server tests: list fallback, refresh job + result stores catalog, preview job
  writes and serves the WAV, cache hit returns 200 without a job, bad voice 400.
- Extension typecheck and unit tests pass; migration test passes.
- Docs (`api-reference.md`, `.vi.md`, `skills/reference/api.md`) describe the
  endpoints.
- Live run once the server and extension are reloaded (needs the user).

## Decisions during delivery

- Page code may not call `fetch` (constraint scanner). The user chose a narrow
  exemption: `src/content/blob-reader.ts` alone may `fetch`, and it refuses any
  URL that is not `blob:https://flow.google.com/…`. Scanner tests cover fetch
  elsewhere, XMLHttpRequest and an aliased fetch in that file.
- Voice options are told apart by their `voice_selection` icon text and the
  tab's `aria-selected`, so the previous tab's options are never read as voices.

## Live run (10/12/2026, project "Upload Image Test")

- Database backed up to `~/.scenewright/backups/scenewright-before-007-261210-1416.db`
  (integrity ok, 180 jobs); migration 007 applied, the 180 jobs kept.
- First preview failed: pressing a Voices option adds the voice to the prompt
  and closes the picker. The driver now searches for the name (the first
  match becomes the active option, class `asset-item-active`) and steps with
  ArrowDown in the search box; it never presses an option.
- Second preview (Kore, "Xin chào, tôi là Lan.") succeeded: 103 768-byte WAV,
  mono 24 kHz, 2.16 s, served by `GET /flow-voices/previews/<key>`; the same
  request then answered 200 from the cache. The list read from Flow has the
  same 30 voices and descriptions as the built-in one (Flow sorts Puck before
  Pulcherrima).
