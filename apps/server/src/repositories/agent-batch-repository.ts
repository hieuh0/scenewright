import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { AgentBatchItemSpecSchema, type AgentBatchItemSpec, type FlowAspect } from '@scenewright/shared';
import { nowIso } from '../db/database.js';
import { parseJsonColumn } from './sql.js';

export type AgentBatchStatus = 'ASSIGNED' | 'SENT' | 'DOWNLOADING' | 'DONE' | 'FAILED';

export interface AgentBatch {
  id: string;
  project_id: string | null;
  status: AgentBatchStatus;
  message: string;
  items: AgentBatchItemSpec[];
  aspect: FlowAspect;
  claimed_by: string | null;
  lease_expires_at: string | null;
  send_intent_at: string | null;
  sent_at: string | null;
  known_media_ids: string[] | null;
  verification: Record<string, unknown> | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

type AgentBatchRow = Omit<AgentBatch, 'known_media_ids' | 'verification' | 'items'> & {
  items: string;
  known_media_ids: string | null;
  verification: string | null;
};

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');
const isItemList = (value: unknown): value is AgentBatchItemSpec[] =>
  AgentBatchItemSpecSchema.array().safeParse(value).success;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function toBatch(row: AgentBatchRow): AgentBatch {
  return {
    ...row,
    items: parseJsonColumn(row.items, isItemList) ?? [],
    known_media_ids: parseJsonColumn(row.known_media_ids, isStringArray),
    verification: parseJsonColumn(row.verification, isObject),
  };
}

export function insertAgentBatch(
  db: Database,
  input: { project_id: string | null; message: string; items: AgentBatchItemSpec[]; aspect: FlowAspect; worker: string; ttlSeconds: number },
): AgentBatch {
  const id = randomUUID();
  const now = nowIso();
  db.prepare(
    `INSERT INTO agent_batch (id, project_id, status, message, items, aspect, claimed_by, lease_expires_at, created_at, updated_at)
     VALUES (@id, @project_id, 'ASSIGNED', @message, @items, @aspect, @worker, @lease, @now, @now)`,
  ).run({
    id,
    now,
    project_id: input.project_id,
    message: input.message,
    items: JSON.stringify(input.items),
    aspect: input.aspect,
    worker: input.worker,
    lease: new Date(Date.now() + input.ttlSeconds * 1000).toISOString(),
  });
  const batch = getAgentBatch(db, id);
  if (!batch) throw new Error(`Batch ${id} vanished after write`);
  return batch;
}

export function getAgentBatch(db: Database, id: string): AgentBatch | undefined {
  const row = db.prepare('SELECT * FROM agent_batch WHERE id = ?').get(id) as AgentBatchRow | undefined;
  return row ? toBatch(row) : undefined;
}

export function listAgentBatches(db: Database, limit = 50): AgentBatch[] {
  const rows = db.prepare('SELECT * FROM agent_batch ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit) as AgentBatchRow[];
  return rows.map(toBatch);
}

/**
 * Record the send intent for the batch and every job in it, in one
 * transaction. Succeeds once: after that the message is never sent again.
 */
export function recordBatchSendIntent(db: Database, id: string, worker: string, knownMediaIds: string[]): boolean {
  return db.transaction(() => {
    const now = nowIso();
    const known = JSON.stringify(knownMediaIds);
    const changed = db
      .prepare(
        `UPDATE agent_batch SET send_intent_at = @now, known_media_ids = @known, updated_at = @now
         WHERE id = @id AND claimed_by = @worker AND status = 'ASSIGNED' AND send_intent_at IS NULL`,
      )
      .run({ id, worker, now, known }).changes;
    if (changed !== 1) return false;
    db.prepare(
      `UPDATE provider_job SET status = 'RUNNING', submit_intent_at = @now, known_media_ids = @known, progress = 1,
         progress_message = 'Flow Agent send intent recorded; reconcile before any other send', updated_at = @now
       WHERE batch_id = @id AND status = 'CLAIMED'`,
    ).run({ id, now, known });
    return true;
  })();
}

export function setAgentBatchStatus(
  db: Database,
  id: string,
  status: AgentBatchStatus,
  fields: { error_message?: string; verification?: Record<string, unknown>; sent?: boolean } = {},
): void {
  const now = nowIso();
  db.prepare(
    `UPDATE agent_batch SET status = @status,
       error_message = COALESCE(@error_message, error_message),
       verification = COALESCE(@verification, verification),
       sent_at = CASE WHEN @sent = 1 THEN @now ELSE sent_at END,
       lease_expires_at = CASE WHEN @status IN ('DONE','FAILED') THEN NULL ELSE lease_expires_at END,
       updated_at = @now
     WHERE id = @id`,
  ).run({
    id,
    status,
    now,
    error_message: fields.error_message ?? null,
    verification: fields.verification ? JSON.stringify(fields.verification) : null,
    sent: fields.sent ? 1 : 0,
  });
}

export function adoptAgentBatch(db: Database, id: string, worker: string | null, ttlSeconds: number): void {
  db.prepare('UPDATE agent_batch SET claimed_by = @worker, lease_expires_at = @lease, updated_at = @now WHERE id = @id').run({
    id,
    worker,
    lease: worker ? new Date(Date.now() + ttlSeconds * 1000).toISOString() : null,
    now: nowIso(),
  });
}

/** Batches whose message may have reached Flow Agent but were never closed. */
export function batchesNeedingReconcile(db: Database): AgentBatch[] {
  const rows = db
    .prepare(
      `SELECT * FROM agent_batch WHERE status IN ('ASSIGNED','SENT','DOWNLOADING') AND send_intent_at IS NOT NULL
       ORDER BY created_at, rowid`,
    )
    .all() as AgentBatchRow[];
  return rows.map(toBatch);
}

/** Open batches that never recorded a send intent (nothing reached Flow). */
export function openBatchesWithoutIntent(db: Database): AgentBatch[] {
  const rows = db
    .prepare(`SELECT * FROM agent_batch WHERE status = 'ASSIGNED' AND send_intent_at IS NULL`)
    .all() as AgentBatchRow[];
  return rows.map(toBatch);
}

/**
 * Reopen a finished batch whose message reached Flow (send intent recorded) so
 * the dispatcher reconciles it: its failed jobs become live again and nothing
 * is sent twice. Returns the number of jobs reopened, or null when the batch
 * was never sent.
 */
export function reopenSentBatch(db: Database, id: string): number | null {
  return db.transaction(() => {
    const now = nowIso();
    const changed = db
      .prepare(
        `UPDATE agent_batch SET status = 'SENT', claimed_by = NULL, lease_expires_at = NULL, updated_at = @now
         WHERE id = @id AND status IN ('FAILED','DONE') AND send_intent_at IS NOT NULL`,
      )
      .run({ id, now }).changes;
    if (changed !== 1) return null;
    return db
      .prepare(
        `UPDATE provider_job SET status = 'RUNNING', error_code = NULL, error_message = NULL, claimed_by = NULL,
           lease_expires_at = NULL, progress_message = 'reopened for reconcile', updated_at = @now
         WHERE batch_id = @id AND status = 'FAILED' AND submit_intent_at IS NOT NULL`,
      )
      .run({ id, now }).changes;
  })();
}
