import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Driver, JobErrorCode, Orientation, ProviderJobKind, QueueJob } from '@scenewright/shared';
import { nowIso } from '../db/database.js';
import { parseJsonColumn, toSql } from './sql.js';

type JsonObject = Record<string, unknown>;

type QueueJobRow = Omit<QueueJob, 'extra' | 'result' | 'known_media_ids'> & {
  extra: string | null;
  result: string | null;
  known_media_ids: string | null;
};

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

function toJob(row: QueueJobRow): QueueJob {
  return {
    ...row,
    extra: parseJsonColumn(row.extra, isObject),
    result: parseJsonColumn(row.result, isObject),
    known_media_ids: parseJsonColumn(row.known_media_ids, isStringArray),
  };
}

const LIVE = "('CLAIMED','RUNNING')";

function leaseExpiry(ttlSeconds: number): string {
  return new Date(Date.now() + ttlSeconds * 1000).toISOString();
}

export interface NewQueueJob {
  kind: ProviderJobKind;
  driver: Driver;
  prompt: string;
  orientation: Orientation | null;
  project_id: string | null;
  request_id?: string | null;
  retry_of?: string | null;
  max_credits?: number | null;
  extra: JsonObject;
  provider?: string;
}

export function insertQueueJob(db: Database, input: NewQueueJob): QueueJob {
  const id = randomUUID();
  const now = nowIso();
  db.prepare(
    `INSERT INTO provider_job (id, provider, kind, driver, status, prompt, orientation, extra, project_id,
       request_id, retry_of, max_credits, created_at, updated_at)
     VALUES (@id, @provider, @kind, @driver, 'QUEUED', @prompt, @orientation, @extra, @project_id,
       @request_id, @retry_of, @max_credits, @now, @now)`,
  ).run({
    id,
    now,
    provider: input.provider ?? 'flow',
    kind: input.kind,
    driver: input.driver,
    prompt: input.prompt,
    orientation: toSql(input.orientation),
    extra: JSON.stringify(input.extra),
    project_id: toSql(input.project_id),
    request_id: toSql(input.request_id),
    retry_of: toSql(input.retry_of),
    max_credits: toSql(input.max_credits),
  });
  const job = getQueueJob(db, id);
  if (!job) throw new Error(`Job ${id} vanished after write`);
  return job;
}

export function getQueueJob(db: Database, id: string): QueueJob | undefined {
  const row = db.prepare('SELECT * FROM provider_job WHERE id = ?').get(id) as QueueJobRow | undefined;
  return row ? toJob(row) : undefined;
}

