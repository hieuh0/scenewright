import type { Clock } from '../flow/flow-page.js';
import { sameUnit, type ContentRequest, type FetchUploadResponse, type UnitIds } from '../runtime-messages.js';
import type { Decision, DownloadResult, DriverHost, RealInputResult } from './driver-host.js';

/** One unit of work handed to this document. */
export class Run {
  aborted = false;
  /** Settles when the run is aborted, so a hung run stops holding back the next one. */
  readonly abandoned: Promise<void>;
  private release: () => void = () => undefined;

  constructor(readonly ids: UnitIds) {
    this.abandoned = new Promise((resolve) => {
      this.release = resolve;
    });
  }

  abort(): void {
    this.aborted = true;
    this.release();
  }
}

/**
 * The runs of this document, one at a time. A unit waits for the one before
 * it to finish, or to be aborted: an aborted run is abandoned, so even if it
 * hangs it no longer blocks later work, and whatever it still produces is
 * dropped by its host (see hostForRun).
 */
export class RunQueue {
  private tail: Promise<void> = Promise.resolve();
  private readonly live = new Set<Run>();
  private running: Run | null = null;

  /** The run in progress, or null. */
  get current(): Run | null {
    return this.running;
  }

  enqueue(ids: UnitIds, execute: (run: Run) => Promise<void>): Run {
    const run = new Run(ids);
    this.live.add(run);
    const previous = this.tail;
    const done = previous.then(async () => {
      if (run.aborted) return;
      this.running = run;
      try {
        await execute(run);
      } catch (error) {
        console.error('Scenewright driver error', error);
      } finally {
        if (this.running === run) this.running = null;
        this.live.delete(run);
      }
    });
    // Once aborted, this run no longer holds back the next one, but the runs before it still do.
    this.tail = Promise.race([done, run.abandoned.then(() => previous)]);
    return run;
  }

  /** Abort the runs (in progress or waiting) of the named unit only. Returns true if one matched. */
  abort(ids: UnitIds): boolean {
    let matched = false;
    for (const run of this.live) {
      if (!sameUnit(run.ids, ids)) continue;
      run.abort();
      this.live.delete(run);
      if (this.running === run) this.running = null;
      matched = true;
    }
    return matched;
  }
}

export interface RunHostDeps {
  clock: Clock;
  /** This document's id, sent with every request so the background can check who asks. */
  doc: string;
  ask: <T>(request: ContentRequest) => Promise<T>;
}

const ABORTED = 'the run was aborted';

/**
 * The driver host for one run. Once the run is aborted it reports nothing,
 * is refused every submit, and never asks for real input, so a late result
 * of an abandoned run can neither end nor submit anything.
 */
export function hostForRun(run: Run, deps: RunHostDeps): DriverHost {
  const { ask, doc } = deps;
  const refusedInput = (): Promise<RealInputResult> => Promise.resolve({ ok: false, code: 'DEBUGGER_FAILED', message: ABORTED });
  const inputFailed = (error: unknown): RealInputResult => ({ ok: false, code: 'DEBUGGER_FAILED', message: String(error) });
  const unreachable = (): Decision => ({ allowed: false, reason: 'background unreachable' });
  return {
    clock: deps.clock,
    send: (message) => {
      if (run.aborted) return;
      void ask({ kind: 'to-server', doc, message }).catch(() => undefined);
    },
    submitIntent: (message) =>
      run.aborted ? Promise.resolve({ allowed: false, reason: ABORTED }) : ask<Decision>({ kind: 'submit-intent', doc, message }).catch(unreachable),
    sendIntent: (message) =>
      run.aborted ? Promise.resolve({ allowed: false, reason: ABORTED }) : ask<Decision>({ kind: 'send-intent', doc, message }).catch(unreachable),
    realClick: (target) =>
      run.aborted ? refusedInput() : ask<RealInputResult>({ kind: 'real-click', target, doc, ids: run.ids }).catch(inputFailed),
    realKey: (key) => (run.aborted ? refusedInput() : ask<RealInputResult>({ kind: 'real-key', key, doc, ids: run.ids }).catch(inputFailed)),
    async download(media, start, timeoutMs): Promise<DownloadResult> {
      await ask({ kind: 'download-begin', media });
      await start();
      return ask<DownloadResult>({ kind: 'download-wait', timeout_ms: timeoutMs });
    },
    async fetchUpload(url) {
      const response = await ask<FetchUploadResponse>({ kind: 'fetch-upload', url });
      if (!response.ok) throw new Error(`Upload file unavailable: ${response.error}`);
      return Uint8Array.from(atob(response.base64), (c) => c.charCodeAt(0)).buffer;
    },
    isAborted: () => run.aborted,
  };
}
