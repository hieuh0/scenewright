import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExtensionMessage, Project, ProviderJobKind } from '@scenewright/shared';
import { QueueCoordinator } from '../src/queue/coordinator.js';
import { insertQueueJob } from '../src/repositories/queue-job-repository.js';
import { FakeExtension, createQueueTestEnv, getJob, observed, seedProject, uuid, writePng, type QueueTestEnv } from './queue-helpers.js';

const DELAY_MS = 20_000;
const VEO = 'Veo 3.1 - Lite';

let env: QueueTestEnv;
let project: Project;
let queue: QueueCoordinator;
/** The coordinator's clock: moved by hand, so the pause between submits is exact. */
let now: number;

async function setUp(config: Record<string, unknown> = {}): Promise<void> {
  env = await createQueueTestEnv({
    max_in_flight: 4,
    min_delay_s: DELAY_MS / 1000,
    max_delay_s: DELAY_MS / 1000,
    credit_cost_estimates: { [VEO]: 10, 'Nano Banana Pro': 0 },
    ...config,
  });
  ({ project } = await seedProject(env.app));
  now = 1_000_000;
  // Its own coordinator, so the clock and the video check can be stubbed; the app's own one never gets a connection.
  queue = new QueueCoordinator(env.app.db, {
    outputRoot: env.output,
    serverBaseUrl: 'http://127.0.0.1:8787',
    now: () => now,
    random: () => 0,
    validateVideo: () => Promise.resolve({ width: 720, height: 1280, duration_s: 8, has_audio: true }),
  });
}

