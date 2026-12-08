import type { Database } from 'better-sqlite3';
import {
  AgentBatchError,
  FLOW_HOME_URL,
  ExtensionMessageSchema,
  aspectForOrientation,
  composeAgentBatchMessage,
  normalizePrompt,
  verifyAgentBatch,
  type AgentBatchSpec,
  type ClickJobSpec,
  type ExtensionMessage,
  type FlowAssetRef,
  type JobErrorCode,
  type ObservedMedia,
  type QueueConfig,
  type QueueJob,
  type QueuePause,
  type QueueStatus,
  type RestrictionKind,
  type ServerMessage,
  mentionedNames,
} from '@scenewright/shared';
import { deleteFlowCharacter, listFlowCharacters, upsertFlowCharacter } from '../repositories/flow-character-repository.js';
import { projectOutputDir } from '../config/paths.js';
import { readImageInfo } from '../media/image-size.js';
import { expectedVideoSize, validateVideo, type VideoExpectation, type VideoInfo } from '../media/video-check.js';
import { classifyFlowFailure, promptFixGuidance } from '../pipelines/flow-failures.js';
import {
  adoptAgentBatch,
  batchesNeedingReconcile,
  getAgentBatch,
  insertAgentBatch,
  openBatchesWithoutIntent,
  recordBatchSendIntent,
  setAgentBatchStatus,
  type AgentBatch,
} from '../repositories/agent-batch-repository.js';
import { getFlowProjectId, listFlowAssets, setFlowProjectId } from '../repositories/flow-asset-repository.js';
import { getProject } from '../repositories/project-repository.js';
import {
  adoptQueueJob,
  cancelQueueJob,
  claimQueueJob,
  completeQueueJob,
  countJobsByStatus,
  extendJobLease,
  failQueueJob,
  getQueueJob,
  insertQueueJob,
  jobsNeedingReconcile,
  listQueueJobs,
  liveJobsWithoutIntent,
  nextQueuedJob,
  queuedAgentImageJobs,
  recordSubmitIntent,
  releaseForReconcile,
  requeueQueueJob,
  setJobMedia,
  setJobProgress,
} from '../repositories/queue-job-repository.js';
import { clearQueuePause, getQueueConfig, getQueuePause, setQueuePause } from '../repositories/queue-state-repository.js';
import { adoptExternalJob } from './external-jobs.js';
import { parseJobExtra, type JobExtra } from './job-extra.js';
import { applyJobFailure, applyJobSuccess, recordFlaggedAsset } from './job-outcome.js';
import { storeDownloadedFile } from './output-store.js';

/** One live link to the browser extension (a WebSocket in production). */
export interface ExtensionConnection {
  readonly id: string;
  send(message: ServerMessage): void;
  close(reason: string): void;
}

/** Optional AI check of a downloaded image against its references (`text+vision`). */
export interface VisionVerifier {
  check(input: { job: QueueJob; image_path: string; references: FlowAssetRef[] }): Promise<{ ok: boolean; note: string }>;
}

export interface QueueLogger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export interface QueueCoordinatorOptions {
  /** Media root, normally `outputRoot()` from config; fixed when the coordinator starts. */
  outputRoot: string;
  /** Base URL the extension uses to fetch upload files, e.g. http://127.0.0.1:8787. */
  serverBaseUrl: string;
  random?: () => number;
  now?: () => number;
  validateVideo?: (path: string, expect?: VideoExpectation) => Promise<VideoInfo>;
  vision?: VisionVerifier | null;
  log?: QueueLogger;
  /** Build id of the extension on disk (its dist/build-id.txt), or null when unknown. */
  extensionBuild?: () => string | null;
}

/** At most one reload request per this interval, so a build that never loads cannot loop. */
const RELOAD_INTERVAL_MS = 60_000;

/**
 * `progressLimitMs` is fixed when the unit becomes active, from the same
 * timeout its driver was given: a later config change must not shorten the
 * deadline of a run that is already waiting on Flow.
 */
type ActiveWork =
  | { kind: 'job'; id: string; reconcile: boolean; progressAt: number; progressLimitMs: number }
  | {
      kind: 'batch';
      id: string;
      reconcile: boolean;
      progressAt: number;
      progressLimitMs: number;
      downloads: Set<string>;
      /** Jobs with no result when the batch timed out: Flow Agent may still make them, so they wait for a reconcile pass. */
      deferred: Set<string>;
    };

const SILENT: QueueLogger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const VIDEO_KINDS = new Set(['i2v', 'r2v', 't2v']);
const WATCHDOG_MS = 30_000;
/**
 * Slack on top of the driver's own timeout before a unit that only
 * heartbeats is treated as stalled. A live driver reports progress well
 * within its timeout (status every 15 s while waiting, one message per
 * download), so only a run that died in a tab the extension still holds
 * (for example a reload that left no content script) reaches it.
 */
const PROGRESS_MARGIN_MS = 5 * 60 * 1000;

/** How long a unit may go without a progress message: its driver timeout plus a margin. */
const progressLimitMs = (timeoutS: number): number => timeoutS * 1000 + PROGRESS_MARGIN_MS;

