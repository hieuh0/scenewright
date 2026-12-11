import { z } from 'zod';
import { IdSchema } from './common.js';
import { ProviderJobKindSchema, type Orientation } from './enums.js';
import { ProviderJobSchema } from './provider-job.js';
import { FlowVoiceInfoSchema, VOICE_PREVIEW_BASE64_MAX, VOICE_PREVIEW_TEXT_MAX } from './flow-voice.js';

/**
 * Job protocol between the Scenewright server and the browser extension.
 *
 * The server owns the queue; the extension only drives the visible Flow UI.
 * One unit of work drives the Flow tab at a time: a single `click` job, one
 * Flow Agent batch, or one collect pass. Every generation click is preceded by
 * a recorded submit intent that the server must approve, so a job whose
 * outcome is unknown is reconciled against Flow instead of being submitted again.
 *
 * Steps for a click job: prepare (settings, attachments, prompt) -> submit
 * (intent, real click, acceptance) -> status (watch the new result card) ->
 * download (Flow menu + chrome.downloads) -> complete | fail.
 *
 * A `handoff` click job stops right after Flow accepted it, so up to
 * `max_in_flight` submitted jobs render in Flow at once. A collect pass
 * (`jobs.collect`) then scans the grid once, matches new results to the
 * waiting jobs by prompt and downloads the finished ones.
 */

export const FlowAspectSchema = z.enum(['9:16', '16:9']);
export type FlowAspect = z.infer<typeof FlowAspectSchema>;

export function aspectForOrientation(orientation: Orientation): FlowAspect {
  return orientation === 'VERTICAL' ? '9:16' : '16:9';
}

/** How strictly a Flow Agent batch is checked after it finishes. */
export const VerificationModeSchema = z.enum(['text', 'text+vision', 'off']);
export type VerificationMode = z.infer<typeof VerificationModeSchema>;

/** Video composer modes. `first_frame` and `first_last` use Flow's Frames mode. */
export const VideoModeSchema = z.enum(['first_frame', 'first_last', 'reference', 'text']);
export type VideoMode = z.infer<typeof VideoModeSchema>;

export const VideoResolutionSchema = z.enum(['360p', '720p']);
export type VideoResolution = z.infer<typeof VideoResolutionSchema>;

/** Flow UI languages with a label set in the extension. */
export const UiLanguageSchema = z.enum(['en']);
export type UiLanguage = z.infer<typeof UiLanguageSchema>;

/** A Flow warning that pauses the whole queue until the user resumes it. */
export const RestrictionKindSchema = z.enum(['unusual_activity', 'captcha', 'extension_warning', 'agent_error']);
export type RestrictionKind = z.infer<typeof RestrictionKindSchema>;

export const JobErrorCodeSchema = z.enum([
  'PREPARE_FAILED',
  'WRONG_PROJECT',
  'ASSET_NOT_FOUND',
  'NOT_ACCEPTED',
  'DEBUGGER_CANCELED',
  'DEBUGGER_FAILED',
  'CREDIT_CEILING',
  /** Flow says the account is out of credits; nothing was submitted. */
  'OUT_OF_CREDITS',
  'CREDIT_COST_UNKNOWN',
  'FLOW_REJECTED',
  'UNSAFE_GENERATION',
  'MINOR_INPUT_IMAGE',
  'TIMEOUT',
  'DOWNLOAD_FAILED',
  'VALIDATION_FAILED',
  'RECONCILE_NOT_FOUND',
  'VERIFICATION_FAILED',
  'UNSUPPORTED',
  'CANCELLED',
]);
export type JobErrorCode = z.infer<typeof JobErrorCodeSchema>;

