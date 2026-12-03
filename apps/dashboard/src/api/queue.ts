import { z } from 'zod';
import { QueueConfigSchema, QueueJobSchema, QueuePauseSchema, type QueueJob, type QueuePause } from '@scenewright/shared';
import { request } from './client';

/*
 * Job queue endpoints (apps/server/src/routes/queue.ts). Responses are checked
 * against the shared schemas so a protocol drift shows up as a clear error in
 * the dashboard instead of a half-rendered page.
 *
 *   GET  /queue               pause, config, extension link, active work, counts
 *   POST /queue/pause         user pause (optional detail)
 *   POST /queue/resume        user-only, body { confirm: true }
 *   GET  /jobs?status&limit   newest jobs first
 *   POST /jobs/:id/cancel     cancel a job Flow does not have yet
 *   POST /jobs/:id/retry      run a failed or cancelled job again (new job)
 */

export type { QueueJob, QueuePause } from '@scenewright/shared';

export const QueueStatusSchema = z.object({
  pause: QueuePauseSchema,
  config: QueueConfigSchema,
  extension_connected: z.boolean(),
  active: z.object({ kind: z.enum(['job', 'batch']), id: z.string(), reconcile: z.boolean() }).nullable(),
  next_dispatch_at: z.string().nullable(),
  /** Job count per provider-job status; absent statuses mean zero. */
  counts: z.record(z.string(), z.number()),
});
export type QueueStatus = z.infer<typeof QueueStatusSchema>;

function parse<S extends z.ZodType>(schema: S, raw: unknown, what: string): z.output<S> {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`Unexpected ${what} response${issue ? ` at ${issue.path.join('.')}: ${issue.message}` : ''}`);
  }
  return result.data;
}

/** The most jobs the server returns in one list. */
export const JOB_LIST_LIMIT = 500;

export async function getQueueStatus(signal?: AbortSignal): Promise<QueueStatus> {
  return parse(QueueStatusSchema, await request<unknown>('GET', '/queue', undefined, signal), '/queue');
}

export async function listJobs(options: { status?: string; projectId?: string; limit?: number } = {}, signal?: AbortSignal): Promise<QueueJob[]> {
  const query = new URLSearchParams({ limit: String(options.limit ?? JOB_LIST_LIMIT) });
  if (options.status) query.set('status', options.status);
  if (options.projectId) query.set('project_id', options.projectId);
  return parse(z.array(QueueJobSchema), await request<unknown>('GET', `/jobs?${query.toString()}`, undefined, signal), '/jobs');
}

export async function pauseQueue(detail?: string): Promise<QueuePause> {
  const body = await request<unknown>('POST', '/queue/pause', detail ? { detail } : {});
  return parse(z.object({ pause: QueuePauseSchema }), body, '/queue/pause').pause;
}

/** Resume a paused queue. Only ever called from an explicit user click. */
export async function resumeQueue(): Promise<QueuePause> {
  const body = await request<unknown>('POST', '/queue/resume', { confirm: true });
  return parse(z.object({ pause: QueuePauseSchema }), body, '/queue/resume').pause;
}

export async function cancelJob(id: string): Promise<QueueJob> {
  return parse(QueueJobSchema, await request<unknown>('POST', `/jobs/${encodeURIComponent(id)}/cancel`, {}), 'cancel');
}

export async function retryJob(id: string, driver: 'agent' | 'click' = 'click'): Promise<QueueJob> {
  return parse(QueueJobSchema, await request<unknown>('POST', `/jobs/${encodeURIComponent(id)}/retry`, { driver }), 'retry');
}
