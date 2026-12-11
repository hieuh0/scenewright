import { randomUUID } from 'node:crypto';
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
  type CollectItem,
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
import { conflictReason } from '../repositories/extension-pin-repository.js';
import { deleteFlowCharacter, listFlowCharacters, upsertFlowCharacter } from '../repositories/flow-character-repository.js';
import { modelFallbacks } from '../services/model-catalog.js';
import { projectOutputDir } from '../config/paths.js';
import { readImageInfo } from '../media/image-size.js';
import { expectedVideoSize, validateVideo, type VideoExpectation, type VideoInfo } from '../media/video-check.js';
import { classifyFlowFailure, isUnusualActivity, promptFixGuidance } from '../pipelines/flow-failures.js';
import { saveFlowVoices, storeVoicePreview, voicePreviewUrl } from '../pipelines/voice-pipeline.js';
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
import { getEntity, updateEntity } from '../repositories/entity-repository.js';
import {
  adoptQueueJob,
  cancelQueueJob,
  cancelSubmittedJob,
  claimQueueJob,
  completeQueueJob,
  countJobsByStatus,
  extendJobLease,
  failQueueJob,
  getQueueJob,
  insertQueueJob,
  jobWithMedia,
  jobsNeedingReconcile,
  listQueueJobs,
  liveJobsWithoutIntent,
  nextQueuedJob,
  queuedAgentImageJobs,
  recordSubmitIntent,
  releaseForReconcile,
  requeueQueueJob,
  setJobApprovedCost,
  setJobModelUsed,
  setJobMedia,
  setJobProgress,
  takenMediaIds,
} from '../repositories/queue-job-repository.js';
import { clearQueuePause, getQueueConfig, getQueuePause, setQueuePause } from '../repositories/queue-state-repository.js';
import { adoptExternalJob } from './external-jobs.js';
import { InFlightJobs, canPipeline, promptsOverlap } from './in-flight.js';
import { parseJobExtra, type JobExtra, type LocalFile } from './job-extra.js';
import { applyJobFailure, applyJobSuccess, recordFlaggedAsset } from './job-outcome.js';
import { storeDownloadedFile } from './output-store.js';

/** One live link to the browser extension (a WebSocket in production). */
export interface ExtensionConnection {
  readonly id: string;
  /** The Chrome extension id from the socket's Origin; absent in tests that do not care. */
  readonly extension_id?: string;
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
  | {
      kind: 'job';
      id: string;
      reconcile: boolean;
      progressAt: number;
      progressLimitMs: number;
      /** The driver stops once Flow took the submit; the job then renders while other work goes on. */
      handoff: boolean;
      /** Credit cost the submit intent was approved at. */
      cost: number | null;
    }
  | {
      /** One look at the grid for the jobs rendering in Flow. */
      kind: 'collect';
      id: string;
      reconcile: false;
      progressAt: number;
      progressLimitMs: number;
      /** The waiting jobs this pass looks for; one leaves the set when its outcome arrives. */
      jobs: Set<string>;
    }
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
/** A refused extension retries at most every 30 s; a conflict older than this has ended. */
const CONFLICT_STALE_MS = 75_000;
/**
 * Slack on top of the driver's own timeout before a unit that only
 * heartbeats is treated as stalled. A live driver reports progress well
 * within its timeout (status every 15 s while waiting, one message per
 * download), so only a run that died in a tab the extension still holds
 * (for example a reload that left no content script) reaches it.
 */
const PROGRESS_MARGIN_MS = 5 * 60 * 1000;
/** Pause between two collect passes while jobs render in Flow; independent of the pause between submits. */
const COLLECT_EVERY_MS = 15_000;
/** Longest one collect pass may take. */
const COLLECT_BUDGET_S = 120;
/** Most jobs one collect pass looks for (the size of `jobs.collect`). */
const COLLECT_MAX_ITEMS = 10;
/**
 * A job past its deadline fails once a complete collect pass did not find it.
 * When passes cannot look (wrong tab, errors), it fails this much later anyway.
 */
const LATE_GRACE_MS = 10 * 60 * 1000;

/**
 * Claims a job without a submit intent may stall through before it fails.
 * Each stall already took the full progress limit, and a job that never got
 * going that often (no Flow tab took it, or its page never showed what the
 * driver needs) would otherwise hold the queue again and again, unseen.
 */
const MAX_STALLED_CLAIMS = 3;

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
 * time (a click job, a Flow Agent batch or a collect pass), records every
 * submit intent before the extension clicks, reconciles unknown outcomes
 * instead of resubmitting, spaces submits out with a random delay, checks the
 * credit ceilings, and pauses the whole queue on any Flow warning until the
 * user resumes it.
 *
 * With `max_in_flight` above 1, an `image`, `i2v`, `r2v` or `t2v` click job
 * hands the tab back once Flow took its submit, and up to `max_in_flight` such
 * jobs of one Flow project render at once. Collect passes, every 15 s, find
 * and download their results; they are also how such jobs are reconciled
 * after a disconnect. Every other kind of work runs alone, once nothing renders.
 */
export class QueueCoordinator {
  private conn: ExtensionConnection | null = null;
  private conflict: { connected_id: string; refused_id: string; at: number } | null = null;
  private ready = false;
  /** Build id the connected extension reported in its hello. */
  private runningBuild: string | null = null;
  private reloadRequestedAt = Number.NEGATIVE_INFINITY;
  private active: ActiveWork | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly watchdog: NodeJS.Timeout;
  /** No submit (or reconcile) before this: the random pause after the previous unit. */
  private nextSubmitAt = 0;
  /** No collect pass before this, unless a waiting job is past its deadline. */
  private nextCollectAt = 0;
  /** The oldest queued job waits until then: its prompt overlaps a job the queue stopped waiting for. */
  private heldUntil = 0;
  /** Submitted jobs rendering in Flow. */
  private readonly inFlight = new InFlightJobs();
  /** Credit cost Flow showed for a job whose submit was refused over the in-flight total, so it waits instead of asking again. */
  private readonly refusedCost = new Map<string, number>();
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