/** Runtime settings of the queue, persisted on the server. */
export const QueueConfigSchema = z.object({
  /** Pause between two units of work (two submits when pipelining), picked uniformly in [min, max]. */
  min_delay_s: z.number().min(0).max(3600),
  max_delay_s: z.number().min(0).max(3600),
  /** Highest credit cost one generation may have; checked before every submit. */
  max_credits_per_job: z.number().int().min(0),
  /**
   * Highest total credit cost of one Flow Agent batch (cost per image times its
   * prompts), and of all click jobs rendering in Flow at once.
   */
  max_credits_per_batch: z.number().int().min(0),
  /**
   * Cost per generation by Flow model label, used when Flow does not display a
   * cost next to the composer. An unknown cost blocks the submit.
   */
  credit_cost_estimates: z.record(z.string().min(1), z.number().int().min(0)),
  /** Flow Agent batch size; the 03/12 survey verified 10. */
  batch_size: z.number().int().min(1).max(10),
  verification: VerificationModeSchema,
  /** Longest wait for Flow Agent to finish a batch. */
  agent_timeout_s: z.number().int().min(30).max(3600),
  /** Longest wait for one click job's result card. */
  job_timeout_s: z.number().int().min(30).max(3600),
  /**
   * Most submitted `image`, `i2v`, `r2v` and `t2v` click jobs rendering in Flow
   * at once. Clicks stay one at a time with the pause between submits. 1 is the
   * behaviour before pipelining: one job holds the tab from its click until its
   * download.
   */
  max_in_flight: z.number().int().min(1).max(4),
  lease_ttl_s: z.number().int().min(30).max(3600),
  ui_language: UiLanguageSchema,
  /** Absolute directories the extension may report downloaded files from. */
  download_roots: z.array(z.string().min(1)).max(10),
});
export type QueueConfig = z.infer<typeof QueueConfigSchema>;

export const QueueConfigUpdateSchema = QueueConfigSchema.partial()
  .strict()
  .refine(
    (value) =>
      value.min_delay_s === undefined || value.max_delay_s === undefined || value.min_delay_s <= value.max_delay_s,
    { message: 'min_delay_s must not exceed max_delay_s', path: ['min_delay_s'] },
  );
export type QueueConfigUpdate = z.infer<typeof QueueConfigUpdateSchema>;

/** Persisted pause. Only an explicit user resume (API or CLI) clears it. */
export const QueuePauseSchema = z.object({
  paused: z.boolean(),
  reason: z.union([RestrictionKindSchema, z.literal('user')]).nullable(),
  detail: z.string().nullable(),
  job_id: z.string().nullable(),
  batch_id: z.string().nullable(),
  at: z.string().nullable(),
});
export type QueuePause = z.infer<typeof QueuePauseSchema>;

/** `GET /queue`: the pause, config, extension link, active work and job counts. */
export const QueueStatusSchema = z.object({
  pause: QueuePauseSchema,
  config: QueueConfigSchema,
  extension_connected: z.boolean(),
  /**
   * A second extension tried to connect while `connected_id` holds the queue
   * and was refused. Non-null while it keeps retrying: turn one of them off.
   */
  extension_conflict: z.object({ connected_id: z.string(), refused_id: z.string(), at: z.string() }).nullable(),
  active: z.object({ kind: z.enum(['job', 'batch', 'collect']), id: z.string(), reconcile: z.boolean() }).nullable(),
  next_dispatch_at: z.string().nullable(),
  /** Submitted click jobs Flow is rendering, waiting for a collect pass; `percent` is the last one Flow showed. */
  in_flight: z.array(
    z.object({ job_id: z.string(), submitted_at: z.string(), percent: z.number().int().min(0).max(100).nullable() }),
  ),
  /** Job count per provider-job status; absent statuses mean zero. */
  counts: z.record(z.string(), z.number()),
});
export type QueueStatus = z.infer<typeof QueueStatusSchema>;

export const QueuePauseRequestSchema = z.strictObject({
  detail: z.string().max(2000).optional(),
});

/** Resume must be explicit; the body proves a person asked for it. */
export const QueueResumeRequestSchema = z.strictObject({
  confirm: z.literal(true),
});

/** A Flow project asset as the UI shows it: Flow's title plus its media UUID. */
export const FlowAssetRefSchema = z.object({
  /** Entity or scene name this asset stands for (used in Flow Agent messages). */
  name: z.string(),
  title: z.string().min(1),
  media_id: z.string().nullable(),
  /** A Flow character (picked from the picker's Characters tab by its name) rather than an image. */
  character: z.boolean().optional(),
});
export type FlowAssetRef = z.infer<typeof FlowAssetRefSchema>;

export const FLOW_MEDIA_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const FlowMediaIdSchema = z.string().regex(FLOW_MEDIA_ID, 'expected a Flow media UUID');