beforeEach(async () => setUp());
afterEach(async () => {
  queue.close();
  await env.cleanup();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function connect(id: string): Promise<FakeExtension> {
  const ext = new FakeExtension(id);
  queue.connect(ext);
  await queue.receive(ext, { type: 'hello', extension_version: '0.1.0', flow_tab_url: null });
  await settle();
  return ext;
}

function queueJobs(prompts: string[], options: { kind?: ProviderJobKind; projectId?: string; model?: string } = {}): string[] {
  const kind = options.kind ?? 't2v';
  const video = kind === 'image' || kind === 'edit_image' ? null : { mode: 'text', duration_s: 8, resolution: '720p', start: null, end: null };
  return prompts.map(
    (prompt) =>
      insertQueueJob(env.app.db, {
        kind,
        driver: 'click',
        prompt,
        orientation: 'VERTICAL',
        project_id: options.projectId ?? project.id,
        extra: { model_label: options.model ?? (video ? VEO : 'Nano Banana Pro'), video },
      }).id,
  );
}

/** Advance the clock and wake the dispatcher. */
async function advance(ms: number): Promise<void> {
  now += ms;
  queue.kick();
  await settle();
}

const send = (ext: FakeExtension, message: ExtensionMessage) => queue.receive(ext, message);

/** The extension's part of a hand-off job: intent, real click, Flow took it. */
async function submit(ext: FakeExtension, jobId: string, cost: number | null = null): Promise<void> {
  await send(ext, { type: 'job.submit_intent', job_id: jobId, visible_cost: cost, model_label: null, known_media_ids: [uuid(90)] });
  await send(ext, { type: 'job.submitted', job_id: jobId, accepted: true });
  await settle();
}

const assigned = (ext: FakeExtension) => ext.of('job.assign').map((m) => m.job.job_id);
const lastCollect = (ext: FakeExtension) => ext.of('jobs.collect').at(-1)!.collect;

/** A collect pass that found `found` (job id -> media number) and nothing else; `complete`: it looked everywhere. */
const answered = new Set<string>();

async function collect(ext: FakeExtension, found: [string, number][] = [], complete = true): Promise<void> {
  const pass = lastCollect(ext);
  answered.add(pass.collect_id);
  for (const [jobId, n] of found) {
    const kind = pass.items.find((item) => item.job_id === jobId)?.kind;
    const file = kind === 'image' ? writePng(join(env.downloads, `r${n}.png`), 768, 1376) : join(env.downloads, `r${n}.mp4`);
    if (kind !== 'image') writeFileSync(file, 'mp4');
    await send(ext, { type: 'job.downloaded', job_id: jobId, collect_id: pass.collect_id, media: observed(n, { prompt: null }), file_path: file });
  }
  await send(ext, { type: 'collect.done', collect_id: pass.collect_id, matched_ids: found.map(([, n]) => uuid(n)), unmatched_ids: [], complete });
  await settle();
}

/** Answer, empty, a collect pass the coordinator started and the test did not answer yet. */
async function answerPending(ext: FakeExtension): Promise<void> {
  const pass = ext.of('jobs.collect').at(-1);
  if (pass && !answered.has(pass.collect.collect_id)) await collect(ext);
}

/** Run one submit after the pause, answering the collect passes that run meanwhile. */
async function nextSubmit(ext: FakeExtension): Promise<string | undefined> {
  const before = ext.of('job.assign').length;
  await answerPending(ext);
  await advance(DELAY_MS);
  await answerPending(ext);
  return ext.of('job.assign').length > before ? assigned(ext).at(-1) : undefined;
}

describe('pipelined click jobs', () => {
  it('keeps four videos rendering at once, a pause apart, and submits the fifth once one is collected', async () => {
    const jobs = queueJobs(['Pip waves', 'Mira steers', 'The harbor at dawn', 'Gulls over the pier', 'Rain on the deck']);
    const ext = await connect('ext-1');
    expect(assigned(ext)).toEqual([jobs[0]]);
    expect(ext.of('job.assign')[0]!.job.handoff).toBe(true);
    const submittedAt: number[] = [];
    await submit(ext, jobs[0]!);
    submittedAt.push(now);

    // Within the pause nothing else is submitted, even though Flow is free; a collect pass may run.
    await advance(DELAY_MS - 1000);
    expect(ext.of('jobs.collect')).toHaveLength(1);
    await collect(ext);
    expect(assigned(ext)).toEqual([jobs[0]]);
    await advance(1000);
    expect(assigned(ext)).toEqual(jobs.slice(0, 2));
    await submit(ext, jobs[1]!);
    submittedAt.push(now);

    for (const job of jobs.slice(2, 4)) {
      expect(await nextSubmit(ext)).toBe(job);
      expect(ext.of('job.assign').at(-1)!.job.handoff).toBe(true);
      await submit(ext, job);
      submittedAt.push(now);
    }
    expect(submittedAt.map((t, i) => (i ? t - submittedAt[i - 1]! : 0))).toEqual([0, DELAY_MS, DELAY_MS, DELAY_MS]);
    expect(queue.status().in_flight.map((j) => j.job_id)).toEqual(jobs.slice(0, 4));

    // Four render: the fifth waits however long the pause has been.
    expect(await nextSubmit(ext)).toBeUndefined();
    expect(await nextSubmit(ext)).toBeUndefined();

    // A collect pass brings the second one home; the fifth goes out next.
    await advance(15_000);
    expect(lastCollect(ext).items.map((i) => i.job_id)).toEqual(jobs.slice(0, 4));
    await collect(ext, [[jobs[1]!, 2]]);
    expect(await getJob(env.app, jobs[1]!)).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(2) });
    expect(assigned(ext)).toEqual(jobs);
    expect(ext.of('job.assign').at(-1)!.job.handoff).toBe(true);

    // One intent per job, and never a second assignment.
    expect(new Set(assigned(ext)).size).toBe(5);
    expect(ext.of('job.submit_decision').filter((d) => d.allowed).map((d) => d.job_id)).toEqual(jobs.slice(0, 4));
    expect(ext.of('job.reconcile')).toHaveLength(0);
  });

  it('gives each job its own file when results arrive out of order', async () => {
    const jobs = queueJobs(['Pip waves', 'Mira steers', 'The harbor at dawn'], { kind: 'image' });
    const ext = await connect('ext-1');
    await submit(ext, jobs[0]!);
    for (const job of jobs.slice(1)) {
      expect(await nextSubmit(ext)).toBe(job);
      await submit(ext, job);
    }
    await advance(15_000);
    await collect(ext, [
      [jobs[2]!, 13],
      [jobs[0]!, 11],
      [jobs[1]!, 12],
    ]);
    for (const [i, job] of jobs.entries()) {
      const done = await getJob(env.app, job);
      expect(done).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(11 + i) });
      expect(done.output_path).toContain(uuid(11 + i).slice(0, 8));
    }
    expect(queue.status().in_flight).toEqual([]);
  });

  it('holds a job whose prompt matches one rendering, and the queue behind it, until that one is done', async () => {
    const [first, twin, other] = queueJobs(['Pip waves', ' Pip   waves ', 'Mira steers']);
    const ext = await connect('ext-1');
    await submit(ext, first!);
    expect(await nextSubmit(ext)).toBeUndefined();
    expect(await nextSubmit(ext)).toBeUndefined();
    await advance(15_000);
    await collect(ext, [[first!, 1]]);
    expect(await getJob(env.app, first!)).toMatchObject({ status: 'SUCCEEDED' });
    expect(assigned(ext)).toEqual([first, twin]);
    await submit(ext, twin!);
    expect(await nextSubmit(ext)).toBe(other);
  });

  it('holds a job of another project until nothing renders', async () => {
    const second = await seedProject(env.app);
    const [mine] = queueJobs(['Pip waves']);
    const [theirs] = queueJobs(['Pip sails'], { projectId: second.project.id });
    const ext = await connect('ext-1');
    await submit(ext, mine!);
    expect(await nextSubmit(ext)).toBeUndefined();
    await advance(15_000);
    await collect(ext, [[mine!, 1]]);
    expect(assigned(ext)).toEqual([mine, theirs]);
  });

  it('runs an exclusive job alone, without hand-off, once nothing renders', async () => {
    const [video] = queueJobs(['Pip waves']);
    const [edit] = queueJobs(['Make it night'], { kind: 'edit_image' });
    const ext = await connect('ext-1');
    await submit(ext, video!);
    expect(await nextSubmit(ext)).toBeUndefined();
    await advance(15_000);
    await collect(ext, [[video!, 1]]);
    expect(assigned(ext)).toEqual([video, edit]);
    expect(ext.of('job.assign')[1]!.job.handoff).toBeUndefined();
    // It holds the tab until its result: no collect pass and no other submit meanwhile.
    await send(ext, { type: 'job.submit_intent', job_id: edit!, visible_cost: 0, model_label: null, known_media_ids: [] });
    await send(ext, { type: 'job.submitted', job_id: edit!, accepted: true });
    await advance(60_000);
    expect(queue.status().active).toMatchObject({ kind: 'job', id: edit });
  });

  it('reconciles an exclusive job of unknown outcome only once nothing renders in Flow', async () => {
    const [video] = queueJobs(['Pip waves']);
    const ext = await connect('ext-1');
    await submit(ext, video!);
    // Meanwhile a person reopens an edit that reached Flow for a reconcile: its outcome is unknown.
    const [edit] = queueJobs(['Make it night'], { kind: 'edit_image' });
    env.app.db
      .prepare("UPDATE provider_job SET status = 'RUNNING', submit_intent_at = ?, known_media_ids = '[]' WHERE id = ?")
      .run(new Date().toISOString(), edit);
    await advance(DELAY_MS);
    expect(ext.of('job.reconcile')).toHaveLength(0);
    await collect(ext, [[video!, 1]]);
    expect(ext.of('job.reconcile').map((m) => m.job.job_id)).toEqual([edit]);
  });

  it('keeps the total credit cost of rendering jobs within max_credits_per_batch, refusing once and never asking again meanwhile', async () => {
    queue.close();
    await env.cleanup();
    await setUp({ max_credits_per_batch: 25 });
    const [a, b, priced, mystery] = queueJobs(['Pip waves', 'Mira steers', 'Gulls over the pier']).concat(
      queueJobs(['Rain on the deck'], { model: 'Mystery Model' }),
    );
    const ext = await connect('ext-1');
    await submit(ext, a!, 10);
    expect(await nextSubmit(ext)).toBe(b);
    await submit(ext, b!, 10);
    // 20 render; the estimate (10) of the next one would make 30.
    expect(await nextSubmit(ext)).toBeUndefined();
    await advance(15_000);
    await collect(ext, [[a!, 1]]);
    expect(assigned(ext)).toEqual([a, b, priced]);
    await submit(ext, priced!, 10);

    // No estimate for this model: Flow shows 10 only at the submit, which is refused before any click.
    expect(await nextSubmit(ext)).toBe(mystery);
    await send(ext, { type: 'job.submit_intent', job_id: mystery!, visible_cost: 10, model_label: null, known_media_ids: [] });
    expect(ext.of('job.submit_decision').at(-1)).toMatchObject({ job_id: mystery, allowed: false });
    expect(ext.of('job.submit_decision').at(-1)!.reason).toContain('max_credits_per_batch');
    expect(await getJob(env.app, mystery!)).toMatchObject({ status: 'QUEUED', submit_intent_at: null });
    for (let i = 0; i < 3; i += 1) expect(await nextSubmit(ext)).toBeUndefined();
    expect(assigned(ext).filter((id) => id === mystery)).toHaveLength(1);

    await advance(15_000);
    await collect(ext, [[b!, 2]]);
    expect(await getJob(env.app, b!)).toMatchObject({ status: 'SUCCEEDED' });
    await advance(DELAY_MS);
    expect(assigned(ext).filter((id) => id === mystery)).toHaveLength(2);
    await submit(ext, mystery!, 10);
    expect(ext.of('job.submit_decision').filter((d) => d.job_id === mystery).map((d) => d.allowed)).toEqual([false, true]);
  });

  it('after a disconnect with three rendering, collects all three on reconnect and submits none again', async () => {
    const jobs = queueJobs(['Pip waves', 'Mira steers', 'The harbor at dawn', 'Rain on the deck']);
    const first = await connect('ext-1');
    await submit(first, jobs[0]!);
    for (const job of jobs.slice(1, 3)) {
      expect(await nextSubmit(first)).toBe(job);
      await submit(first, job);
    }
    queue.disconnect(first);
    await settle();
    for (const job of jobs.slice(0, 3)) expect(await getJob(env.app, job)).toMatchObject({ status: 'RUNNING', claimed_by: null });
    expect(queue.status().in_flight).toEqual([]);

    const second = await connect('ext-2');
    expect(second.of('job.assign')).toHaveLength(0);
    expect(second.of('job.reconcile')).toHaveLength(0);
    expect(second.of('jobs.collect')).toHaveLength(1);
    expect(lastCollect(second).items.map((i) => i.job_id)).toEqual(jobs.slice(0, 3));
    expect(lastCollect(second).items[0]!.known_media_ids).toEqual([uuid(90)]);
    await collect(second, [
      [jobs[0]!, 1],
      [jobs[1]!, 2],
      [jobs[2]!, 3],
    ]);
    for (const job of jobs.slice(0, 3)) expect((await getJob(env.app, job)).status).toBe('SUCCEEDED');
    // A stale run asking to submit one of them again is refused.
    await send(second, { type: 'job.submit_intent', job_id: jobs[0]!, visible_cost: null, model_label: null, known_media_ids: [] });
    expect(second.of('job.submit_decision').at(-1)).toMatchObject({ allowed: false });
    expect([...first.of('job.assign'), ...second.of('job.assign')].map((m) => m.job.job_id).filter((id) => id !== jobs[3])).toEqual(jobs.slice(0, 3));
  });

  it('fails a job past its deadline with TIMEOUT once a collect pass did not find it', async () => {
    queue.close();
    await env.cleanup();
    await setUp({ job_timeout_s: 60 });
    const [late, onTime] = queueJobs(['Pip waves', 'Mira steers']);
    const ext = await connect('ext-1');
    await submit(ext, late!);
    expect(await nextSubmit(ext)).toBe(onTime);
    await submit(ext, onTime!);
    await advance(41_000); // the first is 61 s old: a pass is due at once
    expect(ext.of('jobs.collect').length).toBeGreaterThan(0);
    await collect(ext);
    expect(await getJob(env.app, late!)).toMatchObject({ status: 'FAILED', error_code: 'TIMEOUT' });
    expect((await getJob(env.app, late!)).error_message).toContain('it may still appear in Flow');
    expect((await getJob(env.app, onTime!)).status).toBe('RUNNING');
    expect(queue.status().in_flight.map((j) => j.job_id)).toEqual([onTime]);
  });

  it('a Flow warning stops a collect pass; after resume the rendering jobs are collected again', async () => {
    const [job] = queueJobs(['Pip waves']);
    const ext = await connect('ext-1');
    await submit(ext, job!);
    await advance(15_000);
    const pass = lastCollect(ext);
    await send(ext, { type: 'warning', kind: 'unusual_activity', text: 'unusual activity', job_id: null, batch_id: null });
    expect(ext.of('abort').at(-1)).toMatchObject({ collect_id: pass.collect_id, job_id: null, batch_id: null });
    expect(queue.status()).toMatchObject({ active: null, pause: { paused: true } });
    expect(await getJob(env.app, job!)).toMatchObject({ status: 'RUNNING' });
    // A late result of the stopped pass is ignored.
    await send(ext, { type: 'collect.done', collect_id: pass.collect_id, matched_ids: [], unmatched_ids: [] });
    await advance(60_000);
    expect(ext.of('jobs.collect')).toHaveLength(1);

    await queue.resume();
    await settle();
    expect(ext.of('jobs.collect')).toHaveLength(2);
    await collect(ext, [[job!, 1]]);
    expect((await getJob(env.app, job!)).status).toBe('SUCCEEDED');
  });

  it('a cancelled rendering job is no longer waited for, and its late result is ignored', async () => {
    const [job, other] = queueJobs(['Pip waves', 'Mira steers']);
    const ext = await connect('ext-1');
    await submit(ext, job!);
    expect(await nextSubmit(ext)).toBe(other);
    await submit(ext, other!);
    await advance(15_000);
    expect(await queue.cancelJob(job!)).toBe(true);
    expect(await getJob(env.app, job!)).toMatchObject({ status: 'CANCELLED' });
    expect(queue.status().in_flight.map((j) => j.job_id)).toEqual([other]);
    await collect(ext, [[job!, 1]]);
    expect(await getJob(env.app, job!)).toMatchObject({ status: 'CANCELLED', media_id: null });
  });

  it('reports unmatched results so the next pass skips them, and remembers taken ones', async () => {
    const [a, b] = queueJobs(['Pip waves', 'Mira steers']);
    const ext = await connect('ext-1');
    await submit(ext, a!);
    expect(await nextSubmit(ext)).toBe(b);
    await submit(ext, b!);
    await advance(15_000);
    const pass = lastCollect(ext);
    const file = join(env.downloads, 'a.mp4');
    writeFileSync(file, 'mp4');
    await send(ext, { type: 'job.downloaded', job_id: a!, collect_id: pass.collect_id, media: observed(1), file_path: file });
    await send(ext, { type: 'collect.done', collect_id: pass.collect_id, matched_ids: [uuid(1)], unmatched_ids: [uuid(7)] });
    await advance(15_000);
    expect(lastCollect(ext).skip_ids.sort()).toEqual([uuid(1), uuid(7)].sort());
    expect(lastCollect(ext).items.map((i) => i.job_id)).toEqual([b]);
  });
  it('never gives a result another job already has to a later job with the same prompt; it waits for its own', async () => {
    const [first] = queueJobs(['Pip waves']);
    const ext = await connect('ext-1');
    await submit(ext, first!);
    await advance(15_000);
    await collect(ext, [[first!, 1]]);
    expect(await getJob(env.app, first!)).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(1) });

    // Regenerated with the same prompt: a pass hands the older result to the new job.
    const [again] = queueJobs(['Pip waves']);
    expect(await nextSubmit(ext)).toBe(again);
    await submit(ext, again!);
    await advance(15_000);
    expect(lastCollect(ext).skip_ids).toContain(uuid(1));
    await collect(ext, [[again!, 1]]);
    expect(await getJob(env.app, again!)).toMatchObject({ status: 'RUNNING' });
    expect(queue.status().in_flight.map((f) => f.job_id)).toEqual([again]);

    await advance(15_000);
    await collect(ext, [[again!, 2]]);
    expect(await getJob(env.app, again!)).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(2) });
    expect(await getJob(env.app, first!)).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(1) });
  });
});

