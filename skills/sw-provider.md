---
name: sw-provider
description: Choose the generation driver (Flow Agent or one real click per job) and tune the queue (batch_size, verification, delays, credit ceiling and cost estimates); use before a large generation run or when jobs fail on credits or verification.
---

# sw-provider — Generation driver: choose how Flow is operated

Scenewright has one media backend: Google Flow, operated through its **visible web
UI** by the Scenewright browser extension, like a person would. It never calls
Flow's hidden endpoints, and nothing is generated inside an HTTP call: pipelines
queue jobs (HTTP 202 `{queued, skipped}`), and the extension makes one click at a
time in the open Flow project tab, with a random gap between submits. Up to 4
image or video click jobs of one project render in Flow at once (`max_in_flight`);
uploads, characters, edits and Flow Agent batches run alone.

What you choose is the **driver** (how the extension operates Flow for a job) and
the **queue settings** (how fast, how strictly checked, how expensive).

Not available in Scenewright: alternative media backends, external workers, or
third-party gateways that pool and switch between several accounts. Scenewright
works with the one Google account the user signed into Flow, in their own
browser. Rotating accounts to get around Flow's limits or warnings breaks that
rule and the service's terms, so a pooled-account gateway is out of scope by
design. Audio (TTS, music) is produced by local and post-production endpoints,
not by Flow.

## The two drivers

| Driver | What happens in Flow | Use it for |
|--------|----------------------|------------|
| `agent` (default for images) | One Flow Agent message per batch of up to `batch_size` images (one real Enter press). Afterwards every result is verified; missing or mismatched images are re-made automatically as `click` jobs | Reference images, scene images, thumbnails in bulk |
| `click` | The extension fills the composer and makes one real click on Generate per job | Redoing a single image, tight control over one result, and everything below |

The server always forces `click` for:
- **CONTINUATION** edits (the parent scene's image is edited in Flow),
- **uploads** (`POST /projects/<PID>/uploads`, Flow's upload control),
- **all videos** (Flow Agent is verified for images only). Video skills accept
  `--driver`, but only `click` is valid.

Skills that take the flag: `/sw-gen-refs`, `/sw-gen-images`, `/sw-thumbnail`
(`--driver agent|click`), `/sw-gen-videos`, `/sw-gen-chain-videos` (`--driver click`
only). The flag becomes the `driver` field of the pipeline body, for example:

```bash
curl -s -X POST http://127.0.0.1:8787/videos/<VID>/scene-images \
  -H 'Content-Type: application/json' \
  -d '{"orientation": "VERTICAL", "driver": "click", "scene_ids": ["<SID>"], "force": true}'
```

A person can also re-run one failed job with a chosen driver:

```bash
curl -s -X POST http://127.0.0.1:8787/jobs/<JOB_ID>/retry \
  -H 'Content-Type: application/json' -d '{"driver": "click"}'
```

(`"agent"` is accepted for image jobs only; video and upload jobs always retry as
`click`.)

## Check status

```bash
curl -s http://127.0.0.1:8787/queue
# {"pause": {"paused": false, ...}, "config": {...}, "extension_connected": true,
#  "active": null, "next_dispatch_at": null, "counts": {"QUEUED": 0, ...}}
```

Generation only runs while `extension_connected` is `true`, `pause.paused` is
`false`, the project is linked to a Flow project
(`GET /projects/<PID>/flow-project`) and that Flow project tab is open.

To check that the extension can see every control it needs in the Flow tab
(no clicks are made):

```bash
curl -s -X POST http://127.0.0.1:8787/selfcheck \
  -H 'Content-Type: application/json' -d '{"project_id": "<PID>"}'
curl -s http://127.0.0.1:8787/selfcheck
```

## Queue configuration

```bash
curl -s http://127.0.0.1:8787/queue/config
```

| Setting | Default | Meaning |
|---------|---------|---------|
| `batch_size` | 10 | Images per Flow Agent message (1-10; 10 is the verified maximum) |
| `verification` | `text` | How a Flow Agent batch is checked: `text` (prompts and titles), `text+vision` (also looks at the images), `off` |
| `min_delay_s` / `max_delay_s` | 20 / 45 | Random pause between two units of work |
| `max_credits_per_job` | 50 | Credit ceiling, checked before every submit (`CREDIT_CEILING` above it) |
| `max_credits_per_batch` | 500 | Credit ceiling for one Flow Agent batch |
| `max_in_flight` | 4 | Image and video click jobs of one project that may render in Flow at once |
| `credit_cost_estimates` | `{}` | Cost per generation by Flow model label, used when Flow shows no cost next to the composer |
| `agent_timeout_s` | 600 | Longest wait for one Flow Agent batch |
| `job_timeout_s` | 600 | Longest wait for one click job's result |
| `lease_ttl_s` | 300 | How long the extension holds a unit before it is reclaimed |
| `ui_language` | `en` | Flow UI language the extension reads labels in |
| `download_roots` | `~/Downloads` | Folders the extension may report downloaded files from |

Change any subset:

```bash
curl -s -X PATCH http://127.0.0.1:8787/queue/config \
  -H 'Content-Type: application/json' \
  -d '{"batch_size": 5, "verification": "text+vision", "min_delay_s": 25, "max_delay_s": 50}'
```

### Credits

Every submit is checked against `max_credits_per_job`. If Flow does not show a cost
for the selected model, the job needs an estimate or it fails with
`CREDIT_COST_UNKNOWN`. Estimates are keyed by the Flow UI model label:

```bash
curl -s -X PATCH http://127.0.0.1:8787/queue/config \
  -H 'Content-Type: application/json' \
  -d '{"max_credits_per_job": 100, "credit_cost_estimates": {"Veo 3.1 - Lite": 20}}'
```

The numbers are examples: enter the cost the user sees for that model in Flow.

Raising the ceiling spends more credits: that is the user's decision, never
change it on your own. Model choice itself is `/sw-change-model`.

### Keep the pace human

Do not lower `min_delay_s` / `max_delay_s` to speed things up. The gaps keep the
session looking like a person at the keyboard; Flow warnings pause the whole
queue, and only the user can resume it.

## Troubleshooting

| Symptom | Meaning | Fix |
|---|---|---|
| Jobs stay `QUEUED`, `extension_connected: false` | Extension not connected | Open the browser with the extension and the Flow project tab |
| Jobs stay `QUEUED`, `pause.paused: true` | Flow warning paused the queue | User checks the Flow tab, then `scenewright queue resume`; see `/sw-doctor` |
| `WRONG_PROJECT` | The open Flow tab is a different project | Open the linked project (`GET /projects/<PID>/flow-project`) |
| `CREDIT_COST_UNKNOWN` | No cost shown and no estimate | Add `credit_cost_estimates[<model label>]` |
| `CREDIT_CEILING` | Cost above `max_credits_per_job` | User raises the ceiling or picks a cheaper model |
| `VERIFICATION_FAILED` | A Flow Agent result did not match its prompt | Re-made automatically with `click`; if it persists use `--driver click` |
| `ASSET_NOT_FOUND` | Reference title not found or duplicated | Fix titles: `GET /projects/<PID>/flow-assets`, `PATCH /flow-assets/<ASSET_ID>` |
| 409 on `POST /jobs/<JOB_ID>/cancel` | Flow already has the job | It will be reconciled; wait for its result |

For every other `error_code`, send the user to `/sw-doctor`.

## Files are local

Every result is saved as a local file under the project output dir
(`$SCENEWRIGHT_OUTPUT_DIR`, default `~/.scenewright/output/<project-slug>_<id8>/`).
Nothing expires, so nothing needs refreshing.