class JobFailure extends Error {
  constructor(
    readonly code: JobErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The server side of the extension queue. It hands out one unit of work at a
 * time (a click job or a Flow Agent batch), records every submit intent before
 * the extension clicks, reconciles unknown outcomes instead of resubmitting,
 * spaces work out with a random delay, checks the credit ceiling, and pauses
 * the whole queue on any Flow warning until the user resumes it.
 */
export class QueueCoordinator {
  private conn: ExtensionConnection | null = null;
  private ready = false;
  /** Build id the connected extension reported in its hello. */
  private runningBuild: string | null = null;
  private reloadRequestedAt = Number.NEGATIVE_INFINITY;
  private active: ActiveWork | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly watchdog: NodeJS.Timeout;
  private nextAllowedAt = 0;
  private closed = false;
  private chain: Promise<void> = Promise.resolve();
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly checkVideo: (path: string, expect?: VideoExpectation) => Promise<VideoInfo>;
  private readonly log: QueueLogger;

  constructor(
    private readonly db: Database,
    private readonly options: QueueCoordinatorOptions,
  ) {
    this.random = options.random ?? Math.random;
    this.now = options.now ?? Date.now;
    this.checkVideo = options.validateVideo ?? validateVideo;
    this.log = options.log ?? SILENT;
    this.watchdog = setInterval(() => void this.enqueue(() => this.checkLease()), WATCHDOG_MS);
    this.watchdog.unref();
  }

  // ---------------------------------------------------------------- connection

  /** A new extension link. A previous link is closed and its work released. */
  connect(conn: ExtensionConnection): void {
    void this.enqueue(() => {
      if (this.conn && this.conn !== conn) {
        // Only the paired extension gets here (the socket route checks its id), so
        // this is the same extension reconnecting, e.g. after a service-worker
        // restart. Close the old link explicitly and release its work first.
        const old = this.conn;
        this.log.warn({ old: old.id, new: conn.id }, 'extension reconnected: closing the previous connection');
        this.dropConnection();
        old.close('replaced by a newer connection from the same extension');
      }
      this.conn = conn;
      this.ready = false;
      this.runningBuild = null;
    });
  }

  disconnect(conn: ExtensionConnection): void {
    void this.enqueue(() => {
      if (this.conn === conn) this.dropConnection();
    });
  }

  /** Handle one raw message from the extension. Messages are processed in order. */
  receive(conn: ExtensionConnection, raw: unknown): Promise<void> {
    return this.enqueue(async () => {
      if (conn !== this.conn) return;
      const parsed = ExtensionMessageSchema.safeParse(raw);
      if (!parsed.success) {
        this.log.warn({ issues: parsed.error.issues.slice(0, 3) }, 'ignored malformed extension message');
        return;
      }
      await this.handle(parsed.data);
    });
  }

  // ---------------------------------------------------------------- user controls

  status(): QueueStatus {
    const active = this.active ? { kind: this.active.kind, id: this.active.id, reconcile: this.active.reconcile } : null;
    return {
      pause: getQueuePause(this.db),
      config: getQueueConfig(this.db),
      extension_connected: this.conn !== null && this.ready,
      active,
      next_dispatch_at: this.nextAllowedAt > this.now() ? new Date(this.nextAllowedAt).toISOString() : null,
      counts: countJobsByStatus(this.db),
    };
  }

  /** User pause: no new work starts; work already in Flow finishes. */
  pauseByUser(detail: string | null): Promise<QueuePause> {
    return this.enqueue(() => {
      const pause = setQueuePause(this.db, { reason: 'user', detail, job_id: null, batch_id: null });
      this.send({ type: 'queue.paused', pause });
      return pause;
    });
  }

  /** The only way out of a pause: an explicit user action (API or CLI). */
  resume(): Promise<QueuePause> {
    return this.enqueue(() => {
      const pause = clearQueuePause(this.db);
      this.send({ type: 'queue.resumed' });
      this.log.info({}, 'queue resumed by the user');
      this.schedule(0);
      return pause;
    });
  }

  cancelJob(id: string): Promise<boolean> {
    return this.enqueue(() => {
      const job = getQueueJob(this.db, id);
      if (!job || !cancelQueueJob(this.db, id)) return false;
      applyJobFailure(this.db, job, parseJobExtra(job.extra), 'Cancelled by the user');
      if (this.active?.kind === 'job' && this.active.id === id) {
        this.send({ type: 'abort', job_id: id, batch_id: null, reason: 'cancelled by the user' });
        this.finishUnit();
      }
      return true;
    });
  }

  /** Wake the dispatcher (new jobs were queued). */
  kick(): void {
    void this.enqueue(() => this.schedule(0));
  }

  close(): void {
    this.closed = true;
    clearInterval(this.watchdog);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ---------------------------------------------------------------- internals

  private enqueue<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.chain.then(task);
    this.chain = run.then(
      () => undefined,
      (error: unknown) => this.log.error({ err: error }, 'queue task failed'),
    );
    return run;
  }

  private send(message: ServerMessage): void {
    if (!this.conn) return;
    try {
      this.conn.send(message);
    } catch (error) {
      this.log.warn({ err: error }, 'could not send to the extension');
    }
  }

  private schedule(ms: number): void {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.enqueue(() => this.dispatch());
    }, Math.max(0, ms));
    this.timer.unref();
  }

  private config(): QueueConfig {
    return getQueueConfig(this.db);
  }

  private pickDelayMs(): number {
    const { min_delay_s: min, max_delay_s: max } = this.config();
    return Math.round((min + this.random() * Math.max(0, max - min)) * 1000);
  }

  /** The unit of work ended (any outcome): wait the configured pause, then continue. */
  private finishUnit(): void {
    this.active = null;
    const delay = this.pickDelayMs();
    this.nextAllowedAt = this.now() + delay;
    this.schedule(delay);
  }

  private dropConnection(): void {
    this.conn = null;
    this.ready = false;
    this.runningBuild = null;
    this.releaseActive('the extension disconnected');
  }

  /**
   * Give back the work in flight. Anything without a recorded submit intent
   * returns to the queue; anything with one waits for reconciliation.
   */
  private releaseActive(why: string): void {
    const active = this.active;
    this.active = null;
    if (!active) return;
    if (active.kind === 'job') {
      if (!requeueQueueJob(this.db, active.id)) releaseForReconcile(this.db, active.id);
      this.log.warn({ job_id: active.id }, `job released: ${why}`);
      return;
    }
    const batch = getAgentBatch(this.db, active.id);
    if (!batch) return;
    if (!batch.send_intent_at) {
      for (const job of listQueueJobs(this.db, { batch_id: batch.id })) requeueQueueJob(this.db, job.id);
      setAgentBatchStatus(this.db, batch.id, 'FAILED', { error_message: `released before send: ${why}` });
    } else {
      adoptAgentBatch(this.db, batch.id, null, 0);
    }
    this.log.warn({ batch_id: batch.id }, `batch released: ${why}`);
  }

  private checkLease(): void {
    const active = this.active;
    if (!active) return;
    if (this.dropIfDeleted()) return;
    const lease =
      active.kind === 'job'
        ? getQueueJob(this.db, active.id)?.lease_expires_at
        : getAgentBatch(this.db, active.id)?.lease_expires_at;
    if (lease && Date.parse(lease) < Date.now()) {
      this.releaseActive('lease expired without a heartbeat');
      this.schedule(0);
      return;
    }
    const limit = active.progressLimitMs;
    if (this.now() - active.progressAt > limit) {
      // Heartbeats alone do not keep a unit: its run is gone. Stop whatever is
      // left of it, then give it back. A recorded intent means reconcile only.
      const why = `no progress for ${Math.round(limit / 1000)}s`;
      this.abortActive(why);
      this.releaseActive(why);
      this.schedule(0);
    }
  }

