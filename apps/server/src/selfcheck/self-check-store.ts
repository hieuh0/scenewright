import { randomUUID } from 'node:crypto';
import type { SelfCheckReport, SelfCheckResultBody } from '@scenewright/shared';

export type SelfCheckStatus = 'pending' | 'done' | 'expired';

export interface SelfCheckRecord {
  id: string;
  status: SelfCheckStatus;
  flow_project_url: string | null;
  /** Controls to press before reading the page (a survey). */
  open: string[];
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

  request(flowProjectUrl: string | null, open: string[] = []): SelfCheckRecord {
    const record: SelfCheckRecord = {
      id: randomUUID(),
      status: 'pending',
      flow_project_url: flowProjectUrl,
      open: [...open],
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

  /**
   * The pending request, waiting up to `waitMs` for one to appear. `signal`
   * ends the wait early (the caller went away), so a closed connection does
   * not hold one of the `maxWaiters` places until its timer runs out.
   */
  next(waitMs: number, signal?: AbortSignal): Promise<SelfCheckRecord | null> {
    const record = this.refresh();
    if (record?.status === 'pending') return Promise.resolve({ ...record });
    if (this.closed || waitMs <= 0 || signal?.aborted || this.waiters.size >= this.maxWaiters) return Promise.resolve(null);
    return new Promise((resolve) => {
      const done = (value: SelfCheckRecord | null) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.waiters.delete(done);
        resolve(value ? { ...value } : null);
      };
      const onAbort = () => done(null);
      const timer = setTimeout(() => done(null), waitMs);
      timer.unref();
      signal?.addEventListener('abort', onAbort, { once: true });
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
