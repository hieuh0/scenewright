import type { QueueJob } from '../api/queue';

export type JobGroup = 'waiting' | 'running' | 'succeeded' | 'failed' | 'cancelled';

/** Provider-job statuses grouped for display. */
export function jobGroup(status: QueueJob['status']): JobGroup {
  switch (status) {
    case 'QUEUED':
      return 'waiting';
    case 'CLAIMED':
    case 'RUNNING':
      return 'running';
    case 'SUCCEEDED':
      return 'succeeded';
    case 'FAILED':
      return 'failed';
    case 'CANCELLED':
      return 'cancelled';
  }
}

/** Group totals from the server's per-status counts (GET /queue `counts`). */
export function groupCounts(counts: Record<string, number>): Record<JobGroup, number> {
  const n = (status: string) => counts[status] ?? 0;
  return {
    waiting: n('QUEUED'),
    running: n('CLAIMED') + n('RUNNING'),
    succeeded: n('SUCCEEDED'),
    failed: n('FAILED'),
    cancelled: n('CANCELLED'),
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

export interface JobTarget {
  sceneId: string | null;
  /** Scene slot the result goes to (image or video). */
  slot: string | null;
  entityId: string | null;
  projectId: string | null;
  /** e.g. `thumbnail` for publishing jobs. */
  purpose: string | null;
}

/** What a job works on: `extra.target` (entity or scene slot) as the pipelines write it, else its project. */
export function jobTarget(job: QueueJob): JobTarget {
  const extra = record(job.extra);
  const target = record(extra?.target);
  return {
    sceneId: target?.type === 'scene' ? text(target.scene_id) : null,
    slot: target?.type === 'scene' ? text(target.slot) : null,
    entityId: target?.type === 'entity' ? text(target.entity_id) : null,
    projectId: job.project_id ?? text(extra?.project_id),
    purpose: text(extra?.purpose),
  };
}

export function byNewest(a: QueueJob, b: QueueJob): number {
  return b.updated_at.localeCompare(a.updated_at);
}