  /** The active unit moved forward (a driver message for it arrived). */
  private markProgress(): void {
    if (this.active) this.active.progressAt = this.now();
  }

  /**
   * The extension lost the Flow tab running the named unit (closed, reloaded
   * or navigated away), so nothing is running it. Give it back now instead
   * of waiting for a deadline: unstarted work is queued again, work with a
   * recorded intent is reconciled on the next Flow tab and never resubmitted.
   */
  private onWorkLost(message: Extract<ExtensionMessage, { type: 'work.lost' }>): void {
    const active = this.active;
    if (!active) return;
    const named = active.kind === 'job' ? message.job_id : message.batch_id;
    if (named !== active.id) return;
    this.releaseActive(`Flow tab lost (${message.reason.replace(/_/g, ' ')})`);
    this.schedule(0);
  }

  /**
   * The active unit's row is gone (its project was deleted, which cascades).
   * Nothing is left to finish or reconcile: stop the extension and move on.
   * Returns true when it dropped the unit.
   */
  private dropIfDeleted(): boolean {
    const active = this.active;
    if (!active) return false;
    const exists = active.kind === 'job' ? getQueueJob(this.db, active.id) : getAgentBatch(this.db, active.id);
    if (exists) return false;
    this.abortActive('its project was deleted');
    this.log.warn({ kind: active.kind, id: active.id }, 'active work was deleted with its project; moving on');
    this.finishUnit();
    return true;
  }

  /** Abort the active unit in the extension (it must stop touching Flow). */
  private abortActive(reason: string): void {
    const active = this.active;
    if (!active) return;
    this.send({
      type: 'abort',
      job_id: active.kind === 'job' ? active.id : null,
      batch_id: active.kind === 'batch' ? active.id : null,
      reason,
    });
  }

  /** A heartbeat extends the lease only of the unit it names; a stale one is ignored. */
  private extendLeaseFor(ids: { job_id: string | null; batch_id: string | null }): void {
    const active = this.active;
    if (!active) return;
    const named = active.kind === 'job' ? ids.job_id : ids.batch_id;
    if (named === active.id) this.extendLease();
  }

  private extendLease(): void {
    if (!this.active || !this.conn) return;
    const ttl = this.config().lease_ttl_s;
    if (this.active.kind === 'job') extendJobLease(this.db, this.active.id, this.conn.id, ttl);
    else adoptAgentBatch(this.db, this.active.id, this.conn.id, ttl);
  }

  private flowProjectUrl(projectId: string | null): string | null {
    const flowId = projectId ? getFlowProjectId(this.db, projectId) : undefined;
    return flowId ? `https://flow.google.com/project/${flowId}` : null;
  }

  /**
   * Between units, ask an extension running an older build than the one on
   * disk to reload itself (and its Flow tabs), so a rebuilt extension never
   * needs a person at chrome://extensions. Never while a unit is active.
   */
  private reloadIfStale(): boolean {
    const onDisk = this.options.extensionBuild?.() ?? null;
    if (!onDisk || !this.runningBuild || onDisk === this.runningBuild) return false;
    if (this.now() - this.reloadRequestedAt < RELOAD_INTERVAL_MS) return false;
    this.reloadRequestedAt = this.now();
    this.log.info({ running: this.runningBuild, on_disk: onDisk }, 'asking the extension to reload its newer build');
    this.send({ type: 'extension.reload', build: onDisk });
    return true;
  }

  private dispatch(): void {
    this.dropIfDeleted();
    if (!this.conn || !this.ready || this.active || this.closed) return;
    if (this.reloadIfStale()) return;
    if (getQueuePause(this.db).paused) return;
    const wait = this.nextAllowedAt - this.now();
    if (wait > 0) {
      this.schedule(wait);
      return;
    }
    // Orphans from a crash or restart: nothing reached Flow, so queue them again.
    for (const job of liveJobsWithoutIntent(this.db)) requeueQueueJob(this.db, job.id);
    for (const batch of openBatchesWithoutIntent(this.db)) {
      setAgentBatchStatus(this.db, batch.id, 'FAILED', { error_message: 'abandoned before send' });
    }
    // Unknown outcomes come first, and are only ever reconciled.
    const orphanJob = jobsNeedingReconcile(this.db)[0];
    if (orphanJob) {
      this.startReconcileJob(orphanJob);
      return;
    }
    const orphanBatch = batchesNeedingReconcile(this.db)[0];
    if (orphanBatch) {
      this.startReconcileBatch(orphanBatch);
      return;
    }
    const queued = nextQueuedJob(this.db);
    if (!queued) return;
    const adopted = adoptExternalJob(this.db, queued);
    if ('error' in adopted) return this.failUnstarted(queued, 'PREPARE_FAILED', adopted.error);
    const next = adopted.job;
    if (next.driver === 'agent' && next.kind === 'image') this.startBatch(next);
    else this.startJob(next);
  }

  private failUnstarted(job: QueueJob, code: JobErrorCode, message: string): void {
    failQueueJob(this.db, job.id, code, message);
    applyJobFailure(this.db, job, parseJobExtra(job.extra), message);
    this.log.warn({ job_id: job.id, code }, message);
    this.schedule(0);
  }

  private buildClickSpec(job: QueueJob, extra: JobExtra, flowUrl: string): ClickJobSpec {
    const config = this.config();
    return {
      job_id: job.id,
      kind: job.kind,
      flow_project_url: flowUrl,
      ui_language: config.ui_language,
      prompt: job.prompt,
      aspect: aspectForOrientation(job.orientation ?? 'VERTICAL'),
      model_label: extra.model_label,
      ingredients: extra.ingredients,
      source: extra.source,
      video: extra.video,
      upload: extra.upload
        ? {
            file_url: `${this.options.serverBaseUrl}/jobs/${job.id}/upload-file`,
            file_name: extra.upload.file_name,
            mime: extra.upload.mime,
          }
        : null,
      character: extra.character,
      flow_project: extra.flow_project,
      timeout_s: config.job_timeout_s,
    };
  }