describe('telling results apart and keeping the ceilings (review)', () => {
  it('a cancelled or timed-out job keeps blocking overlapping prompts, so its late result is never taken for another job', async () => {
    const [cancelled, longer, other] = queueJobs(['a cat', 'a cat on a mat', 'a dog barks']);
    const ext = await connect('ext-1');
    await submit(ext, cancelled!);
    const cancelledAt = now;
    expect(await queue.cancelJob(cancelled!)).toBe(true);
    // "a cat on a mat" shows "a cat" too: it waits, and so does the queue behind it.
    for (let i = 0; i < 3; i += 1) expect(await nextSubmit(ext)).toBeUndefined();
    expect(assigned(ext)).toEqual([cancelled]);
    // GET /queue tells when the held job may go.
    expect(queue.status().next_dispatch_at).toBe(new Date(cancelledAt + 15 * 60 * 1000).toISOString());
    await advance(15 * 60 * 1000);
    expect(assigned(ext)).toEqual([cancelled, longer]);
    await submit(ext, longer!);
    expect(await nextSubmit(ext)).toBe(other);
  });

  it('a pass that could not look everywhere does not time jobs out, until long after their deadline', async () => {
    queue.close();
    await env.cleanup();
    await setUp({ job_timeout_s: 60 });
    const [job] = queueJobs(['Pip waves']);
    const ext = await connect('ext-1');
    await submit(ext, job!);
    await advance(61_000);
    const pass = lastCollect(ext);
    await send(ext, { type: 'collect.done', collect_id: pass.collect_id, matched_ids: [], unmatched_ids: [], complete: false, error: 'Open the project in the Flow tab' });
    expect((await getJob(env.app, job!)).status).toBe('RUNNING');
    await advance(10 * 60 * 1000);
    await collect(ext, [], false);
    expect(await getJob(env.app, job!)).toMatchObject({ status: 'FAILED', error_code: 'TIMEOUT' });
  });

  it('ignores results from a collect pass that is not the running one', async () => {
    const [job] = queueJobs(['Pip waves']);
    const ext = await connect('ext-1');
    await submit(ext, job!);
    await advance(15_000);
    const file = join(env.downloads, 'stale.mp4');
    writeFileSync(file, 'mp4');
    await send(ext, { type: 'job.failed', job_id: job!, collect_id: 'old-pass', code: 'DOWNLOAD_FAILED', message: 'not running', failure_text: null });
    await send(ext, { type: 'job.downloaded', job_id: job!, media: observed(1), file_path: file });
    expect((await getJob(env.app, job!)).status).toBe('RUNNING');
  });

  it('counts the approved cost of jobs adopted after a disconnect, so the ceiling still holds', async () => {
    queue.close();
    await env.cleanup();
    await setUp({ max_credits_per_batch: 25, credit_cost_estimates: {} });
    const [a, b, c] = queueJobs(['Pip waves', 'Mira steers', 'Gulls over the pier']);
    const first = await connect('ext-1');
    await submit(first, a!, 10);
    expect(await nextSubmit(first)).toBe(b);
    await submit(first, b!, 10);
    queue.disconnect(first);
    await settle();
    const second = await connect('ext-2');
    await collect(second);
    // 20 render; the next one shows 10 at its submit: refused before any click.
    expect(await nextSubmit(second)).toBe(c);
    await send(second, { type: 'job.submit_intent', job_id: c!, visible_cost: 10, model_label: null, known_media_ids: [] });
    expect(second.of('job.submit_decision').at(-1)).toMatchObject({ job_id: c, allowed: false });
  });

  it('submits nothing more while an unknown outcome waits that collect passes will not reconcile', async () => {
    const [video, later] = queueJobs(['Pip waves', 'Mira steers']);
    const ext = await connect('ext-1');
    await submit(ext, video!);
    const [edit] = queueJobs(['Make it night'], { kind: 'edit_image' });
    env.app.db
      .prepare("UPDATE provider_job SET status = 'RUNNING', submit_intent_at = ?, known_media_ids = '[]' WHERE id = ?")
      .run(new Date().toISOString(), edit);
    expect(await nextSubmit(ext)).toBeUndefined();
    expect(assigned(ext)).not.toContain(later);
    await advance(15_000);
    await collect(ext, [[video!, 1]]);
    expect(ext.of('job.reconcile').map((m) => m.job.job_id)).toEqual([edit]);
  });
});

