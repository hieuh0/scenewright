---
name: sw-change-provider
description: View or switch which AI CLI (claude, agy, codex, or manual) with which model and effort runs each role (video_review, seo_writer); use when changing who reviews videos or writes SEO drafts.
---

# sw-change-provider — View & Switch the CLI for a Role

View or change which reviewer or writer (`manual`, `claude`, `agy`, `codex`) — and
which model and reasoning effort — runs each AI role. Two roles exist:

| Role | Label | Used by |
|------|-------|---------|
| `video_review` | Video Review | Vision analysis of contact sheets in `/sw-review-video` (`POST /videos/<VID>/review`, `POST /scenes/<SID>/review`) |
| `seo_writer` | SEO Writer | Writes YouTube titles, description copy, hashtags and tags in `/sw-youtube-seo` (`POST /videos/<VID>/seo` without a draft) |

- `manual` = the agent itself (whoever runs the skills) or the user: no CLI, no
  model, no effort. For `video_review` the flow becomes contact sheets → hand
  scoring with your own vision → submit (`POST /videos/<VID>/review-sheets`, then
  `POST /videos/<VID>/review-submit`; see `/sw-review-video`). For `seo_writer`
  you write the draft yourself and pass it in the request.
- `claude` / `agy` / `codex` = AI CLIs the server shells out to.

These are not media generators: images and videos always come from Flow (see
`/sw-provider`).

Usage:
- `/sw-change-provider` — show current status
- `/sw-change-provider list` — show current status
- `/sw-change-provider set <manual|claude|agy|codex> [--role video_review|seo_writer]` — switch the provider (default role: both)
- `/sw-change-provider set <provider> --model <id>` — switch provider and model (CLIs only)
- `/sw-change-provider set <provider> --effort <level>` — switch provider and effort (CLIs only)
  (for `agy`, model and effort are mutually exclusive — see Step 2)

The Scenewright dashboard app (`apps/dashboard`) may offer the same controls; this
skill uses the API directly.

---

## Step 1: Show Current Status

```bash
curl -s http://127.0.0.1:8787/cli-providers/roles | python3 -m json.tool
```

The response carries `roles` (what each role runs on), `known_roles` (labels and
descriptions), and `providers` (per-CLI `binary`, `installed`, and the `efforts`
ladder that CLI accepts).

Display two tables — first the roles:

| Role | Provider | Model | Effort |
|------|----------|-------|--------|
| Video Review | agy | gemini-3.8-flash-low | default |
| SEO Writer | claude | default | high |

`null` model or effort means "whatever that CLI defaults to" — render it as
`default`, not as an empty cell.

Then the providers:

| Provider | Binary | Installed | Efforts |
|----------|--------|-----------|---------|
| manual | — (the agent or user) | Always | — |
| claude | `claude` | Yes | low, medium, high, xhigh, max |
| agy | `agy` | Yes | low, medium, high |
| codex | `codex` | No | low, medium, high, xhigh, max |

- `Installed` reflects whether the binary is found on PATH (`manual` needs none).

## Step 2: Quick Select (Interactive)

If nothing was given as an argument, use `AskUserQuestion` to let the user pick
the role and the provider — only offer providers where `installed: true`. For any
provider with `installed: false`, list it as unavailable with "install `<binary>`
first" instead of offering it.

To offer models, list them for the chosen provider:

```bash
curl -s http://127.0.0.1:8787/cli-providers/agy/models | python3 -m json.tool
# re-read the list now instead of the cached one (at most once per 30 s per CLI)
curl -s -X POST http://127.0.0.1:8787/cli-providers/agy/models/refresh | python3 -m json.tool
```

(Replace `agy` with `claude` or `codex`.)

- An **empty** `models` array is a normal answer, not an error — the binary is
  missing or the listing call failed. Fall back to the provider's default.
- For **agy** the list is the whole truth: the API rejects a model outside it
  with a 400, rather than letting agy reject it several seconds into the next
  review. For `claude` and `codex` an unlisted slug is a legitimate escape
  hatch — claude takes aliases like `sonnet` and full model names, codex takes
  slugs newer than its on-disk cache — so those are not checked.
- Offer only efforts from that provider's `efforts` array. **agy has no `xhigh`
  or `max`** and the API rejects them with a 400.
- **agy's model slugs name their own effort** (`gemini-3.8-flash-low`), so
  `--model` and `--effort` together are rejected. Ask for a model **or** an
  effort, not both; the API answers 400 for the pair.
- `manual` takes no model and no effort; sending either is a 400.

## Step 3: Change It

Per role:

```bash
curl -s -X PATCH http://127.0.0.1:8787/cli-providers/roles \
  -H 'Content-Type: application/json' \
  -d '{"roles": {"video_review": {"provider": "claude", "model": "sonnet", "effort": "high"}}}'
```

Both roles at once:

```bash
curl -s -X PATCH http://127.0.0.1:8787/cli-providers/roles \
  -H 'Content-Type: application/json' \
  -d '{"roles": {"video_review": {"provider": "manual"}, "seo_writer": {"provider": "codex", "effort": "medium"}}}'
```

- `model` and `effort` are optional and nullable; omit or send `null` for the
  CLI's own default. A role you leave out keeps its current setting.
- When you switch a role to a different CLI, clear its model (send `null`): a
  model slug means nothing to a different CLI, and agy would reject `sonnet`
  outright.
- For `agy`, send a model **or** an effort, never both — `{"provider": "agy",
  "model": "gemini-3.8-flash-low"}` is right, adding `"effort": "low"` is a 400.
- Returns `{"roles": {...}}` with the saved settings.
- `400` on an unknown role or provider, a binary missing from PATH, a model agy
  does not list, or an effort the provider does not have. The `error` string says
  which.

## Step 4: Verify

```bash
curl -s http://127.0.0.1:8787/cli-providers/roles | python3 -m json.tool
```

Confirm `roles.video_review` / `roles.seo_writer` match what you set. Changes take
effect immediately — no server restart, and the next review or SEO call uses them.

---

## Notes

- `claude` = Claude Code CLI · `agy` = Google Antigravity CLI ·
  `codex` = OpenAI Codex CLI · `manual` = no CLI, the agent or user does the work
- **`codex` needs two things beyond the binary**: a one-time `codex login`
  (interactive sign-in in a terminal), and credits on its OpenAI workspace. With
  no balance every call fails with `ERROR: Your workspace is out of credits`.
  `installed: true` only means the binary is on PATH.
- `agy` is never run with `--dangerously-skip-permissions`. It reads contact
  sheets with its own file-reading tool because the prompt tells it to, which
  needs no elevated permission. If a review ever comes back saying tools were
  "auto-denied headlessly", that steering was lost — do not add the flag, fix
  the prompt.
- `codex` runs `--sandbox read-only`. `-i` hands it the image bytes directly,
  so it needs no shell and no writable filesystem.
- A CLI failure during a review or SEO call answers 502 with the CLI's message;
  switch the role to another installed CLI or to `manual`.
- The settings are stored in the Scenewright database; change them only through
  this API.