  private startJob(job: QueueJob): void {
    const conn = this.conn;
    if (!conn) return;
    const extra = parseJobExtra(job.extra);
    if (!extra) return this.failUnstarted(job, 'PREPARE_FAILED', 'Job settings are malformed');
    // A flow_project job starts from Flow's home page: its project does not exist yet.
    const flowUrl = job.kind === 'flow_project' ? FLOW_HOME_URL : this.flowProjectUrl(job.project_id);
    if (!flowUrl) return this.failUnstarted(job, 'WRONG_PROJECT', 'Link the project to a Flow project first');
    if (!claimQueueJob(this.db, job.id, conn.id, this.config().lease_ttl_s)) return this.schedule(0);
    const spec = this.buildClickSpec(job, extra, flowUrl);
    this.active = { kind: 'job', id: job.id, reconcile: false, progressAt: this.now(), progressLimitMs: progressLimitMs(spec.timeout_s) };
    this.send({ type: 'job.assign', job: spec });
  }

  private startReconcileJob(job: QueueJob): void {
    const conn = this.conn;
    const extra = parseJobExtra(job.extra);
    const flowUrl = job.kind === 'flow_project' ? FLOW_HOME_URL : this.flowProjectUrl(job.project_id);
    if (!conn) return;
    if (!extra || !flowUrl) {
      return this.failUnstarted(job, 'RECONCILE_NOT_FOUND', 'Cannot reconcile: job settings or Flow project missing');
    }
    if (job.kind === 'flow_project') {
      // A new Flow project cannot be matched back to its job: never make a second one.
      return this.failUnstarted(
        job,
        'RECONCILE_NOT_FOUND',
        'The Flow project may have been made before the connection dropped; check Flow\'s home page and link it with PUT /projects/<id>/flow-project, or remove it and queue again',
      );
    }
    if (job.kind === 'character') {
      // A character page cannot be matched back to its job: never start a second one.
      return this.failUnstarted(
        job,
        'RECONCILE_NOT_FOUND',
        'The Flow character may have been started before the connection dropped; check the Characters page in Flow, finish or remove it, then queue it again',
      );
    }
    adoptQueueJob(this.db, job.id, conn.id, this.config().lease_ttl_s);
    const spec = this.buildClickSpec(job, extra, flowUrl);
    this.active = { kind: 'job', id: job.id, reconcile: true, progressAt: this.now(), progressLimitMs: progressLimitMs(spec.timeout_s) };
    this.send({
      type: 'job.reconcile',
      job: spec,
      known_media_ids: job.known_media_ids ?? [],
    });
  }

  private batchSpec(batch: AgentBatch, flowUrl: string): AgentBatchSpec {
    const config = this.config();
    return {
      batch_id: batch.id,
      flow_project_url: flowUrl,
      ui_language: config.ui_language,
      message: batch.message,
      aspect: batch.aspect,
      items: batch.items,
      characters: batch.project_id
        ? mentionedNames(batch.message, listFlowCharacters(this.db, batch.project_id).map((fc) => fc.name))
        : [],
      timeout_s: config.agent_timeout_s,
    };
  }

  private startBatch(first: QueueJob): void {
    const conn = this.conn;
    if (!conn) return;
    const config = this.config();
    const flowUrl = this.flowProjectUrl(first.project_id);
    if (!flowUrl) return this.failUnstarted(first, 'WRONG_PROJECT', 'Link the project to a Flow project first');
    const firstExtra = parseJobExtra(first.extra);
    if (!firstExtra?.model_label) return this.failUnstarted(first, 'PREPARE_FAILED', 'Agent job has no model label');

    // Same project, orientation and model; one job per prompt.
    const prompts = new Set<string>();
    const members: { job: QueueJob; extra: JobExtra }[] = [];
    for (const job of queuedAgentImageJobs(this.db, first, config.batch_size)) {
      const extra = parseJobExtra(job.extra);
      const prompt = normalizePrompt(job.prompt);
      if (!extra || extra.model_label !== firstExtra.model_label || !prompt || prompts.has(prompt)) continue;
      prompts.add(prompt);
      members.push({ job, extra });
      if (members.length === config.batch_size) break;
    }
    const aspect = aspectForOrientation(first.orientation ?? 'VERTICAL');
    let composed;
    try {
      composed = composeAgentBatchMessage({
        aspect,
        model_label: firstExtra.model_label,
        items: members.map(({ job, extra }) => ({ job_id: job.id, prompt: job.prompt, references: extra.ingredients })),
      });
    } catch (error) {
      if (!(error instanceof AgentBatchError)) throw error;
      for (const { job } of members) failQueueJob(this.db, job.id, 'PREPARE_FAILED', error.message);
      this.log.warn({ err: error.message }, 'agent batch could not be composed');
      return this.schedule(0);
    }
    const batch = insertAgentBatch(this.db, {
      project_id: first.project_id,
      message: composed.message,
      items: composed.items,
      aspect,
      worker: conn.id,
      ttlSeconds: config.lease_ttl_s,
    });
    for (const { job } of members) claimQueueJob(this.db, job.id, conn.id, config.lease_ttl_s, batch.id);
    const spec = this.batchSpec(batch, flowUrl);
    this.active = {
      kind: 'batch',
      id: batch.id,
      reconcile: false,
      progressAt: this.now(),
      progressLimitMs: progressLimitMs(spec.timeout_s),
      downloads: new Set(),
      deferred: new Set(),
    };
    this.send({ type: 'batch.assign', batch: spec });
  }

  private startReconcileBatch(batch: AgentBatch): void {
    const conn = this.conn;
    if (!conn) return;
    const flowUrl = this.flowProjectUrl(batch.project_id);
    if (!flowUrl) {
      setAgentBatchStatus(this.db, batch.id, 'FAILED', { error_message: 'Flow project link missing' });
      for (const job of listQueueJobs(this.db, { batch_id: batch.id })) {
        failQueueJob(this.db, job.id, 'RECONCILE_NOT_FOUND', 'Cannot reconcile: Flow project link missing');
      }
      return this.schedule(0);
    }
    adoptAgentBatch(this.db, batch.id, conn.id, this.config().lease_ttl_s);
    for (const job of listQueueJobs(this.db, { batch_id: batch.id })) {
      if (job.status === 'CLAIMED' || job.status === 'RUNNING') adoptQueueJob(this.db, job.id, conn.id, this.config().lease_ttl_s);
    }
    const spec = this.batchSpec(batch, flowUrl);
    this.active = {
      kind: 'batch',
      id: batch.id,
      reconcile: true,
      progressAt: this.now(),
      progressLimitMs: progressLimitMs(spec.timeout_s),
      downloads: new Set(),
      deferred: new Set(),
    };
    this.send({ type: 'batch.reconcile', batch: spec, known_media_ids: batch.known_media_ids ?? [] });
  }

