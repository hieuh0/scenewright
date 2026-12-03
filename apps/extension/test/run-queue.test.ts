import { describe, expect, it, vi } from 'vitest';
import type { ExtensionMessage } from '@scenewright/shared';
import type { ContentRequest } from '../src/runtime-messages.js';
import { RunQueue, hostForRun, type Run } from '../src/content/run-queue.js';

const JOB = { job_id: 'job-1', batch_id: null };
const NEXT = { job_id: 'job-2', batch_id: null };

/** A content document whose requests to the background are recorded and answered at once. */
function document() {
  const asked: ContentRequest[] = [];
  const ask = <T>(request: ContentRequest): Promise<T> => {
    asked.push(request);
    const answer = request.kind === 'submit-intent' || request.kind === 'send-intent' ? { allowed: true, reason: null } : { ok: true };
    return Promise.resolve(answer as T);
  };
  const clock = { sleep: () => Promise.resolve(), now: () => 0 };
  return { asked, host: (run: Run) => hostForRun(run, { clock, doc: 'doc-1', ask }) };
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
  it('runs units one at a time, and names the document and unit in every request', async () => {
    const d = document();
    const runs = new RunQueue();
    const order: string[] = [];
    let release = () => undefined as void;
    runs.enqueue(JOB, async (run) => {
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
      { kind: 'real-click', target: 'submit', doc: 'doc-1', ids: JOB },
      { kind: 'to-server', doc: 'doc-1', message: failed },
    ]);
  });

  it('abandons a hung run on abort: the next unit starts, and nothing the old run does later gets out', async () => {
    const d = document();
    const runs = new RunQueue();
    let hung: Run | null = null;
    let wake = () => undefined as void;
    runs.enqueue(JOB, async (run) => {
      hung = run;
      await new Promise<void>((resolve) => (wake = resolve)); // stuck, e.g. on a page that never answers
    });
    const started: string[] = [];
    runs.enqueue(NEXT, () => {
      started.push('job-2');
      return Promise.resolve();
    });
    await vi.waitFor(() => expect(hung).not.toBeNull());

    expect(runs.abort({ job_id: 'other', batch_id: null })).toBe(false); // an abort for another unit is ignored
    expect(hung!.aborted).toBe(false);
    expect(runs.abort(JOB)).toBe(true);
    await vi.waitFor(() => expect(started).toEqual(['job-2']));

    // The old run wakes up late: its result is dropped, and it can neither submit nor press anything.
    wake();
    const host = d.host(hung!);
    expect(host.isAborted()).toBe(true);
    host.send(failed);
    expect(await host.submitIntent(intent)).toEqual({ allowed: false, reason: 'the run was aborted' });
    expect(await host.sendIntent({ type: 'batch.send_intent', batch_id: 'b', visible_cost: null, known_media_ids: [] })).toMatchObject({ allowed: false });
    expect(await host.realClick('submit')).toMatchObject({ ok: false });
    expect(await host.realKey('Enter')).toMatchObject({ ok: false });
    expect(d.asked).toEqual([]);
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