  /**
   * A new extension link. The same extension reconnecting replaces its previous
   * link (closed, work released). A different extension is refused while one is
   * connected and the conflict is reported in `status()`, so the user turns one off.
   */
  connect(conn: ExtensionConnection): void {
    void this.enqueue(() => {
      if (this.conn && this.conn !== conn) {
        const held = this.conn.extension_id;
        if (held && conn.extension_id && held !== conn.extension_id) {
          this.noteConflict(conn.extension_id);
          conn.close(conflictReason(held));
          return;
        }
        // The same extension reconnecting, e.g. after a service-worker restart.
        // Close the old link explicitly and release its work first.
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

  /** The Chrome extension id holding the queue link, or null. */
  connectedExtensionId(): string | null {
    return this.conn?.extension_id ?? null;
  }

  /** A second extension tried to connect while another one holds the link. */
  noteConflict(refusedId: string): void {
    const connectedId = this.connectedExtensionId();
    if (!connectedId || connectedId === refusedId) return;
    if (this.conflict?.refused_id !== refusedId) {
      this.log.warn({ connected: connectedId, refused: refusedId }, 'refused a second extension: turn one of them off');
    }
    this.conflict = { connected_id: connectedId, refused_id: refusedId, at: this.now() };
  }

  /** The conflict while it is current: the refused extension retries at least every 30 s. */
  private currentConflict(): QueueStatus['extension_conflict'] {
    const conflict = this.conflict;
    if (!conflict || conflict.connected_id !== this.connectedExtensionId() || this.now() - conflict.at > CONFLICT_STALE_MS) return null;
    return { connected_id: conflict.connected_id, refused_id: conflict.refused_id, at: new Date(conflict.at).toISOString() };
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
      extension_conflict: this.currentConflict(),
      active,
      next_dispatch_at: this.nextDispatchAt(),
      in_flight: this.inFlight.values().map((job) => ({
        job_id: job.jobId,
        submitted_at: new Date(job.submittedAt).toISOString(),
        percent: job.percent,
      })),
      counts: countJobsByStatus(this.db),
    };
  }

  /** The later of the pause after the previous unit and the hold on the oldest queued job; null when neither is ahead. */
  private nextDispatchAt(): string | null {
    const at = Math.max(this.nextSubmitAt, this.heldUntil);
    return at > this.now() ? new Date(at).toISOString() : null;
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
      if (!job) return false;
      if (this.inFlight.has(id)) {
        // Flow has it already: stop waiting for it. Its prompt keeps blocking overlapping
        // prompts for a while, so a late result is never taken for another job's.
        if (!cancelSubmittedJob(this.db, id)) return false;
        applyJobFailure(this.db, job, parseJobExtra(job.extra), 'Cancelled by the user');
        this.inFlight.retire(id, this.now());
        if (this.active?.kind === 'collect') this.active.jobs.delete(id);
        return true;
      }
      if (!cancelQueueJob(this.db, id)) return false;
      this.refusedCost.delete(id);
      applyJobFailure(this.db, job, parseJobExtra(job.extra), 'Cancelled by the user');
      if (this.active?.kind === 'job' && this.active.id === id) {
        this.send({ type: 'abort', job_id: id, batch_id: null, reason: 'cancelled by the user' });
        this.finishUnit();
      }
      return true;
    });
  }

  /** Wake the dispatcher (new jobs were queued). */
  /** The media root fixed when the coordinator started (project output folders live under it). */
  get outputRoot(): string {
    return this.options.outputRoot;
  }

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

  /**
   * The unit of work ended (any outcome, or a hand-off): the next submit waits
   * the configured pause. A collect pass for jobs already in Flow does not.
   */
  private finishUnit(): void {
    this.active = null;
    this.nextSubmitAt = this.now() + this.pickDelayMs();
    this.schedule(0);
  }

  private dropConnection(): void {
    this.conn = null;
    this.ready = false;
    this.runningBuild = null;
    this.releaseActive('the extension disconnected');
    this.releaseInFlight('the extension disconnected');
  }

  /**
   * Jobs rendering in Flow lose their worker: they wait, never resubmitted,
   * for the next connection, which adopts them again for a collect pass.
   */
  private releaseInFlight(why: string): void {
    for (const job of this.inFlight.values()) {
      releaseForReconcile(this.db, job.jobId);
      this.log.warn({ job_id: job.jobId }, `rendering job released for reconcile: ${why}`);
    }
    this.inFlight.clear();
  }

  /** Stop waiting for a job that rendered in Flow (its outcome is settled, or it is gone). */
  private forgetInFlight(jobId: string): void {
    this.inFlight.delete(jobId);
    if (this.active?.kind === 'collect') this.active.jobs.delete(jobId);
  }

  /** Keep the leases of the jobs rendering in Flow while the extension is connected. */
  private keepInFlightLeases(): void {
    if (!this.conn) return;
    const ttl = this.config().lease_ttl_s;
    for (const job of this.inFlight.values()) extendJobLease(this.db, job.jobId, this.conn.id, ttl);
  }

  /**
   * Give back the work in flight. Anything without a recorded submit intent
   * returns to the queue; anything with one waits for reconciliation.
   */
  private releaseActive(why: string): void {
    const active = this.active;
    this.active = null;
    if (!active) return;
    if (active.kind === 'collect') {
      // A collect pass only looks: its jobs keep rendering and wait for the next pass, not at once.
      this.nextCollectAt = this.now() + COLLECT_EVERY_MS;
      this.log.warn({ collect_id: active.id }, `collect pass released: ${why}`);
      return;
    }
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
    this.keepInFlightLeases();
    const active = this.active;
    if (!active) return;
    if (this.dropIfDeleted()) return;
    const lease =
      active.kind === 'job'
        ? getQueueJob(this.db, active.id)?.lease_expires_at
        : active.kind === 'batch'
          ? getAgentBatch(this.db, active.id)?.lease_expires_at
          : null;
    if (lease && Date.parse(lease) < Date.now()) {
      this.releaseStalled('lease expired without a heartbeat');
      this.schedule(0);
      return;
    }
    const limit = active.progressLimitMs;
    if (this.now() - active.progressAt > limit) {
      // Heartbeats alone do not keep a unit: its run is gone. Stop whatever is
      // left of it, then give it back. A recorded intent means reconcile only.
      const why = `no progress for ${Math.round(limit / 1000)}s`;
      this.abortActive(why);
      this.releaseStalled(why);
      this.schedule(0);
    }
  }

  /**
   * Give back a unit that went quiet, like `releaseActive`, except that an
   * unsubmitted job on its last allowed claim fails with the reason instead
   * of returning to the queue.
   */
  private releaseStalled(why: string): void {
    const active = this.active;
    const job = active?.kind === 'job' && !active.reconcile ? getQueueJob(this.db, active.id) : undefined;
    if (!job || job.submit_intent_at || job.retry_count < MAX_STALLED_CLAIMS) return this.releaseActive(why);
    this.active = null;
    this.failJob(
      job,
      'TIMEOUT',
      `The extension took this job ${job.retry_count} times and it never moved forward (${why}); nothing was submitted to Flow. ` +
        'Check that a Flow tab is open and signed in (reload it after reloading the extension), then queue the job again.',
    );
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
  /** The extension cannot hand the active unit to a Flow tab yet: log why, and show it on a job. */
  private onWorkWaiting(message: Extract<ExtensionMessage, { type: 'work.waiting' }>): void {
    const active = this.active;
    if (!active || this.namedBy(active, message) !== active.id) return;
    this.log.warn({ kind: active.kind, id: active.id, reason: message.reason }, 'extension is waiting for a Flow tab');
    const jobs =
      active.kind === 'job'
        ? [getQueueJob(this.db, active.id)]
        : active.kind === 'batch'
          ? listQueueJobs(this.db, { batch_id: active.id })
          : [...active.jobs].map((id) => getQueueJob(this.db, id));
    for (const job of jobs) {
      if (job) setJobProgress(this.db, job.id, job.progress, `waiting for the Flow tab: ${message.reason}`);
    }
  }

  private onWorkLost(message: Extract<ExtensionMessage, { type: 'work.lost' }>): void {
    const active = this.active;
    if (!active) return;
    if (this.namedBy(active, message) !== active.id) return;
    this.releaseActive(`Flow tab lost (${message.reason.replace(/_/g, ' ')})`);
    this.schedule(0);
  }

  /**
   * The active unit's row is gone (its project was deleted, which cascades).
   * Nothing is left to finish or reconcile: stop the extension and move on.
   * Returns true when it dropped the unit.
   */
  private dropIfDeleted(): boolean {
    for (const job of this.inFlight.values()) {
      if (!getQueueJob(this.db, job.jobId)) this.forgetInFlight(job.jobId);
    }
    const active = this.active;
    if (!active || active.kind === 'collect') return false;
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
      ...(active.kind === 'collect' ? { collect_id: active.id } : {}),
      reason,
    });
  }