  private activeJob(jobId: string): QueueJob | null {
    if (this.active?.kind !== 'job' || this.active.id !== jobId) return null;
    const job = getQueueJob(this.db, jobId);
    if (!job) this.dropIfDeleted();
    return job ?? null;
  }

  private activeBatch(batchId: string): AgentBatch | null {
    if (this.active?.kind !== 'batch' || this.active.id !== batchId) return null;
    const batch = getAgentBatch(this.db, batchId);
    if (!batch) this.dropIfDeleted();
    return batch ?? null;
  }

  /**
   * Effective credit cost of one generation, or a refusal. For a batch of
   * `count` generations the total must also stay within `totalCeiling`.
   */
  private creditCheck(
    visibleCost: number | null,
    modelLabel: string | null,
    ceiling: number,
    count = 1,
    totalCeiling = Number.POSITIVE_INFINITY,
  ): { ok: true } | { ok: false; code: JobErrorCode; reason: string } {
    const estimate = modelLabel ? this.config().credit_cost_estimates[modelLabel] : undefined;
    const cost = visibleCost ?? estimate ?? null;
    if (cost === null) {
      return {
        ok: false,
        code: 'CREDIT_COST_UNKNOWN',
        reason: `Flow showed no credit cost and no estimate exists for "${modelLabel ?? 'unknown model'}"; set credit_cost_estimates in the queue config`,
      };
    }
    if (cost > ceiling) {
      return { ok: false, code: 'CREDIT_CEILING', reason: `Generation costs ${cost} credits, above the ceiling of ${ceiling}` };
    }
    if (cost * count > totalCeiling) {
      return {
        ok: false,
        code: 'CREDIT_CEILING',
        reason: `The batch of ${count} costs ${cost * count} credits, above the batch ceiling of ${totalCeiling} (max_credits_per_batch)`,
      };
    }
    return { ok: true };
  }

  /** Does this message come from a live run of the active unit (anything but link upkeep and warnings)? */
  private isProgressFor(message: ExtensionMessage): boolean {
    const active = this.active;
    if (!active) return false;
    switch (message.type) {
      case 'hello':
      case 'heartbeat':
      case 'warning':
      case 'work.lost':
        return false;
      case 'batch.send_intent':
      case 'batch.sent':
      case 'batch.observed':
      case 'batch.done':
      case 'batch.failed':
        return active.kind === 'batch' && message.batch_id === active.id;
      default:
        return active.kind === 'job' ? message.job_id === active.id : active.downloads.has(message.job_id);
    }
  }

  private async handle(message: ExtensionMessage): Promise<void> {
    if (this.isProgressFor(message)) this.markProgress();
    switch (message.type) {
      case 'hello':
        this.ready = true;
        this.runningBuild = /\+([0-9a-f]{6,40})$/.exec(message.extension_version)?.[1] ?? null;
        this.send({ type: 'welcome', worker_id: this.conn?.id ?? '', pause: getQueuePause(this.db) });
        this.log.info({ version: message.extension_version }, 'extension connected');
        this.schedule(0);
        return;
      case 'heartbeat':
        this.extendLeaseFor(message);
        return;
      case 'work.lost':
        this.onWorkLost(message);
        return;
      case 'warning':
        this.pauseForWarning(message.kind, message.text, message.job_id, message.batch_id);
        return;
      case 'job.submit_intent':
        return this.onSubmitIntent(message);
      case 'job.submitted': {
        const job = this.activeJob(message.job_id);
        if (!job) return;
        if (message.accepted) {
          setJobProgress(this.db, job.id, 10, 'Flow accepted the job');
          this.extendLease();
        } else {
          this.failJob(job, 'NOT_ACCEPTED', 'Flow did not clear the prompt box after the click; not retried');
          this.finishUnit();
        }
        return;
      }
      case 'job.status': {
        const job = this.activeJob(message.job_id);
        if (!job) return;
        setJobProgress(this.db, job.id, 10 + Math.round((message.percent ?? 0) * 0.8), 'generating in Flow');
        this.extendLease();
        return;
      }
      case 'job.downloaded':
        return this.onDownloaded(message.job_id, message.media, message.file_path);
      case 'job.uploaded':
        return this.onUploaded(message.job_id, message.media);
      case 'job.character_saved':
        return this.onCharacterSaved(message);
      case 'job.flow_project_created':
        return this.onFlowProjectCreated(message);
      case 'job.character_discarded': {
        const job = this.activeJob(message.job_id);
        if (!job || job.kind !== 'character' || !job.project_id) return;
        const result = { flow_character_id: message.flow_character_id, discarded: true };
        if (completeQueueJob(this.db, job.id, { media_id: message.flow_character_id, flow_title: null, output_path: null, result })) {
          deleteFlowCharacter(this.db, job.project_id, message.flow_character_id);
        }
        this.finishUnit();
        return;
      }
      case 'job.failed':
        return this.onJobFailed(message);
      case 'batch.send_intent':
        return this.onBatchSendIntent(message);
      case 'batch.sent': {
        const batch = this.activeBatch(message.batch_id);
        if (!batch) return;
        if (message.accepted) {
          setAgentBatchStatus(this.db, batch.id, 'SENT', { sent: true });
          for (const job of listQueueJobs(this.db, { batch_id: batch.id })) setJobProgress(this.db, job.id, 10, 'sent to Flow Agent');
          this.extendLease();
        } else {
          this.closeBatch(batch, 'FAILED', 'NOT_ACCEPTED', 'Flow Agent did not take the message; not retried');
        }
        return;
      }
      case 'batch.observed':
        return this.onBatchObserved(message);
      case 'batch.done': {
        const batch = this.activeBatch(message.batch_id);
        if (!batch) return;
        this.closeBatch(batch, 'DONE', 'DOWNLOAD_FAILED', 'Generated in Flow but not downloaded; download it from Flow manually');
        return;
      }
      case 'batch.failed': {
        const batch = this.activeBatch(message.batch_id);
        if (!batch) return;
        this.closeBatch(batch, 'FAILED', message.code, message.message);
        return;
      }
    }
  }

