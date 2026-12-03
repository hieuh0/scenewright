import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RestrictionKindSchema } from '@scenewright/shared';

/**
 * The report the extension's selector self-check sends back. It mirrors
 * `SelfCheckReport` in apps/extension/src/flow/self-check.ts; the server only
 * stores and shows it, so unknown extra fields are dropped and sizes capped.
 */
const ControlCheckSchema = z.object({
  key: z.string().min(1).max(100),
  group: z.enum(['composer', 'settings', 'agent', 'frames', 'results', 'menus']),
  need: z.enum(['required', 'optional']),
  status: z.enum(['found', 'missing', 'ambiguous', 'not_shown']),
  count: z.number().int().min(0).max(10_000),
  pattern: z.string().max(2000),
  note: z.string().max(500).nullable(),
});

export const SelfCheckReportSchema = z.object({
  checked_at: z.string().max(40),
  url: z.string().max(2000),
  on_project: z.boolean(),
  expected_project_url: z.string().max(2000).nullable(),
  on_detail_page: z.boolean(),
  settings_open: z.boolean(),
  agent_panel_open: z.boolean(),
  model_label: z.string().max(500).nullable(),
  result_count: z.number().int().min(0),
  restriction: z.object({ kind: RestrictionKindSchema, text: z.string().max(4000) }).nullable(),
  controls: z.array(ControlCheckSchema).max(100),
  ok: z.boolean(),
  summary: z.string().max(2000),
});
export type SelfCheckReport = z.infer<typeof SelfCheckReportSchema>;

/** Either a report, or why the extension could not produce one (no tab, unreachable content script). */
export const SelfCheckResultBodySchema = z
  .strictObject({
    report: SelfCheckReportSchema.nullable(),
    error: z.string().max(2000).nullable(),
  })
  .refine((body) => (body.report === null) !== (body.error === null), { message: 'Send a report or an error, not both' });
export type SelfCheckResultBody = z.infer<typeof SelfCheckResultBodySchema>;

export type SelfCheckStatus = 'pending' | 'done' | 'expired';

export interface SelfCheckRecord {
  id: string;
  status: SelfCheckStatus;
  flow_project_url: string | null;
  requested_at: string;
  completed_at: string | null;
  report: SelfCheckReport | null;
  error: string | null;
}

export class SelfCheckError extends Error {
  constructor(
    readonly statusCode: 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'SelfCheckError';
  }
}

export interface SelfCheckStoreOptions {
  /** A request nobody answered within this time is reported as expired. */
  expireMs?: number;
  /** Most long-poll waiters held open at once; more are answered "nothing pending" at once. */
  maxWaiters?: number;
  now?: () => number;
}

/**
 * Holds the latest self-check request in memory. Only one is meaningful at a
 * time: a new request replaces an unanswered one. The extension long-polls
 * `next()`; a person reads `latest()`.
 */
export class SelfCheckStore {
  private current: SelfCheckRecord | null = null;
  private readonly waiters = new Set<(record: SelfCheckRecord | null) => void>();
  private readonly expireMs: number;
  private readonly maxWaiters: number;
  private readonly now: () => number;
  private closed = false;

  constructor(options: SelfCheckStoreOptions = {}) {
    this.expireMs = options.expireMs ?? 90_000;
    this.maxWaiters = options.maxWaiters ?? 4;
    this.now = options.now ?? Date.now;
  }

  private refresh(): SelfCheckRecord | null {
    const record = this.current;
    if (record?.status === 'pending' && this.now() - Date.parse(record.requested_at) > this.expireMs) {
      record.status = 'expired';
      record.error = 'The extension did not answer; is the Scenewright extension enabled and connected?';
    }
    return record;
  }

  request(flowProjectUrl: string | null): SelfCheckRecord {
    const record: SelfCheckRecord = {
      id: randomUUID(),
      status: 'pending',
      flow_project_url: flowProjectUrl,
      requested_at: new Date(this.now()).toISOString(),
      completed_at: null,
      report: null,
      error: null,
    };
    this.current = record;
    for (const wake of this.waiters) wake(record);
    this.waiters.clear();
    return { ...record };
  }

  latest(): SelfCheckRecord | null {
    const record = this.refresh();
    return record ? { ...record } : null;
  }

  /** The pending request, waiting up to `waitMs` for one to appear. */
  next(waitMs: number): Promise<SelfCheckRecord | null> {
    const record = this.refresh();
    if (record?.status === 'pending') return Promise.resolve({ ...record });
    if (this.closed || waitMs <= 0 || this.waiters.size >= this.maxWaiters) return Promise.resolve(null);
    return new Promise((resolve) => {
      const done = (value: SelfCheckRecord | null) => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve(value ? { ...value } : null);
      };
      const timer = setTimeout(() => done(null), waitMs);
      timer.unref();
      this.waiters.add(done);
    });
  }

  complete(id: string, body: SelfCheckResultBody): SelfCheckRecord {
    const record = this.refresh();
    if (!record || record.id !== id) throw new SelfCheckError(404, 'Self-check request not found (a newer one may have replaced it)');
    if (record.status !== 'pending') throw new SelfCheckError(409, `Self-check request is already ${record.status}`);
    record.status = 'done';
    record.completed_at = new Date(this.now()).toISOString();
    record.report = body.report;
    record.error = body.error;
    return { ...record };
  }

  /** Release every long-poll waiter (server shutdown). */
  close(): void {
    this.closed = true;
    for (const wake of [...this.waiters]) wake(null);
    this.waiters.clear();
  }
}
