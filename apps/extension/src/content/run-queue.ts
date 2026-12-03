import type { Clock } from '../flow/flow-page.js';
import { sameUnit, type ContentRequest, type FetchUploadResponse, type UnitIds } from '../runtime-messages.js';
import { Aborted, type Decision, type DownloadResult, type DriverHost, type RealInputResult } from './driver-host.js';

const ABORTED = 'the run was aborted';

/** How long an aborted run gets to stop before the queue reports it stuck. Later work keeps waiting either way. */
export const ABORT_GRACE_MS = 3000;

let runCount = 0;

/** One unit of work handed to this document. */
export class Run {
  aborted = false;
  /** Names this run within its document, so the background can tell it from a later run of the same unit. */
  readonly id = `run-${++runCount}`;
  /** Settles when the run is aborted. */
  readonly abandoned: Promise<void>;
  /** Rejects with Aborted when the run is aborted; raced against the run's waits so they end at once. */
  readonly aborts: Promise<never>;
  private release: () => void = () => undefined;

  constructor(readonly ids: UnitIds) {
    this.abandoned = new Promise((resolve) => {
      this.release = resolve;
    });
    this.aborts = this.abandoned.then(() => {
      throw new Aborted(ABORTED);
    });
    this.aborts.catch(() => undefined); // only ever observed through a race
  }

  abort(): void {
    this.aborted = true;
    this.release();
  }

  /** Start `step` and return its result, unless the run is aborted before (then `step` never starts) or meanwhile: then Aborted. */
  async unlessAborted<T>(step: () => Promise<T>): Promise<T> {
    if (this.aborted) throw new Aborted(ABORTED);
    const value = await Promise.race([step(), this.aborts]);
    if (this.aborted) throw new Aborted(ABORTED);
    return value;
  }
}

/**
 * The run's own clock: every wait throws Aborted once the run is aborted, so
 * an aborted run stops at its next wait instead of driving the page on.
 */
export function clockForRun(run: Run, base: Clock): Clock {
  return {
    now: () => base.now(),
    sleep: async (ms) => {
      await run.unlessAborted(() => base.sleep(ms));
    },
  };
}

export interface RunQueueOptions {
  graceMs?: number;
  /** An aborted run did not stop within the grace period; later work keeps waiting for it. */
  onStuck?: (run: Run) => void;
}

/**
 * The runs of this document, strictly one at a time: a unit starts only once
 * the run before it has finished, even when that run was aborted. Its own
 * clock and host make an aborted run stop at its next wait or request; if it
 * still has not stopped after a short grace period it is reported stuck and
 * later work keeps waiting rather than overlapping it on the Flow page. The
 * server's progress deadline then takes care of the unit that waits.
 */
export class RunQueue {
  private tail: Promise<void> = Promise.resolve();
  /** Runs in progress or waiting, with the promise that settles when each is finished. */
  private readonly live = new Map<Run, Promise<void>>();
  private running: Run | null = null;
  private readonly graceMs: number;
  private readonly onStuck: (run: Run) => void;

  constructor(options: RunQueueOptions = {}) {
    this.graceMs = options.graceMs ?? ABORT_GRACE_MS;
    this.onStuck =
      options.onStuck ??
      ((run) => console.warn('Scenewright: an aborted run has not stopped; later work in this tab waits for it', run.ids));
  }

  /** The run in progress, or null (also null once it was aborted, even before it stopped). */
  get current(): Run | null {
    return this.running;
  }

  enqueue(ids: UnitIds, execute: (run: Run) => Promise<void>): Run {
    const run = new Run(ids);
    const done = this.tail.then(async () => {
      if (run.aborted) return;
      this.running = run;
      try {
        await execute(run);
      } catch (error) {
        if (!(error instanceof Aborted)) console.error('Scenewright driver error', error);
      } finally {
        if (this.running === run) this.running = null;
        this.live.delete(run);
      }
    });
    this.live.set(run, done);
    this.tail = done;
    return run;
  }