export function listQueueJobs(
  db: Database,
  filter: { status?: string | undefined; project_id?: string | undefined; batch_id?: string | undefined; limit?: number },
): QueueJob[] {
  const where: string[] = [];
  const params: Record<string, string | number> = { limit: filter.limit ?? 100 };
  if (filter.status) {
    where.push('status = @status');
    params.status = filter.status;
  }
  if (filter.project_id) {
    where.push('project_id = @project_id');
    params.project_id = filter.project_id;
  }
  if (filter.batch_id) {
    where.push('batch_id = @batch_id');
    params.batch_id = filter.batch_id;
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM provider_job ${clause} ORDER BY created_at, rowid LIMIT @limit`)
    .all(params) as QueueJobRow[];
  return rows.map(toJob);
}

/** Jobs of one kind that have not finished, oldest first. */
export function openJobsOfKind(db: Database, kind: ProviderJobKind): QueueJob[] {
  const rows = db
    .prepare(`SELECT * FROM provider_job WHERE kind = ? AND status IN ('QUEUED','CLAIMED','RUNNING') ORDER BY created_at, rowid`)
    .all(kind) as QueueJobRow[];
  return rows.map(toJob);
}

export function countJobsByStatus(db: Database): Record<string, number> {
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM provider_job GROUP BY status').all() as {
    status: string;
    n: number;
  }[];
  return Object.fromEntries(rows.map((row) => [row.status, row.n]));
}

/** Oldest job waiting to run. */
export function nextQueuedJob(db: Database): QueueJob | undefined {
  const row = db
    .prepare("SELECT * FROM provider_job WHERE status = 'QUEUED' ORDER BY created_at, rowid LIMIT 1")
    .get() as QueueJobRow | undefined;
  return row ? toJob(row) : undefined;
}

/** Queued Flow Agent image jobs that can share one batch with `first`. */
export function queuedAgentImageJobs(db: Database, first: QueueJob, limit: number): QueueJob[] {
  const rows = db
    .prepare(
      `SELECT * FROM provider_job
       WHERE status = 'QUEUED' AND driver = 'agent' AND kind = 'image'
         AND project_id IS @project_id AND orientation IS @orientation
       ORDER BY created_at, rowid LIMIT @limit`,
    )
    .all({ project_id: first.project_id, orientation: first.orientation, limit: limit * 4 }) as QueueJobRow[];
  return rows.map(toJob);
}

/** Claim a QUEUED job for a worker. Returns false when someone else got it first. */
export function claimQueueJob(
  db: Database,
  id: string,
  worker: string,
  ttlSeconds: number,
  batchId: string | null = null,
): boolean {
  const now = nowIso();
  const result = db
    .prepare(
      `UPDATE provider_job SET status = 'CLAIMED', claimed_by = @worker, claimed_at = @now,
         lease_expires_at = @lease, batch_id = @batch_id, retry_count = retry_count + 1, updated_at = @now
       WHERE id = @id AND status = 'QUEUED'`,
    )
    .run({ id, worker, now, lease: leaseExpiry(ttlSeconds), batch_id: batchId });
  return result.changes === 1;
}

/** Take over a job whose outcome must be reconciled (its previous worker is gone). */
export function adoptQueueJob(db: Database, id: string, worker: string, ttlSeconds: number): boolean {
  const now = nowIso();
  return (
    db
      .prepare(
        `UPDATE provider_job SET claimed_by = @worker, lease_expires_at = @lease, updated_at = @now
         WHERE id = @id AND status IN ${LIVE}`,
      )
      .run({ id, worker, now, lease: leaseExpiry(ttlSeconds) }).changes === 1
  );
}

export function extendJobLease(db: Database, id: string, worker: string, ttlSeconds: number): boolean {
  return (
    db
      .prepare(
        `UPDATE provider_job SET lease_expires_at = @lease, updated_at = @now
         WHERE id = @id AND claimed_by = @worker AND status IN ${LIVE}`,
      )
      .run({ id, worker, lease: leaseExpiry(ttlSeconds), now: nowIso() }).changes === 1
  );
}

/**
 * Record that the worker is about to click Generate. Succeeds once per job:
 * a second intent (for example after a reconnect) is refused, so the job can
 * only be reconciled from then on, never submitted again.
 */
export function recordSubmitIntent(db: Database, id: string, worker: string, knownMediaIds: string[]): boolean {
  const now = nowIso();
  return (
    db
      .prepare(
        `UPDATE provider_job SET status = 'RUNNING', submit_intent_at = @now, known_media_ids = @known,
           progress = 1, progress_message = 'Submit intent recorded; reconcile before any other click', updated_at = @now
         WHERE id = @id AND claimed_by = @worker AND status = 'CLAIMED' AND submit_intent_at IS NULL`,
      )
      .run({ id, worker, now, known: JSON.stringify(knownMediaIds) }).changes === 1
  );
}

/** Remember the credit cost a job's submit was approved at (in `extra.approved_cost`). */
export function setJobApprovedCost(db: Database, id: string, cost: number): void {
  db.prepare(
    `UPDATE provider_job SET extra = json_set(COALESCE(extra, '{}'), '$.approved_cost', @cost), updated_at = @now WHERE id = @id`,
  ).run({ id, cost, now: nowIso() });
}

/** Remember the model a job was made with when Flow lacked the one it asked for (in `extra.model_used`). */
export function setJobModelUsed(db: Database, id: string, label: string): void {
  db.prepare(
    `UPDATE provider_job SET extra = json_set(COALESCE(extra, '{}'), '$.model_used', @label), updated_at = @now WHERE id = @id`,
  ).run({ id, label, now: nowIso() });
}

export function setJobProgress(db: Database, id: string, progress: number, message: string | null): void {
  db.prepare(
    `UPDATE provider_job SET progress = @progress, progress_message = @message, updated_at = @now
     WHERE id = @id AND status IN ${LIVE}`,
  ).run({ id, progress: Math.max(0, Math.min(100, Math.round(progress))), message, now: nowIso() });
}

/** Remember which Flow media a live job produced (before its file is stored). */
export function setJobMedia(db: Database, id: string, mediaId: string, title: string | null): void {
  db.prepare(
    `UPDATE provider_job SET media_id = @media_id, flow_title = @title, updated_at = @now
     WHERE id = @id AND status IN ${LIVE}`,
  ).run({ id, media_id: mediaId, title, now: nowIso() });
}

const FLOW_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Flow media ids that finished jobs of a project already have, newest first. */
export function takenMediaIds(db: Database, projectId: string, limit: number): string[] {
  const rows = db
    .prepare(
      `SELECT media_id FROM provider_job
       WHERE project_id = ? AND status = 'SUCCEEDED' AND media_id IS NOT NULL
       ORDER BY updated_at DESC LIMIT ?`,
    )
    .all(projectId, limit) as { media_id: string }[];
  return rows.map((row) => row.media_id).filter((id) => FLOW_UUID.test(id));
}

/** The finished job of a project, other than `exceptJobId`, that already has this Flow media id. */
export function jobWithMedia(db: Database, projectId: string, mediaId: string, exceptJobId: string): string | undefined {
  const row = db
    .prepare(`SELECT id FROM provider_job WHERE project_id = ? AND status = 'SUCCEEDED' AND media_id = ? AND id != ? LIMIT 1`)
    .get(projectId, mediaId, exceptJobId) as { id: string } | undefined;
  return row?.id;
}

export function completeQueueJob(
  db: Database,
  id: string,
  outcome: { media_id: string | null; flow_title: string | null; output_path: string | null; result: JsonObject },
): boolean {
  const now = nowIso();
  return (
    db
      .prepare(
        `UPDATE provider_job SET status = 'SUCCEEDED', progress = 100, progress_message = 'done',
           media_id = @media_id, flow_title = @flow_title, output_path = @output_path, result = @result,
           lease_expires_at = NULL, updated_at = @now
         WHERE id = @id AND status IN ${LIVE}`,
      )
      .run({ id, now, ...outcome, result: JSON.stringify(outcome.result) }).changes === 1
  );
}

/** Fail a job that has not finished. Returns false for terminal jobs. */
export function failQueueJob(db: Database, id: string, code: JobErrorCode, message: string): boolean {
  return (
    db
      .prepare(
        `UPDATE provider_job SET status = 'FAILED', error_code = @code, error_message = @message,
           lease_expires_at = NULL, updated_at = @now
         WHERE id = @id AND status IN ('QUEUED','CLAIMED','RUNNING')`,
      )
      .run({ id, code, message, now: nowIso() }).changes === 1
  );
}

/** Put a claimed job back in the queue. Refused once a submit intent exists. */
export function requeueQueueJob(db: Database, id: string): boolean {
  return (
    db
      .prepare(
        `UPDATE provider_job SET status = 'QUEUED', claimed_by = NULL, claimed_at = NULL, lease_expires_at = NULL,
           batch_id = NULL, progress = 0, progress_message = NULL, updated_at = @now
         WHERE id = @id AND status IN ${LIVE} AND submit_intent_at IS NULL`,
      )
      .run({ id, now: nowIso() }).changes === 1
  );
}

/** Drop the lease of a submitted job so it waits for reconciliation. */
export function releaseForReconcile(db: Database, id: string): void {
  db.prepare(
    `UPDATE provider_job SET claimed_by = NULL, lease_expires_at = NULL,
       progress_message = 'Outcome unknown; will be reconciled in Flow, never resubmitted', updated_at = @now
     WHERE id = @id AND status IN ${LIVE} AND submit_intent_at IS NOT NULL`,
  ).run({ id, now: nowIso() });
}

export function cancelQueueJob(db: Database, id: string): boolean {
  return (
    db
      .prepare(
        `UPDATE provider_job SET status = 'CANCELLED', error_code = 'CANCELLED', lease_expires_at = NULL, updated_at = @now
         WHERE id = @id AND (status = 'QUEUED' OR (status IN ${LIVE} AND submit_intent_at IS NULL))`,
      )
      .run({ id, now: nowIso() }).changes === 1
  );
}

/**
 * Cancel a submitted job that is still rendering in Flow: the queue stops
 * waiting for it and ignores its result. Flow may still make (and charge) it.
 */
export function cancelSubmittedJob(db: Database, id: string): boolean {
  return (
    db
      .prepare(
        `UPDATE provider_job SET status = 'CANCELLED', error_code = 'CANCELLED',
           error_message = 'Cancelled while rendering in Flow; the result, if any, stays in Flow',
           lease_expires_at = NULL, updated_at = @now
         WHERE id = @id AND status = 'RUNNING' AND submit_intent_at IS NOT NULL AND batch_id IS NULL`,
      )
      .run({ id, now: nowIso() }).changes === 1
  );
}

/** Single (non-batch) jobs whose click may have happened but whose outcome is unknown. */
export function jobsNeedingReconcile(db: Database): QueueJob[] {
  const rows = db
    .prepare(
      `SELECT * FROM provider_job
       WHERE status IN ${LIVE} AND submit_intent_at IS NOT NULL AND batch_id IS NULL
       ORDER BY created_at, rowid`,
    )
    .all() as QueueJobRow[];
  return rows.map(toJob);
}

/** Live jobs that never reached a submit intent: safe to queue again. */
export function liveJobsWithoutIntent(db: Database): QueueJob[] {
  const rows = db
    .prepare(`SELECT * FROM provider_job WHERE status IN ${LIVE} AND submit_intent_at IS NULL ORDER BY created_at, rowid`)
    .all() as QueueJobRow[];
  return rows.map(toJob);
}

/**
 * A person asked to look again for a failed job that reached Flow (its submit
 * intent is recorded): it becomes live without a worker, so the dispatcher
 * reconciles it against Flow and never submits it again.
 */
export function reopenSubmittedJob(db: Database, id: string): boolean {
  return (
    db
      .prepare(
        `UPDATE provider_job SET status = 'RUNNING', error_code = NULL, error_message = NULL, claimed_by = NULL,
           lease_expires_at = NULL, progress_message = 'reopened for reconcile', updated_at = @now
         WHERE id = @id AND status = 'FAILED' AND submit_intent_at IS NOT NULL`,
      )
      .run({ id, now: nowIso() }).changes === 1
  );
}