  private pauseForWarning(kind: RestrictionKind, text: string, jobId: string | null, batchId: string | null): void {
    const pause = setQueuePause(this.db, { reason: kind, detail: text.slice(0, 2000), job_id: jobId, batch_id: batchId });
    // The warning may come from elsewhere (the self-check): stop the running driver too.
    this.abortActive(`Flow warning (${kind})`);
    this.releaseActive(`Flow warning (${kind})`);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.send({ type: 'queue.paused', pause });
    this.log.warn({ kind, text: text.slice(0, 300) }, 'Flow warning: whole queue paused until the user resumes it');
  }

  /**
   * Refuse the active unit's submit and give the unit back: unstarted work
   * returns to the queue, work with a recorded intent waits for
   * reconciliation. The extension stops on a refusal, so keeping the unit
   * active would stall the queue.
   */
  private refuseActive(reason: string): void {
    this.releaseActive(`submit refused: ${reason}`);
    this.finishUnit();
  }

  private onSubmitIntent(message: Extract<ExtensionMessage, { type: 'job.submit_intent' }>): void {
    const job = this.activeJob(message.job_id);
    const deny = (reason: string) => this.send({ type: 'job.submit_decision', job_id: message.job_id, allowed: false, reason });
    if (!job || !this.conn || this.active?.kind !== 'job' || this.active.reconcile) return deny('not the active job');
    const refuse = (reason: string) => {
      deny(reason);
      this.refuseActive(reason);
    };
    if (getQueuePause(this.db).paused) return refuse('queue is paused');
    // A duplicate request for work already submitted: refuse it, the first submit stands.
    // The job stays active (the first run is still at work), so the extension keeps its heartbeats.
    if (job.submit_intent_at) {
      this.send({ type: 'job.submit_decision', job_id: job.id, allowed: false, reason: 'submit intent already recorded; the first submit stands', duplicate: true });
      return;
    }
    if (job.kind !== 'upload') {
      const extra = parseJobExtra(job.extra);
      const check = this.creditCheck(
        message.visible_cost,
        message.model_label ?? extra?.model_label ?? null,
        job.max_credits ?? this.config().max_credits_per_job,
      );
      if (!check.ok) {
        deny(check.reason);
        this.failJob(job, check.code, check.reason);
        this.finishUnit();
        return;
      }
    }
    if (!recordSubmitIntent(this.db, job.id, this.conn.id, message.known_media_ids)) {
      return refuse('submit intent could not be recorded');
    }
    this.send({ type: 'job.submit_decision', job_id: job.id, allowed: true, reason: null });
  }

  private onBatchSendIntent(message: Extract<ExtensionMessage, { type: 'batch.send_intent' }>): void {
    const batch = this.activeBatch(message.batch_id);
    const deny = (reason: string) => this.send({ type: 'batch.send_decision', batch_id: message.batch_id, allowed: false, reason });
    if (!batch || !this.conn || this.active?.kind !== 'batch' || this.active.reconcile) return deny('not the active batch');
    const refuse = (reason: string) => {
      deny(reason);
      this.refuseActive(reason);
    };
    if (getQueuePause(this.db).paused) return refuse('queue is paused');
    // A duplicate request for a batch already sent: refuse it, the first send stands.
    // The batch stays active (the first run is still at work), so the extension keeps its heartbeats.
    if (batch.send_intent_at) {
      this.send({ type: 'batch.send_decision', batch_id: batch.id, allowed: false, reason: 'send intent already recorded; the first send stands', duplicate: true });
      return;
    }
    const jobs = listQueueJobs(this.db, { batch_id: batch.id });
    const label = parseJobExtra(jobs[0]?.extra)?.model_label ?? null;
    const config = this.config();
    const ceiling = Math.min(...jobs.map((job) => job.max_credits ?? config.max_credits_per_job));
    const check = this.creditCheck(message.visible_cost, label, ceiling, jobs.length, config.max_credits_per_batch);
    if (!check.ok) {
      deny(check.reason);
      this.closeBatch(batch, 'FAILED', check.code, check.reason);
      return;
    }
    if (!recordBatchSendIntent(this.db, batch.id, this.conn.id, message.known_media_ids)) {
      return refuse('send intent could not be recorded');
    }
    this.send({ type: 'batch.send_decision', batch_id: batch.id, allowed: true, reason: null });
  }

  private failJob(job: QueueJob, code: JobErrorCode, message: string): void {
    failQueueJob(this.db, job.id, code, message);
    applyJobFailure(this.db, job, parseJobExtra(job.extra), `${code}: ${message}`);
    this.log.warn({ job_id: job.id, code }, message);
  }

  private onJobFailed(message: Extract<ExtensionMessage, { type: 'job.failed' }>): void {
    const inBatch = this.active?.kind === 'batch' && this.active.downloads.has(message.job_id);
    const job = inBatch ? getQueueJob(this.db, message.job_id) : this.activeJob(message.job_id);
    if (!job) return;
    let code = message.code;
    let text = message.message;
    const safety = classifyFlowFailure(message.failure_text);
    if (safety && (code === 'FLOW_REJECTED' || code === safety)) {
      code = safety;
      const extra = parseJobExtra(job.extra);
      text = `${message.failure_text ?? message.message}. ${promptFixGuidance(safety, extra?.target?.type === 'entity' ? 'entity' : 'scene')}`;
    }
    this.failJob(job, code, text);
    if (this.active?.kind === 'batch') this.active.downloads.delete(job.id);
    else this.finishUnit();
  }

  private async onDownloaded(jobId: string, media: ObservedMedia, filePath: string): Promise<void> {
    const active = this.active;
    const inBatch = active?.kind === 'batch' && active.downloads.has(jobId);
    const job = inBatch ? getQueueJob(this.db, jobId) : this.activeJob(jobId);
    if (!job || !active) return;
    try {
      await this.storeResult(job, media, filePath, inBatch);
    } catch (error) {
      const failure = error instanceof JobFailure ? error : new JobFailure('VALIDATION_FAILED', (error as Error).message);
      this.failJob(job, failure.code, failure.message);
    }
    if (active.kind === 'batch') active.downloads.delete(jobId);
    else if (this.active === active) this.finishUnit();
  }