  /** Abort the runs (in progress or waiting) of the named unit only. Returns true if one matched. */
  abort(ids: UnitIds): boolean {
    let matched = false;
    for (const [run, done] of this.live) {
      if (!sameUnit(run.ids, ids)) continue;
      run.abort();
      this.live.delete(run);
      if (this.running === run) {
        this.running = null;
        this.watchStop(run, done);
      }
      matched = true;
    }
    return matched;
  }

  private watchStop(run: Run, done: Promise<void>): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), this.graceMs);
    });
    void Promise.race([done.then(() => false), late]).then((stuck) => {
      clearTimeout(timer);
      if (stuck) this.onStuck(run);
    });
  }
}

export interface RunHostDeps {
  /** The document's clock; each run waits on its own abort-aware clock built on it. */
  clock: Clock;
  /** This document's id, sent with every request so the background can check who asks. */
  doc: string;
  ask: <T>(request: ContentRequest) => Promise<T>;
}

/**
 * The driver host for one run. Its clock is the run's own (see clockForRun).
 * Once the run is aborted it reports nothing, is refused every submit, never
 * asks for real input, and its downloads and uploads end with Aborted, so an
 * abandoned run can neither end nor submit anything, and stops promptly.
 *
 * Real input is not cut short on the content side: the background checks the
 * run before every input event, and the run stays in the queue until that
 * input has ended, so no later run starts while a click is in flight.
 */
export function hostForRun(run: Run, deps: RunHostDeps): DriverHost {
  const { ask, doc } = deps;
  const unit = { doc, ids: run.ids, run: run.id };
  const refused: Decision = { allowed: false, reason: ABORTED };
  const refusedInput = (): Promise<RealInputResult> => Promise.resolve({ ok: false, code: 'DEBUGGER_FAILED', message: ABORTED });
  const inputFailed = (error: unknown): RealInputResult => ({ ok: false, code: 'DEBUGGER_FAILED', message: String(error) });
  const unreachable = (): Decision => ({ allowed: false, reason: 'background unreachable' });
  /** A decision asked while the run is live; refused once it is aborted, whatever the answer. */
  const decide = async (request: ContentRequest): Promise<Decision> => {
    if (run.aborted) return refused;
    try {
      return await run.unlessAborted(() => ask<Decision>(request).catch(unreachable));
    } catch {
      return refused;
    }
  };
  return {
    clock: clockForRun(run, deps.clock),
    send: (message) => {
      if (run.aborted) return;
      void ask({ kind: 'to-server', doc, message }).catch(() => undefined);
    },
    submitIntent: (message) => decide({ kind: 'submit-intent', doc, message }),
    sendIntent: (message) => decide({ kind: 'send-intent', doc, message }),
    realClick: (target) => (run.aborted ? refusedInput() : ask<RealInputResult>({ kind: 'real-click', target, ...unit }).catch(inputFailed)),
    realKey: (key) => (run.aborted ? refusedInput() : ask<RealInputResult>({ kind: 'real-key', key, ...unit }).catch(inputFailed)),
    async download(media, start, timeoutMs): Promise<DownloadResult> {
      const begun = await run.unlessAborted(() => ask<{ ok: boolean; error?: string }>({ kind: 'download-begin', media, ...unit }));
      if (!begun.ok) return { ok: false, error: begun.error ?? 'the download was refused' };
      await start();
      return run.unlessAborted(() => ask<DownloadResult>({ kind: 'download-wait', timeout_ms: timeoutMs, ...unit }));
    },
    async fetchUpload(url) {
      const response = await run.unlessAborted(() => ask<FetchUploadResponse>({ kind: 'fetch-upload', url }));
      if (!response.ok) throw new Error(`Upload file unavailable: ${response.error}`);
      return Uint8Array.from(atob(response.base64), (c) => c.charCodeAt(0)).buffer;
    },
    isAborted: () => run.aborted,
  };
}
