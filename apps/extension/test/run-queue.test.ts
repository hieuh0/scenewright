// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { ExtensionMessage } from '@scenewright/shared';
import type { ContentRequest } from '../src/runtime-messages.js';
import { Aborted, type Decision, type DownloadResult } from '../src/content/driver-host.js';
import { RunQueue, hostForRun, type Run } from '../src/content/run-queue.js';
import { FlowPage, type Clock } from '../src/flow/flow-page.js';
import { labelsFor } from '../src/flow/labels.js';

const JOB = { job_id: 'job-1', batch_id: null };
const NEXT = { job_id: 'job-2', batch_id: null };

/** Real timers, kept short: the runs below interleave only through their waits. */
const realClock: Clock = { sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: () => Date.now() };

/**
 * A content document whose requests to the background are recorded and
 * answered at once, or never for the kinds listed in `unanswered`.
 */
function contentDoc(options: { unanswered?: ContentRequest['kind'][] } = {}) {
  const asked: ContentRequest[] = [];
  const ask = <T>(request: ContentRequest): Promise<T> => {
    asked.push(request);
    if (options.unanswered?.includes(request.kind)) return new Promise<T>(() => undefined);
    const answer = request.kind === 'submit-intent' || request.kind === 'send-intent' ? { allowed: true, reason: null } : { ok: true };
    return Promise.resolve(answer as T);
  };
  const clock: Clock = { sleep: () => Promise.resolve(), now: () => 0 };
  return {
    asked,
    host: (run: Run, base: Clock = clock) => hostForRun(run, { clock: base, doc: 'doc-1', ask }),
  };
}

const failed: ExtensionMessage = { type: 'job.failed', job_id: 'job-1', code: 'TIMEOUT', message: 'late', failure_text: null };
const intent: Extract<ExtensionMessage, { type: 'job.submit_intent' }> = {
  type: 'job.submit_intent',
  job_id: 'job-1',
  visible_cost: 5,
  model_label: null,
  known_media_ids: [],
};