describe('"unusual activity" as the failure of one generation', () => {
  it('fails that job and pauses the whole queue once', async () => {
    const [job, other] = queueJobs(['Pip waves', 'Mira steers']);
    const ext = await connect('ext-1');
    await submit(ext, job!);
    await advance(15_000);
    const pass = lastCollect(ext);
    const notice = 'We noticed some unusual activity. Note that browser extensions that modify the page may cause issues.';
    await send(ext, { type: 'job.failed', job_id: job!, collect_id: pass.collect_id, code: 'FLOW_REJECTED', message: 'Flow reported the generation as failed', failure_text: notice });
    expect(await getJob(env.app, job!)).toMatchObject({ status: 'FAILED', error_code: 'FLOW_REJECTED' });
    expect(queue.status().pause).toMatchObject({ paused: true, reason: 'unusual_activity', job_id: job });
    expect(ext.of('abort').at(-1)).toMatchObject({ collect_id: pass.collect_id });
    await advance(DELAY_MS * 2);
    expect(assigned(ext)).toEqual([job]);
    expect((await getJob(env.app, other!)).status).toBe('QUEUED');
  });
});

describe('one job at a time (max_in_flight = 1)', () => {
  it('never hands a job off', async () => {
    queue.close();
    await env.cleanup();
    await setUp({ max_in_flight: 1 });
    queueJobs(['Pip waves', 'Mira steers']);
    const ext = await connect('ext-1');
    expect(ext.of('job.assign')[0]!.job.handoff).toBeUndefined();
    await submit(ext, ext.of('job.assign')[0]!.job.job_id);
    await advance(DELAY_MS * 3);
    expect(ext.of('job.assign')).toHaveLength(1);
    expect(ext.of('jobs.collect')).toHaveLength(0);
  });
});