  /** The id a link upkeep message gives for a unit of `active`'s kind. */
  private namedBy(active: ActiveWork, ids: { job_id: string | null; batch_id: string | null; collect_id?: string | null | undefined }): string | null {
    if (active.kind === 'job') return ids.job_id;
    if (active.kind === 'batch') return ids.batch_id;
    return ids.collect_id ?? null;
  }

  /** A heartbeat extends the lease only of the unit it names; a stale one is ignored. */
  private extendLeaseFor(ids: { job_id: string | null; batch_id: string | null; collect_id?: string | null | undefined }): void {
    const active = this.active;
    if (!active) return;
    if (this.namedBy(active, ids) === active.id) this.extendLease();
  }

  private extendLease(): void {
    if (!this.active || !this.conn) return;
    const ttl = this.config().lease_ttl_s;
    if (this.active.kind === 'job') extendJobLease(this.db, this.active.id, this.conn.id, ttl);
    else if (this.active.kind === 'batch') adoptAgentBatch(this.db, this.active.id, this.conn.id, ttl);
    else this.keepInFlightLeases();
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

  /**
   * Start the next unit, in this order: reconcile work whose outcome is
   * unknown, submit the oldest queued job if it may run now, else collect
   * results of jobs rendering in Flow when a pass is due. Submits and
   * reconciles wait for the pause after the previous unit; collect passes
   * keep their own pace.
   */
  private dispatch(): void {
    this.dropIfDeleted();
    if (!this.conn || !this.ready || this.active || this.closed) return;
    // Never reload the extension while jobs render: their collect passes need it.
    if (this.inFlight.size === 0 && this.reloadIfStale()) return;
    if (getQueuePause(this.db).paused) return;
    const config = this.config();
    const pipelining = config.max_in_flight > 1;
    const now = this.now();
    // Submitted jobs left from a disconnect or restart render (or rendered) in Flow: collect passes reconcile them.
    if (pipelining) this.adoptRenderingOrphans(now);
    const wait = this.nextSubmitAt - now;
    if (wait <= 0) {
      // Orphans from a crash or restart: nothing reached Flow, so queue them again.
      for (const job of liveJobsWithoutIntent(this.db)) requeueQueueJob(this.db, job.id);
      for (const batch of openBatchesWithoutIntent(this.db)) {
        setAgentBatchStatus(this.db, batch.id, 'FAILED', { error_message: 'abandoned before send' });
      }
    }
    // Unknown outcomes come first, and are only ever reconciled. Such a run reads the whole
    // grid (new results, failure texts), so it waits until nothing else renders in Flow.
    if (wait <= 0 && this.inFlight.size === 0) {
      const orphanJob = jobsNeedingReconcile(this.db).find((job) => !(pipelining && canPipeline(job)));
      if (orphanJob) {
        this.startReconcileJob(orphanJob);
        return;
      }
      const orphanBatch = batchesNeedingReconcile(this.db)[0];
      if (orphanBatch) {
        this.startReconcileBatch(orphanBatch);
        return;
      }
    }
    // A submit that may go now goes first (keeping Flow busy is the point); otherwise a due collect pass runs.
    const collectDue = this.inFlight.size > 0 && now >= this.nextCollectAt;
    const collectOr = (orElse: () => void) => (collectDue ? this.startCollect() : orElse());
    if (wait > 0) return collectOr(() => this.scheduleAfter(wait));
    // Unknown outcomes that cannot join the jobs rendering now come first: submit nothing
    // more, so those jobs drain and the reconcile can run.
    if (this.inFlight.size && this.reconcileWaiting(pipelining)) return collectOr(() => this.scheduleAfter(null));
    const queued = nextQueuedJob(this.db);
    this.heldUntil = 0;
    if (!queued) return collectOr(() => this.scheduleAfter(null));
    const adopted = adoptExternalJob(this.db, queued);
    if ('error' in adopted) return this.failUnstarted(queued, 'PREPARE_FAILED', adopted.error);
    const next = adopted.job;
    // Strictly in queue order: a job that may not join the jobs rendering now waits, and so does the queue behind it.
    const block = this.inFlight.block(
      {
        pipelinable: pipelining && canPipeline(next),
        projectId: next.project_id,
        prompt: normalizePrompt(next.prompt),
        cost: this.refusedCost.get(next.id) ?? this.estimatedCost(parseJobExtra(next.extra)?.model_label ?? null),
      },
      { maxInFlight: config.max_in_flight, ceiling: config.max_credits_per_batch },
      now,
    );
    if (block === 'same_prompt') this.heldUntil = this.inFlight.ghostUntil(normalizePrompt(next.prompt), now) ?? 0;
    if (block) return collectOr(() => this.scheduleAfter(null));
    if (next.driver === 'agent' && next.kind === 'image') this.startBatch(next);
    else this.startJob(next);
  }

  /**
   * Wake the dispatcher when the next thing can happen: after `submitWait`
   * (null when no submit is waiting on time), the next collect pass, or when
   * a retired prompt stops blocking.
   */
  private scheduleAfter(submitWait: number | null): void {
    const now = this.now();
    const waits = submitWait === null ? [] : [submitWait];
    if (this.inFlight.size) waits.push(this.nextCollectAt - now);
    const ghost = this.inFlight.nextGhostExpiry();
    if (ghost !== null) waits.push(ghost - now);
    if (waits.length) this.schedule(Math.max(0, Math.min(...waits)));
  }

  /** Is a reconcile waiting that collect passes for the jobs rendering now will not do? */
  private reconcileWaiting(pipelining: boolean): boolean {
    if (batchesNeedingReconcile(this.db).length) return true;
    return jobsNeedingReconcile(this.db).some((job) => !this.inFlight.has(job.id) && !(pipelining && canPipeline(job) && this.canAdopt(job)));
  }

  /** May this submitted job join the jobs rendering now for collect passes? Same project, prompt told apart. */
  private canAdopt(job: QueueJob): boolean {
    if (this.inFlight.size >= COLLECT_MAX_ITEMS) return false;
    if (this.inFlight.size && job.project_id !== this.inFlight.projectId) return false;
    const prompt = normalizePrompt(job.prompt);
    return !this.inFlight.values().some((other) => promptsOverlap(prompt, other.prompt));
  }

  /** Credit cost of one generation with this model from the configured estimates; 0 when unknown (the submit intent checks it). */
  private estimatedCost(modelLabel: string | null): number {
    return (modelLabel ? this.config().credit_cost_estimates[modelLabel] : undefined) ?? 0;
  }

  /**
   * Submitted `image`/`i2v`/`r2v`/`t2v` click jobs that lost their worker
   * (disconnect, restart, lost tab) join the jobs rendering in Flow, all of
   * one Flow project at a time, so the next collect pass reconciles them.
   * Nothing is ever submitted for them again.
   */
  private adoptRenderingOrphans(now: number): void {
    const conn = this.conn;
    if (!conn) return;
    const orphans = jobsNeedingReconcile(this.db).filter((job) => !this.inFlight.has(job.id) && canPipeline(job));
    if (!orphans.length) return;
    const config = this.config();
    let adopted = 0;
    for (const job of orphans) {
      // Another project, or a prompt a waiting job's result could be taken for: reconciled once the others are done.
      if (!this.canAdopt(job)) continue;
      adoptQueueJob(this.db, job.id, conn.id, config.lease_ttl_s);
      this.inFlight.add({
        jobId: job.id,
        projectId: job.project_id,
        prompt: normalizePrompt(job.prompt),
        cost: this.adoptedCost(job),
        submittedAt: job.submit_intent_at ? Date.parse(job.submit_intent_at) : now,
        deadlineAt: now + config.job_timeout_s * 1000,
        percent: null,
        reconciled: true,
      });
      adopted += 1;
    }
    if (adopted) {
      this.nextCollectAt = now;
      this.log.info({ count: adopted }, 'submitted jobs adopted for a collect pass; never resubmitted');
    }
  }

  /**
   * Credit cost of a submitted job adopted after a disconnect: the cost its
   * submit was approved at, else the worst case it could have had.
   */
  private adoptedCost(job: QueueJob): number {
    const approved = job.extra?.approved_cost;
    if (typeof approved === 'number') return approved;
    const config = this.config();
    const label = parseJobExtra(job.extra)?.model_label ?? null;
    return (label ? config.credit_cost_estimates[label] : undefined) ?? job.max_credits ?? config.max_credits_per_job;
  }

  /** One look at the project grid for the jobs rendering in Flow. */
  private startCollect(): void {
    const conn = this.conn;
    if (!conn) return;
    const config = this.config();
    const flowUrl = this.flowProjectUrl(this.inFlight.projectId ?? null);
    if (!flowUrl) {
      for (const entry of this.inFlight.values()) {
        const job = getQueueJob(this.db, entry.jobId);
        if (job) this.failJob(job, 'RECONCILE_NOT_FOUND', 'Cannot look for the result: the Flow project link is missing');
        this.forgetInFlight(entry.jobId);
      }
      return this.schedule(0);
    }
    const items: CollectItem[] = [];
    for (const entry of this.inFlight.values()) {
      const job = getQueueJob(this.db, entry.jobId);
      if (!job || (job.status !== 'RUNNING' && job.status !== 'CLAIMED')) {
        this.forgetInFlight(entry.jobId);
        continue;
      }
      if (items.length === COLLECT_MAX_ITEMS) continue;
      const extra = parseJobExtra(job.extra);
      items.push({
        job_id: job.id,
        kind: job.kind,
        prompt: job.prompt,
        characters: (extra?.ingredients ?? []).filter((ref) => ref.character).map((ref) => ref.title),
        known_media_ids: (job.known_media_ids ?? []).slice(0, 500),
      });
    }
    if (!items.length) return this.schedule(0);
    const now = this.now();
    const id = randomUUID();
    this.active = {
      kind: 'collect',
      id,
      reconcile: false,
      progressAt: now,
      progressLimitMs: progressLimitMs(COLLECT_BUDGET_S),
      jobs: new Set(items.map((item) => item.job_id)),
    };
    this.send({
      type: 'jobs.collect',
      collect: {
        collect_id: id,
        flow_project_url: flowUrl,
        ui_language: config.ui_language,
        budget_s: COLLECT_BUDGET_S,
        items,
        skip_ids: this.collectSkipIds(now),
      },
    });
  }

  /**
   * Results a collect pass must not give to its jobs: those an earlier pass
   * found to belong to no job, then media ids finished jobs of the project
   * already have. Video tiles are keyed by title and place, so a new result
   * with an older one's title can make that older result look new (seen 09/12).
   */
  private collectSkipIds(now: number): string[] {
    const ids = new Set(this.inFlight.skipIds(now));
    const projectId = this.inFlight.projectId;
    if (projectId) for (const id of takenMediaIds(this.db, projectId, 500)) ids.add(id);
    return [...ids].slice(0, 500);
  }

  /**
   * A collect pass ended: remember the results it opened, fail the jobs of
   * the pass that are past their deadline, and go on without the long pause.
   */
  private onCollectDone(message: Extract<ExtensionMessage, { type: 'collect.done' }>): void {
    const active = this.active;
    if (active?.kind !== 'collect' || active.id !== message.collect_id) return;
    const now = this.now();
    this.inFlight.remember(message.matched_ids, now, true);
    this.inFlight.remember(message.unmatched_ids, now, false);
    if (message.error) this.log.warn({ collect_id: active.id, error: message.error }, 'collect pass stopped early');
    this.log.info(
      { collect_id: active.id, matched: message.matched_ids.length, unmatched: message.unmatched_ids.length, complete: message.complete ?? null, still_rendering: this.inFlight.size },
      'collect pass done',
    );
    for (const jobId of active.jobs) {
      const entry = this.inFlight.get(jobId);
      // Past its deadline: a pass that looked everywhere did not find it, or passes could not look for long.
      if (!entry || entry.deadlineAt > now || (message.complete !== true && now < entry.deadlineAt + LATE_GRACE_MS)) continue;
      const job = getQueueJob(this.db, jobId);
      if (job) {
        if (entry.reconciled) {
          this.failJob(job, 'RECONCILE_NOT_FOUND', 'No result for this job in Flow; it was not resubmitted. Check Flow and retry manually if needed.');
        } else {
          this.failJob(job, 'TIMEOUT', `No result within ${Math.round((entry.deadlineAt - entry.submittedAt) / 1000)}s; it may still appear in Flow`);
        }
      }
      this.inFlight.retire(jobId, now);
    }
    this.active = null;
    this.nextCollectAt = now + COLLECT_EVERY_MS;
    this.schedule(0);
  }

  private failUnstarted(job: QueueJob, code: JobErrorCode, message: string): void {
    failQueueJob(this.db, job.id, code, message);
    applyJobFailure(this.db, job, parseJobExtra(job.extra), message);
    this.log.warn({ job_id: job.id, code }, message);
    this.schedule(0);
  }

  private buildClickSpec(job: QueueJob, extra: JobExtra, flowUrl: string): ClickJobSpec {
    const config = this.config();
    const modelLabel = extra.model_label ?? null;
    // The extension fetches a job's local files from the server while the job runs.
    const served = (file: LocalFile | null, slot?: 'portrait' | 'body') =>
      file ? { file_url: `${this.options.serverBaseUrl}/jobs/${job.id}/upload-file${slot ? `?slot=${slot}` : ''}`, file_name: file.file_name, mime: file.mime } : null;
    const character = extra.character;
    return {
      job_id: job.id,
      kind: job.kind,
      flow_project_url: flowUrl,
      ui_language: config.ui_language,
      prompt: job.prompt,
      aspect: aspectForOrientation(job.orientation ?? 'VERTICAL'),
      // A queued job may name a model Flow has since dropped: its successor, then fallbacks, run instead.
      model_label: modelLabel,
      model_fallbacks: modelLabel ? modelFallbacks(modelLabel) : [],
      ingredients: extra.ingredients,
      source: extra.source,
      video: extra.video,
      upload: served(extra.upload),
      character: character
        ? { ...character, portrait_file: served(character.portrait_file, 'portrait'), body_file: served(character.body_file, 'body') }
        : null,
      flow_project: extra.flow_project,
      voice: extra.voice ? { preview: extra.voice.preview ? { name: extra.voice.preview.name, text: extra.voice.preview.text, style: extra.voice.preview.style } : null } : null,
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
    const config = this.config();
    if (!claimQueueJob(this.db, job.id, conn.id, config.lease_ttl_s)) return this.schedule(0);
    const handoff = config.max_in_flight > 1 && canPipeline(job);
    const spec = { ...this.buildClickSpec(job, extra, flowUrl), ...(handoff ? { handoff: true } : {}) };
    this.active = { kind: 'job', id: job.id, reconcile: false, progressAt: this.now(), progressLimitMs: progressLimitMs(spec.timeout_s), handoff, cost: null };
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
    if (job.kind === 'voice') {
      // Reading voices and playing a preview change nothing in Flow: the caller just asks again.
      return this.failUnstarted(job, 'RECONCILE_NOT_FOUND', 'The voice job was interrupted before it finished; queue it again');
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
    this.active = { kind: 'job', id: job.id, reconcile: true, progressAt: this.now(), progressLimitMs: progressLimitMs(spec.timeout_s), handoff: false, cost: null };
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

  /**
   * The job a driver message about `jobId` is for: the active click job, a
   * download of the active batch, or a job the active collect pass looks for.
   */
  private jobFor(jobId: string, collectId?: string | null): { job: QueueJob; via: 'job' | 'batch' | 'collect' } | null {
    const active = this.active;
    if (active?.kind === 'batch' && active.downloads.has(jobId)) {
      const job = getQueueJob(this.db, jobId);
      return job ? { job, via: 'batch' } : null;
    }
    if (active?.kind === 'collect') {
      // Only the pass that is running speaks for its jobs: a stale one is ignored.
      if (collectId !== active.id || !active.jobs.has(jobId) || !this.inFlight.has(jobId)) return null;
      const job = getQueueJob(this.db, jobId);
      if (!job) this.forgetInFlight(jobId);
      return job ? { job, via: 'collect' } : null;
    }
    const job = this.activeJob(jobId);
    return job ? { job, via: 'job' } : null;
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
  ): { ok: true; cost: number } | { ok: false; code: JobErrorCode; reason: string } {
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
    return { ok: true, cost };
  }

  /** Does this message come from a live run of the active unit (anything but link upkeep and warnings)? */
  private isProgressFor(message: ExtensionMessage): boolean {
    const active = this.active;
    if (!active) return false;
    switch (message.type) {
      case 'hello':
      case 'keepalive':
      case 'heartbeat':
      case 'warning':
      case 'work.lost':
      case 'work.waiting':
        return false;
      case 'batch.send_intent':
      case 'batch.sent':
      case 'batch.observed':
      case 'batch.done':
      case 'batch.failed':
        return active.kind === 'batch' && message.batch_id === active.id;
      case 'collect.done':
        return active.kind === 'collect' && message.collect_id === active.id;
      default:
        if (active.kind === 'job') return message.job_id === active.id;
        if (active.kind === 'batch') return active.downloads.has(message.job_id);
        return 'collect_id' in message && message.collect_id === active.id && active.jobs.has(message.job_id);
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
      case 'keepalive':
        return;
      case 'heartbeat':
        this.extendLeaseFor(message);
        return;
      case 'work.lost':
        this.onWorkLost(message);
        return;
      case 'work.waiting':
        this.onWorkWaiting(message);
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
          const active = this.active;
          if (active?.kind === 'job' && active.handoff && !active.reconcile) return this.handOff(job, active.cost ?? 0);
          this.extendLease();
        } else {
          this.failJob(job, 'NOT_ACCEPTED', 'Flow did not clear the prompt box after the click; not retried');
          this.finishUnit();
        }
        return;
      }
      case 'job.status': {
        const found = this.jobFor(message.job_id, message.collect_id);
        if (!found || found.via === 'batch') return;
        const rendering = this.inFlight.get(found.job.id);
        if (rendering && message.percent !== null) rendering.percent = message.percent;
        const percent = message.percent ?? rendering?.percent ?? 0;
        setJobProgress(this.db, found.job.id, 10 + Math.round(percent * 0.8), 'generating in Flow');
        this.extendLease();
        return;
      }
      case 'job.downloaded':
        return this.onDownloaded(message.job_id, message.media, message.file_path, message.collect_id);
      case 'job.uploaded':
        return this.onUploaded(message.job_id, message.media);
      case 'job.character_saved':
        return this.onCharacterSaved(message);
      case 'job.flow_project_created':
        return this.onFlowProjectCreated(message);
      case 'job.voice_result':
        return this.onVoiceResult(message);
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
      case 'collect.done':
        return this.onCollectDone(message);
    }
  }

  /**
   * Flow took a hand-off job's submit: the job renders while the tab moves on.
   * It waits among the jobs in flight for a collect pass; the next submit still
   * waits the configured pause.
   */
  private handOff(job: QueueJob, cost: number): void {
    const now = this.now();
    // The first job to render gets a pass once it has had time to; later ones join the passes already planned.
    if (this.inFlight.size === 0) this.nextCollectAt = now + COLLECT_EVERY_MS;
    this.inFlight.add({
      jobId: job.id,
      projectId: job.project_id,
      prompt: normalizePrompt(job.prompt),
      cost,
      submittedAt: now,
      deadlineAt: now + this.config().job_timeout_s * 1000,
      percent: null,
      reconciled: false,
    });
    this.refusedCost.delete(job.id);
    setJobProgress(this.db, job.id, 10, 'Flow accepted the job; rendering while other work goes on');
    this.finishUnit();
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
      const config = this.config();
      const check = this.creditCheck(
        message.visible_cost,
        message.model_label ?? extra?.model_label ?? null,
        job.max_credits ?? config.max_credits_per_job,
      );
      if (!check.ok) {
        deny(check.reason);
        this.failJob(job, check.code, check.reason);
        this.finishUnit();
        return;
      }
      this.active.cost = check.cost;
      const rendering = this.inFlight.totalCost();
      if (this.inFlight.size && rendering + check.cost > config.max_credits_per_batch) {
        // Nothing was clicked: the job goes back to the queue and waits until enough of the rendering jobs are done.
        const reason = `Jobs rendering in Flow already cost ${rendering} credits; this one (${check.cost}) would pass max_credits_per_batch (${config.max_credits_per_batch}). It waits for them.`;
        deny(reason);
        this.refusedCost.set(job.id, check.cost);
        this.releaseActive(`submit refused: ${reason}`);
        this.nextSubmitAt = Math.max(this.nextSubmitAt, this.nextCollectAt);
        this.schedule(0);
        return;
      }
    }
    if (!recordSubmitIntent(this.db, job.id, this.conn.id, message.known_media_ids)) {
      return refuse('submit intent could not be recorded');
    }
    // Kept with the job, so after a restart the credits it renders for still count.
    if (this.active.cost !== null) setJobApprovedCost(this.db, job.id, this.active.cost);
    // Flow did not offer the model asked for and the extension took a fallback: say so on the job.
    const wanted = parseJobExtra(job.extra)?.model_label;
    if (wanted && message.model_label && message.model_label !== wanted) {
      setJobModelUsed(this.db, job.id, message.model_label);
      setJobProgress(this.db, job.id, 5, `Flow does not offer "${wanted}"; made with "${message.model_label}" instead`);
      this.log.warn({ job_id: job.id, wanted, used: message.model_label }, 'model fallback');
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
    const found = this.jobFor(message.job_id, message.collect_id);
    if (!found) return;
    const { job, via } = found;
    let code = message.code;
    let text = message.message;
    const safety = classifyFlowFailure(message.failure_text);
    if (safety && (code === 'FLOW_REJECTED' || code === safety)) {
      code = safety;
      const extra = parseJobExtra(job.extra);
      text = `${message.failure_text ?? message.message}. ${promptFixGuidance(safety, extra?.target?.type === 'entity' ? 'entity' : 'scene')}`;
    }
    this.failJob(job, code, text);
    if (via === 'collect') this.forgetInFlight(job.id);
    else if (this.active?.kind === 'batch') this.active.downloads.delete(job.id);
    else this.finishUnit();
    // Flow's anti-abuse warning on this job's own result: stop everything, as for a warning on the page.
    // The job has failed, so its tile can never stop the queue again.
    if (isUnusualActivity(message.failure_text)) this.pauseForWarning('unusual_activity', message.failure_text ?? text, job.id, null);
  }

  private async onDownloaded(jobId: string, media: ObservedMedia, filePath: string, collectId?: string | null): Promise<void> {
    const active = this.active;
    const found = this.jobFor(jobId, collectId);
    if (!found || !active) return;
    const { job, via } = found;
    const owner = job.project_id ? jobWithMedia(this.db, job.project_id, media.media_id, job.id) : undefined;
    if (owner) {
      // One Flow result never becomes the output of two jobs.
      this.log.warn({ job_id: job.id, media_id: media.media_id, owner }, 'result already belongs to another job; not taken');
      if (via === 'collect') {
        // Keep waiting for this job's own result; passes no longer offer this one.
        this.inFlight.remember([media.media_id], this.now(), false);
        return;
      }
      this.failJob(job, 'VALIDATION_FAILED', `Flow result ${media.media_id} already belongs to job ${owner}`);
      if (active.kind === 'batch') active.downloads.delete(jobId);
      else if (this.active === active) this.finishUnit();
      return;
    }
    try {
      await this.storeResult(job, media, filePath, via === 'batch');
    } catch (error) {
      const failure = error instanceof JobFailure ? error : new JobFailure('VALIDATION_FAILED', (error as Error).message);
      this.failJob(job, failure.code, failure.message);
    }
    if (via === 'collect') this.forgetInFlight(jobId);
    else if (active.kind === 'batch') active.downloads.delete(jobId);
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
    const extra = parseJobExtra(job.extra);
    const target = extra?.target;
    if (target?.type !== 'flow_character') {
      failQueueJob(this.db, job.id, 'VALIDATION_FAILED', 'A character was reported for a job that does not make one');
      this.finishUnit();
      return;
    }
    const result = { flow_character_id: message.flow_character_id, name: message.name, voice: message.voice };
    const views = message.views ?? [];
    if (completeQueueJob(this.db, job.id, { media_id: message.flow_character_id, flow_title: message.name, output_path: null, result: { ...result, views } })) {
      upsertFlowCharacter(this.db, { project_id: job.project_id, character_id: target.entity_id, ...result, job_id: job.id });
      // The uploaded portrait is the entity's picture in the dashboard when it has none yet.
      const portrait = extra?.character?.portrait_file;
      if (portrait && !getEntity(this.db, target.entity_id)?.reference_image_url) updateEntity(this.db, target.entity_id, { reference_image_url: portrait.path });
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

  private async onVoiceResult(message: Extract<ExtensionMessage, { type: 'job.voice_result' }>): Promise<void> {
    const job = this.activeJob(message.job_id);
    if (!job || job.kind !== 'voice') return;
    saveFlowVoices(this.db, message.voices);
    const preview = parseJobExtra(job.extra)?.voice?.preview ?? null;
    let outputPath: string | null = null;
    if (preview) {
      if (!message.preview) {
        failQueueJob(this.db, job.id, 'DOWNLOAD_FAILED', `Flow played no preview for ${preview.name}`);
        this.finishUnit();
        return;
      }
      try {
        outputPath = await storeVoicePreview(preview.key, message.preview.mime, Buffer.from(message.preview.audio_base64, 'base64'));
      } catch (error) {
        failQueueJob(this.db, job.id, 'VALIDATION_FAILED', error instanceof Error ? error.message : String(error));
        this.finishUnit();
        return;
      }
    }
    const result = preview
      ? { voices: message.voices.length, voice: preview.name, key: preview.key, url: voicePreviewUrl(preview.key) }
      : { voices: message.voices.length };
    completeQueueJob(this.db, job.id, { media_id: null, flow_title: preview?.name ?? null, output_path: outputPath, result });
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
    const flowUrl = this.flowProjectUrl(projectId);
    if (!flowUrl) {
      this.closeBatch(batch, 'FAILED', 'DOWNLOAD_FAILED', 'Flow project link missing; download the results from Flow manually');
      return;
    }
    setAgentBatchStatus(this.db, batch.id, 'DOWNLOADING', { verification: summary });
    this.send({
      type: 'batch.download',
      batch_id: batch.id,
      flow_project_url: flowUrl,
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