describe('runs in a Flow document', () => {
  it('runs units one at a time, and names the document, unit and run in every request', async () => {
    const d = contentDoc();
    const runs = new RunQueue();
    const order: string[] = [];
    let release = () => undefined as void;
    const first = runs.enqueue(JOB, async (run) => {
      order.push('job-1 start');
      await new Promise<void>((resolve) => (release = resolve));
      expect(await d.host(run).submitIntent(intent)).toEqual({ allowed: true, reason: null });
      await d.host(run).realClick('submit');
      d.host(run).send(failed);
      order.push('job-1 end');
    });
    runs.enqueue(NEXT, () => {
      order.push('job-2 start');
      return Promise.resolve();
    });
    await vi.waitFor(() => expect(order).toEqual(['job-1 start']));
    expect(runs.current?.ids).toEqual(JOB);
    release();
    await vi.waitFor(() => expect(order).toEqual(['job-1 start', 'job-1 end', 'job-2 start']));
    expect(d.asked).toEqual([
      { kind: 'submit-intent', doc: 'doc-1', message: intent },
      { kind: 'real-click', target: 'submit', doc: 'doc-1', ids: JOB, run: first.id },
      { kind: 'to-server', doc: 'doc-1', message: failed },
    ]);
  });

  it('stops an aborted run at its next Flow page wait, and starts the next unit only after it stopped', async () => {
    const d = contentDoc();
    const runs = new RunQueue({ graceMs: 1000, onStuck: () => expect.fail('the aborted run stopped in time') });
    const log: string[] = [];
    /** A driver whose steps each wait on the Flow page, as preparing the composer does. */
    const driver = (name: string) => async (run: Run) => {
      const host = d.host(run, realClock);
      const page = new FlowPage(document, labelsFor('en'), host.clock);
      try {
        for (let step = 0; step < 5; step += 1) {
          log.push(`${name} step ${step}`);
          await page.waitFor(() => false, 30, 10); // e.g. waiting for a menu that has not opened yet
        }
      } finally {
        log.push(`${name} stopped`);
      }
    };
    runs.enqueue(JOB, driver('A'));
    await vi.waitFor(() => expect(log).toContain('A step 1'));
    expect(runs.abort(JOB)).toBe(true);
    runs.enqueue(NEXT, driver('B'));
    await vi.waitFor(() => expect(log).toContain('B stopped'));
    expect(log).toEqual(['A step 0', 'A step 1', 'A stopped', 'B step 0', 'B step 1', 'B step 2', 'B step 3', 'B step 4', 'B stopped']);
  });

  it('keeps the next unit waiting, and reports the run stuck, when an aborted run does not stop in time', async () => {
    const runs = new RunQueue({ graceMs: 20, onStuck: (run) => stuck.push(run.ids.job_id ?? '') });
    const stuck: string[] = [];
    const started: string[] = [];
    let wake = () => undefined as void;
    runs.enqueue(JOB, () => new Promise<void>((resolve) => (wake = resolve))); // waits on something no abort reaches
    runs.enqueue(NEXT, () => {
      started.push('job-2');
      return Promise.resolve();
    });
    await vi.waitFor(() => expect(runs.current?.ids).toEqual(JOB));
    expect(runs.abort({ job_id: 'other', batch_id: null })).toBe(false); // an abort for another unit is ignored
    expect(runs.abort(JOB)).toBe(true);
    await vi.waitFor(() => expect(stuck).toEqual(['job-1']));
    expect(started).toEqual([]); // never overlaps the run that is still on the page
    wake();
    await vi.waitFor(() => expect(started).toEqual(['job-2']));
  });

  it('ends the requests of an aborted run at once, and lets nothing it does later get out', async () => {
    const d = contentDoc({ unanswered: ['submit-intent', 'download-wait', 'fetch-upload'] });
    const runs = new RunQueue();
    // Assigned when the run starts, below.
    let run!: Run;
    let decision!: Promise<Decision>;
    let download!: Promise<DownloadResult>;
    let upload!: Promise<ArrayBuffer>;
    runs.enqueue(JOB, (r) => {
      run = r;
      const host = d.host(r);
      decision = host.submitIntent(intent);
      download = host.download('image', () => Promise.resolve(), 90_000);
      upload = host.fetchUpload('http://127.0.0.1:8787/jobs/job-1/upload-file');
      return Promise.allSettled([decision, download, upload]).then(() => undefined);
    });
    await vi.waitFor(() => expect(d.asked.map((r) => r.kind)).toEqual(['submit-intent', 'download-begin', 'fetch-upload', 'download-wait']));
    expect(d.asked[1]).toEqual({ kind: 'download-begin', media: 'image', doc: 'doc-1', ids: JOB, run: run.id });
    runs.abort(JOB);
    // The background never answers these, yet the run stops: nothing holds the next unit back.
    expect(await decision).toEqual({ allowed: false, reason: 'the run was aborted' });
    await expect(download).rejects.toBeInstanceOf(Aborted);
    await expect(upload).rejects.toBeInstanceOf(Aborted);

    const asked = d.asked.length;
    const host = d.host(run);
    expect(host.isAborted()).toBe(true);
    host.send(failed);
    expect(await host.submitIntent(intent)).toEqual({ allowed: false, reason: 'the run was aborted' });
    expect(await host.sendIntent({ type: 'batch.send_intent', batch_id: 'b', visible_cost: null, known_media_ids: [] })).toMatchObject({ allowed: false });
    expect(await host.realClick('submit')).toMatchObject({ ok: false });
    expect(await host.realKey('Enter')).toMatchObject({ ok: false });
    await expect(host.download('video', () => Promise.resolve(), 1000)).rejects.toBeInstanceOf(Aborted);
    await expect(host.clock.sleep(1)).rejects.toBeInstanceOf(Aborted);
    expect(d.asked).toHaveLength(asked);
  });

  it('never starts a waiting unit that was aborted before its turn', async () => {
    const runs = new RunQueue();
    let release = () => undefined as void;
    runs.enqueue(JOB, () => new Promise<void>((resolve) => (release = resolve)));
    const started: string[] = [];
    runs.enqueue(NEXT, () => {
      started.push('job-2');
      return Promise.resolve();
    });
    runs.enqueue({ job_id: 'job-3', batch_id: null }, () => {
      started.push('job-3');
      return Promise.resolve();
    });
    expect(runs.abort(NEXT)).toBe(true);
    await vi.waitFor(() => expect(runs.current?.ids).toEqual(JOB));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started).toEqual([]); // job-3 still waits for job-1, the aborted job-2 does not skip it ahead
    release();
    await vi.waitFor(() => expect(started).toEqual(['job-3']));
  });
});