export const FLOW_PROJECT_URL = /^https:\/\/flow\.google\.com\/project\/[0-9a-f-]{36}$/;
export const FlowProjectUrlSchema = z.string().regex(FLOW_PROJECT_URL, 'expected https://flow.google.com/project/<uuid>');
/** Where a `flow_project` job starts: Flow's home page, since its project does not exist yet. */
export const FLOW_HOME_URL = 'https://flow.google.com/';

export const VideoSettingsSchema = z.object({
  mode: VideoModeSchema,
  duration_s: z.number().int().min(1).max(30),
  resolution: VideoResolutionSchema,
  start: FlowAssetRefSchema.nullable(),
  end: FlowAssetRefSchema.nullable(),
});
export type VideoSettings = z.infer<typeof VideoSettingsSchema>;

/** Everything the extension needs to run one `click` job in the Flow UI. */
/** Extra pictures a character job can make on Flow's character page. */
export const CharacterViewSchema = z.enum(['portrait', 'body']);
export type CharacterView = z.infer<typeof CharacterViewSchema>;

/** A local file the server serves to the extension while its job runs. */
export const ServedFileSchema = z.object({ file_url: z.string().url(), file_name: z.string().min(1), mime: z.string().min(1) });
export type ServedFile = z.infer<typeof ServedFileSchema>;