  private async storeResult(job: QueueJob, media: ObservedMedia, filePath: string, inBatch: boolean): Promise<void> {
    const extra = parseJobExtra(job.extra);
    if (!extra) throw new JobFailure('PREPARE_FAILED', 'Job settings are malformed');
    const project = job.project_id ? getProject(this.db, job.project_id) : undefined;
    if (!project) throw new JobFailure('VALIDATION_FAILED', 'The job has no project to store its output in');
    const config = this.config();
    const isVideo = VIDEO_KINDS.has(job.kind);
    const role = extra.target?.type === 'entity' ? 'ref' : isVideo ? 'video' : 'image';
    const targetId = extra.target?.type === 'entity' ? extra.target.entity_id : extra.target?.type === 'scene' ? extra.target.scene_id : job.id;
    const stored = await storeDownloadedFile({
      sourcePath: filePath,
      downloadRoots: config.download_roots,
      destinationDir: projectOutputDir(project, this.options.outputRoot),
      baseName: `${role}-${targetId.slice(0, 8)}-${media.media_id.slice(0, 8)}`,
    });
    let width: number;
    let height: number;
    if (isVideo) {
      const video = extra.video;
      const size = video ? expectedVideoSize(video.resolution, aspectForOrientation(job.orientation ?? 'VERTICAL')) : null;
      const info = await this.checkVideo(
        stored,
        size && video ? { ...size, duration_s: video.duration_s } : undefined,
      ).catch((error: unknown) => {
        throw new JobFailure('VALIDATION_FAILED', (error as Error).message);
      });
      width = info.width;
      height = info.height;
    } else {
      const info = await readImageInfo(stored).catch((error: unknown) => {
        throw new JobFailure('VALIDATION_FAILED', (error as Error).message);
      });
      width = info.width;
      height = info.height;
      const portrait = height > width;
      if (job.orientation && portrait !== (job.orientation === 'VERTICAL')) {
        recordFlaggedAsset(this.db, project.id, { ...media, local_path: stored, width, height }, 'mismatch', job.id);
        throw new JobFailure('VALIDATION_FAILED', `Image is ${width}x${height}, expected ${job.orientation.toLowerCase()}`);
      }
      if (inBatch && config.verification === 'text+vision') {
        const vision = this.options.vision;
        if (vision) {
          const verdict = await vision.check({ job, image_path: stored, references: extra.ingredients });
          if (!verdict.ok) {
            recordFlaggedAsset(this.db, project.id, { ...media, local_path: stored, width, height }, 'mismatch', job.id);
            this.requeueAsClick(job, `vision check failed: ${verdict.note}`);
            return;
          }
        } else {
          this.log.warn({ job_id: job.id }, 'text+vision requested but no vision verifier is configured; text checks only');
        }
      }
    }
    const produced = { media_id: media.media_id, title: media.title, local_path: stored, width, height };
    if (!completeQueueJob(this.db, job.id, { ...produced, flow_title: media.title, output_path: stored, result: { ...produced } })) {
      throw new JobFailure('VALIDATION_FAILED', 'The job was no longer running when its file arrived');
    }
    applyJobSuccess(this.db, job, extra, produced);
  }

  private onUploaded(jobId: string, media: ObservedMedia): void {
    const job = this.activeJob(jobId);
    if (!job || job.kind !== 'upload') return;
    const extra = parseJobExtra(job.extra);
    const local = extra?.upload?.path ?? null;
    const produced = { media_id: media.media_id, title: media.title, local_path: local, width: media.width, height: media.height };
    if (extra && completeQueueJob(this.db, job.id, { ...produced, flow_title: media.title, output_path: local, result: { ...produced } })) {
      applyJobSuccess(this.db, job, extra, produced);
    }
    this.finishUnit();
  }

  private onCharacterSaved(message: Extract<ExtensionMessage, { type: 'job.character_saved' }>): void {
    const job = this.activeJob(message.job_id);
    if (!job || job.kind !== 'character' || !job.project_id) return;
    const target = parseJobExtra(job.extra)?.target;
    if (target?.type !== 'flow_character') {
      failQueueJob(this.db, job.id, 'VALIDATION_FAILED', 'A character was reported for a job that does not make one');
      this.finishUnit();
      return;
    }
    const result = { flow_character_id: message.flow_character_id, name: message.name, voice: message.voice };
    const views = message.views ?? [];
    if (completeQueueJob(this.db, job.id, { media_id: message.flow_character_id, flow_title: message.name, output_path: null, result: { ...result, views } })) {
      upsertFlowCharacter(this.db, { project_id: job.project_id, character_id: target.entity_id, ...result, job_id: job.id });
    }
    this.finishUnit();
  }

  private onFlowProjectCreated(message: Extract<ExtensionMessage, { type: 'job.flow_project_created' }>): void {
    const job = this.activeJob(message.job_id);
    if (!job || job.kind !== 'flow_project' || !job.project_id) return;
    const result = { flow_project_id: message.flow_project_id, title: message.title };
    const linked = getFlowProjectId(this.db, job.project_id);
    if (linked && linked !== message.flow_project_id) {
      // Linked by hand meanwhile: never replace that link with the project just made.
      failQueueJob(this.db, job.id, 'VALIDATION_FAILED', `Flow project ${message.flow_project_id} was made, but the project is already linked to ${linked}; the link was kept. Remove ${message.flow_project_id} in Flow if it is not needed.`);
      this.finishUnit();
      return;
    }
    if (completeQueueJob(this.db, job.id, { media_id: message.flow_project_id, flow_title: message.title, output_path: null, result })) {
      setFlowProjectId(this.db, job.project_id, message.flow_project_id);
    }
    this.finishUnit();
  }