export const ClickJobSpecSchema = z.object({
  job_id: IdSchema,
  kind: ProviderJobKindSchema,
  /** The project to work in; Flow's home page for a `flow_project` job. */
  flow_project_url: z.union([FlowProjectUrlSchema, z.literal(FLOW_HOME_URL)]),
  ui_language: UiLanguageSchema,
  prompt: z.string(),
  aspect: FlowAspectSchema,
  model_label: z.string().nullable(),
  /** Models to use instead, in order, when Flow does not offer `model_label`. */
  model_fallbacks: z.array(z.string().min(1).max(200)).max(5).optional(),
  /** Reference images attached as ingredients (ROOT scenes, Omni reference mode). */
  ingredients: z.array(FlowAssetRefSchema).max(10),
  /** Image to edit (CONTINUATION scenes). */
  source: FlowAssetRefSchema.nullable(),
  video: VideoSettingsSchema.nullable(),
  /** Local file for an upload job, served by the server to the extension. */
  upload: ServedFileSchema.nullable(),
  /** A `character` job: the Flow character to make from `source` (the entity's reference image). */
  character: z
    .object({
      name: z.string().min(1).max(100),
      personality: z.string().max(1000).nullable(),
      voice: z.string().min(1).max(40).nullable(),
      voice_style: z.string().max(500).nullable(),
      /** Instead of making one, move this Flow character (listed under `name`) to Flow's trash. */
      discard_id: FlowMediaIdSchema.nullable().optional(),
      /** Extra pictures to make on the character page before Done, in order (Flow's "Portrait" and "Create body"). */
      views: z.array(CharacterViewSchema).max(2).optional(),
      /** What "Create body" is asked for: the body and outfit to draw. */
      body_prompt: z.string().max(4000).nullable().optional(),
      /** Without `source`: the look Flow draws the character from ("Describe your character…"). */
      describe: z.string().max(8000).nullable().optional(),
      /** A picture uploaded straight into the new character's Portrait slot (the character page's Upload). */
      portrait_file: ServedFileSchema.nullable().optional(),
      /** A picture uploaded into the Body slot ("Create body", then Upload) instead of drawing one. */
      body_file: ServedFileSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  /** A `flow_project` job: make a new Flow project and give it this title. */
  flow_project: z.object({ title: z.string().min(1).max(200) }).nullable().optional(),
  /**
   * A `voice` job: read the Voices tab of the composer's picker and, with
   * `preview`, have Flow speak `text` in that voice and send the audio back.
   */
  voice: z
    .object({
      preview: z
        .object({
          name: z.string().min(1).max(60),
          text: z.string().min(1).max(VOICE_PREVIEW_TEXT_MAX),
          style: z.string().max(500).nullable(),
        })
        .nullable(),
    })
    .nullable()
    .optional(),
  /**
   * Stop right after Flow accepted the submit (`job.submitted`); a later
   * collect pass finds and downloads the result. Absent means false.
   */
  handoff: z.boolean().optional(),
  timeout_s: z.number().int().positive(),
}).refine((spec) => (spec.flow_project_url === FLOW_HOME_URL) === (spec.kind === 'flow_project'), {
  message: 'only a flow_project job starts on Flow\'s home page, and it always does',
  path: ['flow_project_url'],
});
export type ClickJobSpec = z.infer<typeof ClickJobSpecSchema>;

export const AgentBatchItemSpecSchema = z.object({
  key: z.string().regex(/^P\d+$/),
  job_id: IdSchema,
  prompt: z.string().min(1),
  reference_titles: z.array(z.string().min(1)),
});
export type AgentBatchItemSpec = z.infer<typeof AgentBatchItemSpecSchema>;

/** One Flow Agent message covering up to `batch_size` image jobs. */
export const AgentBatchSpecSchema = z.object({
  batch_id: IdSchema,
  flow_project_url: FlowProjectUrlSchema,
  ui_language: UiLanguageSchema,
  message: z.string().min(1),
  aspect: FlowAspectSchema,
  items: z.array(AgentBatchItemSpecSchema).min(1).max(10),
  /** Flow characters the message mentions as `@<name>`: typed as Flow mentions. */
  characters: z.array(z.string().min(1)).max(50).optional(),
  timeout_s: z.number().int().positive(),
});
export type AgentBatchSpec = z.infer<typeof AgentBatchSpecSchema>;

/** What the extension read about one Flow result (card plus its /edit/<uuid> page). */
export const ObservedMediaSchema = z.object({
  media_id: FlowMediaIdSchema,
  title: z.string().nullable(),
  /** The prompt shown on the detail page, or null when none was recognised. */
  prompt: z.string().nullable(),
  ingredient_count: z.number().int().min(0).nullable(),
  width: z.number().int().min(0).nullable(),
  height: z.number().int().min(0).nullable(),
  status: z.enum(['ready', 'failed']),
  /** Flow's failure text for a failed result (for example a policy message). */
  failure_text: z.string().nullable(),
});
export type ObservedMedia = z.infer<typeof ObservedMediaSchema>;

const JobRef = { job_id: IdSchema };
const BatchRef = { batch_id: IdSchema };
const KnownMediaIds = z.array(FlowMediaIdSchema).max(500);
/** Names a collect pass in link upkeep messages; absent or null for other work. */
const CollectRef = { collect_id: z.string().nullable().optional() };

/** One submitted job a collect pass looks for. */
export const CollectItemSchema = z.object({
  job_id: IdSchema,
  kind: ProviderJobKindSchema,
  prompt: z.string(),
  /** Flow characters the prompt mentions: Flow may show a mention as the bare name. */
  characters: z.array(z.string().min(1)).max(50),
  /** Results that were in the grid before this job was submitted: never its result. */
  known_media_ids: KnownMediaIds,
});
export type CollectItem = z.infer<typeof CollectItemSchema>;

/** One pass over the project grid for the submitted jobs that are still rendering. */
export const CollectSpecSchema = z.object({
  collect_id: IdSchema,
  flow_project_url: FlowProjectUrlSchema,
  ui_language: UiLanguageSchema,
  /** Longest time the pass may take; it reports what it has when this runs out. */
  budget_s: z.number().int().positive(),
  items: z.array(CollectItemSchema).min(1).max(10),
  /**
   * Results an earlier pass opened that belong to none of these jobs (not opened again), and
   * media ids other jobs of the project already have (never given to one of these jobs).
   */
  skip_ids: KnownMediaIds,
});
export type CollectSpec = z.infer<typeof CollectSpecSchema>;
/**
 * Set on a refusal of a duplicate intent: an earlier run of the same unit
 * already recorded its intent and submitted, and that run is still the one
 * at work. The unit stays active, so the extension keeps it (and its
 * heartbeats); only the duplicate run stops.
 */
const Duplicate = { duplicate: z.literal(true).optional() };

/** Messages from the server to the extension. */
export const ServerMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('welcome'), worker_id: z.string(), pause: QueuePauseSchema }),
  z.object({ type: z.literal('job.assign'), job: ClickJobSpecSchema }),
  /** Outcome unknown after a disconnect: find the result in Flow, never submit again. */
  z.object({ type: z.literal('job.reconcile'), job: ClickJobSpecSchema, known_media_ids: KnownMediaIds }),
  z.object({ type: z.literal('job.submit_decision'), ...JobRef, allowed: z.boolean(), reason: z.string().nullable(), ...Duplicate }),
  z.object({ type: z.literal('batch.assign'), batch: AgentBatchSpecSchema }),
  /** A batch message was (maybe) sent before a disconnect: observe, never send again. */
  z.object({ type: z.literal('batch.reconcile'), batch: AgentBatchSpecSchema, known_media_ids: KnownMediaIds }),
  z.object({ type: z.literal('batch.send_decision'), ...BatchRef, allowed: z.boolean(), reason: z.string().nullable(), ...Duplicate }),
  z.object({
    type: z.literal('batch.download'),
    ...BatchRef,
    /** The batch's Flow project: the background finds (and if need be reloads) its tab by it. */
    flow_project_url: FlowProjectUrlSchema,
    items: z.array(z.object({ job_id: IdSchema, media_id: FlowMediaIdSchema, kind: ProviderJobKindSchema })),
  }),
  z.object({ type: z.literal('queue.paused'), pause: QueuePauseSchema }),
  z.object({ type: z.literal('queue.resumed') }),
  /** A newer build of the extension is on disk and the queue is idle: reload it and its Flow tabs. */
  z.object({ type: z.literal('extension.reload'), build: z.string().max(40) }),
  /** Look once for the results of submitted jobs and download the finished ones; never submits. */
  z.object({ type: z.literal('jobs.collect'), collect: CollectSpecSchema }),
  /** Stop the named work now (for example after a user cancel). */
  z.object({ type: z.literal('abort'), job_id: z.string().nullable(), batch_id: z.string().nullable(), ...CollectRef, reason: z.string() }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

/** Messages from the extension to the server. */
export const ExtensionMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), extension_version: z.string().max(40), flow_tab_url: z.string().max(2000).nullable() }),
  /**
   * Sent while the extension holds no work. It carries nothing: the traffic
   * keeps Chrome from stopping the idle service worker, which would drop the link.
   */
  z.object({ type: z.literal('keepalive') }),
  /** Extends the lease of the work in flight. */
  z.object({ type: z.literal('heartbeat'), job_id: z.string().nullable(), batch_id: z.string().nullable(), ...CollectRef }),
  /**
   * The Flow tab running the named work was closed, reloaded, navigated
   * away, replaced by Chrome or discarded, so its run is gone. The server gives the unit back: work without a
   * recorded intent returns to the queue, work with one is only reconciled.
   */
  /**
   * The background holds work that no Flow tab has taken yet, and why (no tab for the project, the tab
   * still loading, no content script, a recovery step). Diagnostics only: it changes nothing on the server.
   */
  z.object({
    type: z.literal('work.waiting'),
    job_id: z.string().nullable(),
    batch_id: z.string().nullable(),
    ...CollectRef,
    reason: z.string().max(300),
  }),
  z.object({
    type: z.literal('work.lost'),
    job_id: z.string().nullable(),
    batch_id: z.string().nullable(),
    ...CollectRef,
    reason: z.enum(['tab_closed', 'tab_reloaded', 'tab_navigated_away', 'tab_replaced', 'tab_discarded']),
  }),
  /**
   * Sent after prepare, right before the real click. The server records the
   * intent and checks the credit ceiling; the click happens only if allowed.
   */
  z.object({
    type: z.literal('job.submit_intent'),
    ...JobRef,
    visible_cost: z.number().int().min(0).nullable(),
    model_label: z.string().max(200).nullable(),
    known_media_ids: KnownMediaIds,
  }),
  /** `accepted`: Flow cleared the prompt box after the click. */
  z.object({ type: z.literal('job.submitted'), ...JobRef, accepted: z.boolean() }),
  /** `collect_id`: sent by a collect pass, so a stale pass cannot speak for a newer one (also on job.downloaded and job.failed). */
  z.object({ type: z.literal('job.status'), ...JobRef, ...CollectRef, percent: z.number().int().min(0).max(100).nullable() }),
  /** The result was saved by Chrome; `file_path` is the absolute path Chrome reports. */
  z.object({
    type: z.literal('job.downloaded'),
    ...JobRef,
    ...CollectRef,
    media: ObservedMediaSchema,
    file_path: z.string().min(1).max(4096),
  }),
  /** A character job saved its Flow character (`flow_character_id` from its page URL). */
  z.object({
    type: z.literal('job.character_saved'),
    ...JobRef,
    flow_character_id: FlowMediaIdSchema,
    name: z.string().min(1).max(100),
    voice: z.string().max(40).nullable(),
    /** The extra pictures Flow made on the character page. */
    views: z.array(CharacterViewSchema).max(2).optional(),
  }),
  /** A flow_project job made a Flow project (`flow_project_id` from its URL) and titled it. */
  z.object({ type: z.literal('job.flow_project_created'), ...JobRef, flow_project_id: FlowMediaIdSchema, title: z.string().min(1).max(200) }),
  /**
   * A voice job read Flow's voices; with a preview, `audio_base64` is the WAV
   * Flow played for the job's line.
   */
  z.object({
    type: z.literal('job.voice_result'),
    ...JobRef,
    voices: z.array(FlowVoiceInfoSchema).min(1).max(200),
    preview: z.object({ mime: z.string().min(1).max(60), audio_base64: z.string().min(1).max(VOICE_PREVIEW_BASE64_MAX) }).nullable(),
  }),
  /** A character job moved the named Flow character to Flow's trash. */
  z.object({ type: z.literal('job.character_discarded'), ...JobRef, flow_character_id: FlowMediaIdSchema }),
  /** An upload finished; the new asset is in the Flow project. */
  z.object({ type: z.literal('job.uploaded'), ...JobRef, media: ObservedMediaSchema }),
  z.object({ type: z.literal('job.failed'), ...JobRef, ...CollectRef, code: JobErrorCodeSchema, message: z.string().max(4000), failure_text: z.string().max(4000).nullable() }),
  z.object({
    type: z.literal('batch.send_intent'),
    ...BatchRef,
    visible_cost: z.number().int().min(0).nullable(),
    known_media_ids: KnownMediaIds,
  }),
  z.object({ type: z.literal('batch.sent'), ...BatchRef, accepted: z.boolean() }),
  z.object({
    type: z.literal('batch.observed'),
    ...BatchRef,
    items: z.array(ObservedMediaSchema).max(100),
    agent_reply: z.string().max(20_000),
    timed_out: z.boolean(),
  }),
  z.object({ type: z.literal('batch.done'), ...BatchRef }),
  z.object({ type: z.literal('batch.failed'), ...BatchRef, code: JobErrorCodeSchema, message: z.string().max(4000) }),
  /**
   * A collect pass ended. Each job it found was reported on its own
   * (`job.downloaded` or `job.failed`). `matched_ids`: results it took for a
   * job; `unmatched_ids`: results it opened that belong to no waiting job.
   * `complete`: it looked at every result it could have opened (no error, time
   * left); only then is a missing job taken as timed out. `error`: why the pass
   * stopped early, if it did.
   */
  z.object({
    type: z.literal('collect.done'),
    collect_id: IdSchema,
    matched_ids: KnownMediaIds,
    unmatched_ids: KnownMediaIds,
    complete: z.boolean().optional(),
    error: z.string().max(2000).nullable().optional(),
  }),
  /** Flow showed "unusual activity", a captcha or an extension warning. */
  z.object({
    type: z.literal('warning'),
    kind: RestrictionKindSchema,
    text: z.string().max(4000),
    job_id: z.string().nullable(),
    batch_id: z.string().nullable(),
  }),
]);
export type ExtensionMessage = z.infer<typeof ExtensionMessageSchema>;

/** Queue row as the API returns it: the provider job plus queue bookkeeping. */
export const QueueJobSchema = ProviderJobSchema.extend({
  project_id: z.string().nullable(),
  request_id: z.string().nullable(),
  batch_id: z.string().nullable(),
  retry_of: z.string().nullable(),
  max_credits: z.number().int().nullable(),
  submit_intent_at: z.string().nullable(),
  known_media_ids: z.array(z.string()).nullable(),
  media_id: z.string().nullable(),
  flow_title: z.string().nullable(),
  output_path: z.string().nullable(),
  error_code: JobErrorCodeSchema.nullable(),
});
export type QueueJob = z.infer<typeof QueueJobSchema>;

export const JobListQuerySchema = z.strictObject({
  status: z.string().optional(),
  project_id: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