  /** A batch job that Flow Agent missed or got wrong: fail it and queue a `click` copy. */
  private requeueAsClick(job: QueueJob, reason: string): QueueJob {
    failQueueJob(this.db, job.id, 'VERIFICATION_FAILED', `${reason}; re-queued for the click driver`);
    const copy = insertQueueJob(this.db, {
      kind: job.kind,
      driver: 'click',
      prompt: job.prompt,
      orientation: job.orientation,
      project_id: job.project_id,
      request_id: job.request_id,
      retry_of: job.id,
      max_credits: job.max_credits,
      extra: job.extra ?? {},
    });
    this.log.info({ job_id: job.id, retry: copy.id }, `re-queued as click: ${reason}`);
    return copy;
  }

  private onBatchObserved(message: Extract<ExtensionMessage, { type: 'batch.observed' }>): void {
    const batch = this.activeBatch(message.batch_id);
    const active = this.active;
    if (!batch || active?.kind !== 'batch' || !batch.project_id) return;
    const projectId = batch.project_id;
    const config = this.config();
    const jobs = new Map(listQueueJobs(this.db, { batch_id: batch.id }).map((job) => [job.id, job]));
    const liveItems = batch.items.filter((item) => {
      const status = jobs.get(item.job_id)?.status;
      return status === 'CLAIMED' || status === 'RUNNING';
    });
    // Media already recorded for this project (earlier attempts) is neither a result nor an extra.
    const known = new Set(listFlowAssets(this.db, projectId).filter((a) => a.role !== 'extra').map((a) => a.media_id));
    const observed = message.items.filter((item) => !known.has(item.media_id));
    const characterNames = listFlowCharacters(this.db, projectId).map((fc) => fc.name);
    const report = verifyAgentBatch(
      liveItems.map((item) => ({
        key: item.key,
        job_id: item.job_id,
        prompt: item.prompt,
        reference_count: item.reference_titles.length,
        mentioned_count: mentionedNames(item.prompt, characterNames).length,
        aspect: batch.aspect,
      })),
      observed,
      config.verification,
    );

    for (const { media } of report.extras) {
      recordFlaggedAsset(this.db, projectId, { ...media, local_path: null }, 'extra');
    }
    for (const { job_id, media, problems } of report.mismatched) {
      const job = jobs.get(job_id);
      recordFlaggedAsset(this.db, projectId, { ...media, local_path: null }, 'mismatch', job_id);
      if (job) this.requeueAsClick(job, problems.join('; '));
    }
    // After a timeout Flow Agent may still be generating: a click copy now could
    // pay twice. The first pass leaves those jobs running for a reconcile pass;
    // only what is still missing after that pass goes to the click driver.
    const deferMissing = message.timed_out && !active.reconcile;
    for (const { job_id } of report.missing) {
      const job = jobs.get(job_id);
      if (!job) continue;
      if (deferMissing) {
        active.deferred.add(job_id);
        setJobProgress(this.db, job_id, 50, 'no result before the batch timeout; Flow Agent may still be generating, reconcile before any retry');
      } else {
        this.requeueAsClick(job, message.timed_out ? 'no result before the batch timeout' : 'Flow Agent produced no result for this prompt');
      }
    }
    for (const { job_id, media } of report.failed) {
      const job = jobs.get(job_id);
      if (!job) continue;
      const safety = classifyFlowFailure(media.failure_text);
      const extra = parseJobExtra(job.extra);
      const guidance = safety ? ` ${promptFixGuidance(safety, extra?.target?.type === 'entity' ? 'entity' : 'scene')}` : '';
      this.failJob(job, safety ?? 'FLOW_REJECTED', `${media.failure_text ?? 'Flow failed this prompt'}.${guidance}`);
    }
    for (const { job_id, media } of report.matched) {
      setJobMedia(this.db, job_id, media.media_id, media.title);
      setJobProgress(this.db, job_id, 80, 'verified; downloading');
      active.downloads.add(job_id);
    }
    const summary = {
      mode: config.verification,
      matched: report.matched.map((m) => ({ key: m.key, media_id: m.media.media_id })),
      mismatched: report.mismatched.map((m) => ({ key: m.key, media_id: m.media.media_id, problems: m.problems })),
      failed: report.failed.map((m) => ({ key: m.key, media_id: m.media.media_id })),
      missing: report.missing.map((m) => m.key),
      extras: report.extras.map((e) => ({ media_id: e.media.media_id, reason: e.reason })),
      timed_out: message.timed_out,
      agent_reply: message.agent_reply.slice(0, 2000),
    };
    if (report.matched.length === 0) {
      setAgentBatchStatus(this.db, batch.id, active.deferred.size ? 'SENT' : 'DONE', { verification: summary });
      if (active.deferred.size) this.deferBatch(batch.id);
      this.finishUnit();
      return;
    }
    setAgentBatchStatus(this.db, batch.id, 'DOWNLOADING', { verification: summary });
    this.send({
      type: 'batch.download',
      batch_id: batch.id,
      items: report.matched.map((m) => ({ job_id: m.job_id, media_id: m.media.media_id, kind: jobs.get(m.job_id)?.kind ?? 'image' })),
    });
  }

  /**
   * End a batch: jobs still live fail with `code`, nothing is retried
   * automatically. Jobs deferred after a timeout are not failed: the batch
   * stays open and is reconciled once more before anything is re-queued.
   */
  private closeBatch(batch: AgentBatch, status: 'DONE' | 'FAILED', code: JobErrorCode, message: string): void {
    const active = this.active;
    const deferred = active?.kind === 'batch' && active.id === batch.id ? active.deferred : new Set<string>();
    for (const job of listQueueJobs(this.db, { batch_id: batch.id })) {
      if ((job.status === 'CLAIMED' || job.status === 'RUNNING') && !deferred.has(job.id)) this.failJob(job, code, message);
    }
    if (deferred.size) {
      setAgentBatchStatus(this.db, batch.id, 'SENT', status === 'FAILED' ? { error_message: `${code}: ${message}` } : {});
      this.deferBatch(batch.id);
    } else {
      setAgentBatchStatus(this.db, batch.id, status, status === 'FAILED' ? { error_message: `${code}: ${message}` } : {});
    }
    this.finishUnit();
  }

  /** Leave a sent batch open without a worker, so the dispatcher reconciles it next. */
  private deferBatch(batchId: string): void {
    adoptAgentBatch(this.db, batchId, null, 0);
    this.log.info({ batch_id: batchId }, 'batch timed out with prompts still missing; it will be reconciled before any retry');
  }
}
