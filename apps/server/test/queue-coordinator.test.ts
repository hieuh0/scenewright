import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity, Project, QueueJob, Scene } from '@scenewright/shared';
import { json } from './helpers.js';
import {
  FakeExtension,
  createQueueTestEnv,
  getJob,
  listJobs,
  observed,
  seedProject,
  seedVideo,
  uuid,
  writePng,
  type QueueTestEnv,
} from './queue-helpers.js';

let env: QueueTestEnv;
let project: Project;
let entities: Entity[];

beforeEach(async () => {
  env = await createQueueTestEnv();
  ({ project, entities } = await seedProject(env.app));
});
afterEach(async () => {
  await env.cleanup();
});

const entity = (name: string) => entities.find((e) => e.name === name) as Entity;

async function connect(id: string): Promise<FakeExtension> {
  const ext = new FakeExtension(id);
  env.app.queue.connect(ext);
  await env.app.queue.receive(ext, { type: 'hello', extension_version: '0.1.0', flow_tab_url: null });
  return ext;
}

async function queueReferences(driver: 'click' | 'agent', ids?: string[]): Promise<QueueJob[]> {
  const result = json<{ queued: QueueJob[] }>(
    await env.app.inject({
      method: 'POST',
      url: `/projects/${project.id}/reference-images`,
      payload: { driver, ...(ids ? { entity_ids: ids } : {}) },
    }),
    202,
  );
  return result.queued;
}

const submitIntent = (jobId: string, cost: number | null = 5) => ({
  type: 'job.submit_intent',
  job_id: jobId,
  visible_cost: cost,
  model_label: 'Nano Banana 3',
  known_media_ids: [uuid(90)],
});

/** Pip and Captain Mira get reference images in Flow. */
async function withReferences(): Promise<void> {
  const refs = await queueReferences('click', [entity('Pip').id, entity('Captain Mira').id]);
  const ext = await connect('ext-setup');
  for (const [index, job] of refs.entries()) {
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(index + 1));
    await env.app.queue.receive(ext, submitIntent(job.id));
    const file = writePng(join(env.downloads, `ref${index}.png`), 768, 1376);
    await env.app.queue.receive(ext, {
      type: 'job.downloaded',
      job_id: job.id,
      media: observed(10 + index, { title: index === 0 ? 'Fox wearing yellow raincoat standing' : 'Otter wearing jacket and cap' }),
      file_path: file,
    });
  }
  env.app.queue.disconnect(ext);
}

describe('extension link', () => {
  it('keeps an idle link connected on keepalive without sending anything back', async () => {
    const ext = await connect('ext-1');
    const before = ext.messages.length;
    await env.app.queue.receive(ext, { type: 'keepalive' });
    await env.app.queue.receive(ext, { type: 'keepalive' });
    expect(env.app.queue.status().extension_connected).toBe(true);
    expect(env.app.queue.status().pause.paused).toBe(false);
    expect(ext.messages.length).toBe(before);
    expect(ext.closed).toBeNull();
  });
});

describe('click jobs', () => {
  it('reconciles a job after the extension disconnects mid-job, without a second submit', async () => {
    const [job] = await queueReferences('click', [entity('Pip').id]);
    const first = await connect('ext-1');
    await vi.waitFor(() => expect(first.of('job.assign')).toHaveLength(1));
    expect(first.of('job.assign')[0]?.job).toMatchObject({
      job_id: job?.id,
      aspect: '9:16',
      flow_project_url: 'https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67',
    });

    await env.app.queue.receive(first, submitIntent(job!.id));
    expect(first.of('job.submit_decision')).toEqual([{ type: 'job.submit_decision', job_id: job!.id, allowed: true, reason: null }]);
    env.app.queue.disconnect(first); // the click may or may not have reached Flow

    await vi.waitFor(async () => expect((await getJob(env.app, job!.id)).claimed_by).toBeNull());
    expect(await getJob(env.app, job!.id)).toMatchObject({ status: 'RUNNING', known_media_ids: [uuid(90)] });

    const second = await connect('ext-2');
    await vi.waitFor(() => expect(second.of('job.reconcile')).toHaveLength(1));
    expect(second.of('job.reconcile')[0]).toMatchObject({ known_media_ids: [uuid(90)], job: { job_id: job!.id } });
    expect(second.of('job.assign')).toHaveLength(0);

    // A stale extension trying to submit again is refused.
    await env.app.queue.receive(second, submitIntent(job!.id));
    expect(second.of('job.submit_decision')[0]).toMatchObject({ allowed: false });

    const file = writePng(join(env.downloads, 'Fox_in_raincoat_1a2b3c4d.png'), 768, 1376);
    await env.app.queue.receive(second, {
      type: 'job.downloaded',
      job_id: job!.id,
      media: observed(1, { title: 'Fox in raincoat' }),
      file_path: file,
    });
    const done = await getJob(env.app, job!.id);
    expect(done).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(1), flow_title: 'Fox in raincoat' });
    expect(done.output_path).toMatch(new RegExp(`^${env.output}/harbor_tales_${project.id.slice(0, 8)}/ref-`));
    expect(existsSync(done.output_path!)).toBe(true);
    const pip = json<Entity>(await env.app.inject({ method: 'GET', url: `/entities/${entity('Pip').id}` }), 200);
    expect(pip).toMatchObject({ media_id: uuid(1), reference_image_url: done.output_path });
    const assets = json<{ role: string; title: string }[]>(await env.app.inject({ method: 'GET', url: `/projects/${project.id}/flow-assets` }), 200);
    expect(assets).toEqual([expect.objectContaining({ role: 'reference', title: 'Fox in raincoat', media_id: uuid(1) })]);
    // Exactly one assignment ever went out for this job.
    expect([...first.of('job.assign'), ...second.of('job.assign')]).toHaveLength(1);
  });

  it('re-queues a job that never reached a submit intent and assigns it again', async () => {
    const [job] = await queueReferences('click', [entity('Pip').id]);
    const first = await connect('ext-1');
    await vi.waitFor(() => expect(first.of('job.assign')).toHaveLength(1));
    env.app.queue.disconnect(first);
    const second = await connect('ext-2');
    await vi.waitFor(() => expect(second.of('job.assign')).toHaveLength(1));
    expect(second.of('job.reconcile')).toHaveLength(0);
    expect((await getJob(env.app, job!.id)).status).toBe('CLAIMED');
  });

  it('runs one job at a time', async () => {
    const jobs = await queueReferences('click');
    expect(jobs).toHaveLength(3);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ext.of('job.assign')).toHaveLength(1);
    const current = ext.of('job.assign')[0]!.job.job_id;
    await env.app.queue.receive(ext, { type: 'job.failed', job_id: current, code: 'PREPARE_FAILED', message: 'composer missing', failure_text: null });
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(2));
    expect((await getJob(env.app, current)).status).toBe('FAILED');
    // No automatic retry: the failed job is not assigned again.
    expect(ext.of('job.assign')[1]!.job.job_id).not.toBe(current);
  });

  it('refuses a submit above the credit ceiling or with an unknown cost', async () => {
    const jobs = await queueReferences('click', [entity('Pip').id, entity('Captain Mira').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    await env.app.queue.receive(ext, submitIntent(jobs[0]!.id, 80));
    expect(ext.of('job.submit_decision')[0]).toMatchObject({ allowed: false });
    expect(ext.of('job.submit_decision')[0]!.reason).toContain('above the ceiling of 50');
    expect(await getJob(env.app, jobs[0]!.id)).toMatchObject({ status: 'FAILED', error_code: 'CREDIT_CEILING', submit_intent_at: null });

    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(2));
    await env.app.queue.receive(ext, { ...submitIntent(jobs[1]!.id, null), model_label: 'Some Unpriced Model' });
    expect(await getJob(env.app, jobs[1]!.id)).toMatchObject({ status: 'FAILED', error_code: 'CREDIT_COST_UNKNOWN' });
  });

  it('turns a policy rejection into UNSAFE_GENERATION with prompt-fix guidance and no retry', async () => {
    const [job] = await queueReferences('click', [entity('Pip').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    await env.app.queue.receive(ext, submitIntent(job!.id));
    await env.app.queue.receive(ext, { type: 'job.submitted', job_id: job!.id, accepted: true });
    await env.app.queue.receive(ext, {
      type: 'job.failed',
      job_id: job!.id,
      code: 'FLOW_REJECTED',
      message: 'result card failed',
      failure_text: 'This generation might violate our policies',
    });
    const failed = await getJob(env.app, job!.id);
    expect(failed.error_code).toBe('UNSAFE_GENERATION');
    expect(failed.error_message).toContain('three-quarter profile');
    expect((await listJobs(env.app)).filter((j) => j.status === 'QUEUED')).toHaveLength(0);
  });
});

describe('pause on a Flow warning', () => {
  it('pauses the whole queue, keeps remaining jobs pending, and only an explicit resume continues', async () => {
    const jobs = await queueReferences('click');
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const current = ext.of('job.assign')[0]!.job.job_id;

    await env.app.queue.receive(ext, {
      type: 'warning',
      kind: 'unusual_activity',
      text: 'We noticed unusual activity',
      job_id: current,
      batch_id: null,
    });
    expect(ext.of('queue.paused')[0]?.pause).toMatchObject({ paused: true, reason: 'unusual_activity', job_id: current });
    // The job had no submit intent, so it simply waits in the queue again; so do the others.
    for (const job of jobs) expect((await getJob(env.app, job.id)).status).toBe('QUEUED');
    const requests = env.app.db.prepare("SELECT status FROM request WHERE project_id = ?").all(project.id) as { status: string }[];
    expect(requests.every((r) => r.status === 'PENDING')).toBe(true);

    // Neither time, a new connection, a submit, nor a config change unpauses it.
    env.app.queue.kick();
    const again = await connect('ext-2');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(again.of('job.assign')).toHaveLength(0);
    expect(again.of('welcome')[0]?.pause.paused).toBe(true);
    await env.app.queue.receive(again, submitIntent(current));
    expect(again.of('job.submit_decision')[0]).toMatchObject({ allowed: false });
    json(await env.app.inject({ method: 'PATCH', url: '/queue/config', payload: { batch_size: 5 } }), 200);
    expect(json<{ pause: { paused: boolean } }>(await env.app.inject({ method: 'GET', url: '/queue' }), 200).pause.paused).toBe(true);

    // Resume needs an explicit confirmation.
    expect((await env.app.inject({ method: 'POST', url: '/queue/resume', payload: {} })).statusCode).toBe(400);
    json(await env.app.inject({ method: 'POST', url: '/queue/resume', payload: { confirm: true } }), 200);
    await vi.waitFor(() => expect(again.of('job.assign')).toHaveLength(1));
    expect(again.of('queue.resumed')).toHaveLength(1);
  });

  it('keeps a submitted job for reconciliation when the warning comes after the click', async () => {
    const [job] = await queueReferences('click', [entity('Pip').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    await env.app.queue.receive(ext, submitIntent(job!.id));
    await env.app.queue.receive(ext, { type: 'warning', kind: 'captcha', text: 'reCAPTCHA', job_id: job!.id, batch_id: null });
    expect(await getJob(env.app, job!.id)).toMatchObject({ status: 'RUNNING', claimed_by: null });
    json(await env.app.inject({ method: 'POST', url: '/queue/resume', payload: { confirm: true } }), 200);
    await vi.waitFor(() => expect(ext.of('job.reconcile')).toHaveLength(1));
    expect(ext.of('job.assign')).toHaveLength(1);
  });

  it('pauses and resumes from the user API', async () => {
    const paused = json<{ pause: { reason: string } }>(
      await env.app.inject({ method: 'POST', url: '/queue/pause', payload: { detail: 'lunch' } }),
      200,
    );
    expect(paused.pause).toMatchObject({ reason: 'user', detail: 'lunch' });
    await queueReferences('click', [entity('Pip').id]);
    const ext = await connect('ext-1');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ext.of('job.assign')).toHaveLength(0);
  });
});

describe('agent batches', () => {
  it('sends one composed message, verifies results, re-queues a missing prompt as click and flags extras', async () => {
    await withReferences();
    const { scenes } = await seedVideo(env.app, project.id, [
      { prompt: 'Pip waits on the pier', character_names: ['Pip'] },
      { prompt: 'Mira steers the boat', character_names: ['Captain Mira'] },
      { prompt: 'Pip and Mira shake hands', character_names: ['Pip', 'Captain Mira'] },
    ]);
    const queued = json<{ queued: QueueJob[]; skipped: unknown[] }>(
      await env.app.inject({ method: 'POST', url: `/videos/${scenes[0]!.video_id}/scene-images`, payload: { orientation: 'VERTICAL' } }),
      202,
    );
    expect(queued.skipped).toEqual([]);
    expect(queued.queued.map((j) => j.driver)).toEqual(['agent', 'agent', 'agent']);
    const prompts = queued.queued.map((j) => j.prompt);

    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('batch.assign')).toHaveLength(1));
    const batch = ext.of('batch.assign')[0]!.batch;
    expect(batch.items.map((i) => i.key)).toEqual(['P1', 'P2', 'P3']);
    expect(batch.message).toContain('Generate exactly 3 images');
    expect(batch.message).toContain('- Pip: "Fox wearing yellow raincoat standing"');
    expect(batch.message).toContain(`P3 [references: "Fox wearing yellow raincoat standing", "Otter wearing jacket and cap"]: ${prompts[2]}`);
    expect(ext.of('job.assign')).toHaveLength(0);

    await env.app.queue.receive(ext, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: null, known_media_ids: [uuid(10), uuid(11)] });
    expect(ext.of('batch.send_decision')[0]).toMatchObject({ allowed: true });
    // A second send is refused: the batch can only be reconciled from now on.
    await env.app.queue.receive(ext, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: null, known_media_ids: [] });
    expect(ext.of('batch.send_decision')[1]).toMatchObject({ allowed: false });
    await env.app.queue.receive(ext, { type: 'batch.sent', batch_id: batch.batch_id, accepted: true });

    // Flow Agent skipped P2, made P1 and P3, and added an image nobody asked for.
    await env.app.queue.receive(ext, {
      type: 'batch.observed',
      batch_id: batch.batch_id,
      agent_reply: "I've generated all 3 images.",
      timed_out: false,
      items: [
        observed(21, { prompt: prompts[0]!, ingredient_count: 1, title: 'Pip on the pier' }),
        observed(22, { prompt: prompts[2]!, ingredient_count: 2, title: 'Pip and Mira shake hands' }),
        observed(23, { prompt: 'A seagull on a post', ingredient_count: 0 }),
      ],
    });
    const download = ext.of('batch.download')[0]!;
    expect(download.items.map((i) => i.media_id)).toEqual([uuid(21), uuid(22)]);
    // The background finds, and if need be recovers, the project tab by this URL.
    expect(download.flow_project_url).toBe('https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67');

    const jobs = await listJobs(env.app);
    const missing = jobs.find((j) => j.id === batch.items[1]!.job_id)!;
    expect(missing).toMatchObject({ status: 'FAILED', error_code: 'VERIFICATION_FAILED' });
    const retry = jobs.find((j) => j.retry_of === missing.id)!;
    expect(retry).toMatchObject({ driver: 'click', status: 'QUEUED', prompt: prompts[1], request_id: missing.request_id });
    const assets = json<{ media_id: string; flag: string | null }[]>(
      await env.app.inject({ method: 'GET', url: `/projects/${project.id}/flow-assets` }),
      200,
    );
    expect(assets.find((a) => a.media_id === uuid(23))).toMatchObject({ flag: 'extra' });

    for (const [n, item] of download.items.entries()) {
      const file = writePng(join(env.downloads, `scene${n}.png`), 768, 1376);
      await env.app.queue.receive(ext, {
        type: 'job.downloaded',
        job_id: item.job_id,
        media: observed(0, { media_id: item.media_id }),
        file_path: file,
      });
    }
    await env.app.queue.receive(ext, { type: 'batch.done', batch_id: batch.batch_id });
    const batchRow = json<{ status: string; verification: { missing: string[] } }>(
      await env.app.inject({ method: 'GET', url: `/batches/${batch.batch_id}` }),
      200,
    );
    expect(batchRow).toMatchObject({ status: 'DONE', verification: { missing: ['P2'] } });
    const scene = json<Scene>(await env.app.inject({ method: 'GET', url: `/scenes/${scenes[0]!.id}` }), 200);
    expect(scene).toMatchObject({ vertical_image_status: 'COMPLETED', vertical_image_media_id: uuid(21) });

    // The re-queued prompt now runs through the click driver.
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    expect(ext.of('job.assign')[0]!.job).toMatchObject({ job_id: retry.id, prompt: prompts[1] });
  });

  it('reconciles a sent batch after a disconnect instead of sending it again', async () => {
    await withReferences();
    const { video } = await seedVideo(env.app, project.id, [{ prompt: 'Pip waits', character_names: ['Pip'] }]);
    json(await env.app.inject({ method: 'POST', url: `/videos/${video.id}/scene-images`, payload: { orientation: 'VERTICAL' } }), 202);
    const first = await connect('ext-1');
    await vi.waitFor(() => expect(first.of('batch.assign')).toHaveLength(1));
    const batch = first.of('batch.assign')[0]!.batch;
    await env.app.queue.receive(first, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: 0, known_media_ids: [] });
    env.app.queue.disconnect(first);
    const second = await connect('ext-2');
    await vi.waitFor(() => expect(second.of('batch.reconcile')).toHaveLength(1));
    expect(second.of('batch.assign')).toHaveLength(0);
    await env.app.queue.receive(second, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: 0, known_media_ids: [] });
    expect(second.of('batch.send_decision')[0]).toMatchObject({ allowed: false });
  });
});

describe('thumbnail jobs', () => {
  it('dispatches a thumbnail job with its project and the default model', async () => {
    const job = json<{ id: string }>(
      await env.app.inject({
        method: 'POST',
        url: `/projects/${project.id}/thumbnail-jobs`,
        payload: { prompt: 'A bold harbor thumbnail', driver: 'click' },
      }),
      201,
    );
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    expect(ext.of('job.assign')[0]!.job).toMatchObject({ job_id: job.id, aspect: '16:9', model_label: 'Nano Banana 3', ingredients: [] });
    expect(await getJob(env.app, job.id)).toMatchObject({ project_id: project.id, status: 'CLAIMED' });
  });

  it('sends the Flow references of the named characters', async () => {
    await withReferences();
    const job = json<{ id: string }>(
      await env.app.inject({
        method: 'POST',
        url: `/projects/${project.id}/thumbnail-jobs`,
        payload: { prompt: 'Pip on a poster', character_names: ['Pip'], driver: 'click' },
      }),
      201,
    );
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    expect(ext.of('job.assign')[0]!.job).toMatchObject({
      job_id: job.id,
      ingredients: [{ name: 'Pip', title: 'Fox wearing yellow raincoat standing' }],
    });
  });

  it('refuses a thumbnail job whose characters have no reference image yet', async () => {
    const response = await env.app.inject({
      method: 'POST',
      url: `/projects/${project.id}/thumbnail-jobs`,
      payload: { prompt: 'Pip on a poster', character_names: ['Pip'], driver: 'click' },
    });
    expect(response.statusCode).toBe(409);
    expect(response.body).toContain('no reference image');
    expect(await listJobs(env.app)).toEqual([]);
  });
});

describe('jobs written without the job repository', () => {
  it('adopts a raw row: project from extra, default model, no references', async () => {
    const now = new Date().toISOString();
    env.app.db
      .prepare(
        `INSERT INTO provider_job (id, provider, kind, driver, status, prompt, orientation, extra, created_at, updated_at)
         VALUES (?, 'flow', 'image', 'click', 'QUEUED', 'A raw poster', 'HORIZONTAL', ?, ?, ?)`,
      )
      .run(uuid(77), JSON.stringify({ project_id: project.id }), now, now);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    expect(ext.of('job.assign')[0]!.job).toMatchObject({ job_id: uuid(77), aspect: '16:9', model_label: 'Nano Banana 3', ingredients: [] });
    expect(await getJob(env.app, uuid(77))).toMatchObject({ project_id: project.id, status: 'CLAIMED' });
  });

  it('sends a job the fallbacks of its model, and notes the one Flow made it with', async () => {
    const now = new Date().toISOString();
    env.app.db
      .prepare(
        `INSERT INTO provider_job (id, provider, kind, driver, status, prompt, orientation, extra, created_at, updated_at)
         VALUES (?, 'flow', 'image', 'click', 'QUEUED', 'An old poster', 'HORIZONTAL', ?, ?, ?)`,
      )
      .run(uuid(78), JSON.stringify({ project_id: project.id, model_label: 'Nano Banana Pro' }), now, now);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    expect(ext.of('job.assign')[0]!.job).toMatchObject({ model_label: 'Nano Banana Pro', model_fallbacks: ['Nano Banana 3', 'Nano Banana 2.1'] });
    // This account offers neither Pro nor 3: the extension took 2.1 and says so in its intent.
    await env.app.queue.receive(ext, { ...submitIntent(uuid(78)), model_label: 'Nano Banana 2.1' });
    await vi.waitFor(() => expect(ext.of('job.submit_decision')).toEqual([expect.objectContaining({ allowed: true })]));
    const job = await getJob(env.app, uuid(78));
    expect(job.extra).toMatchObject({ model_used: 'Nano Banana 2.1' });
    expect(job.progress_message).toBe('Flow does not offer "Nano Banana Pro"; made with "Nano Banana 2.1" instead');
  });
});

describe('releasing work the extension stopped', () => {
  const status = async () =>
    json<{ active: { kind: string; id: string } | null; pause: { paused: boolean } }>(await env.app.inject({ method: 'GET', url: '/queue' }), 200);

  it('a user pause during prepare releases the job, and resume dispatches again', async () => {
    const [first] = await queueReferences('click', [entity('Pip').id, entity('Captain Mira').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    json(await env.app.inject({ method: 'POST', url: '/queue/pause', payload: {} }), 200);
    await env.app.queue.receive(ext, submitIntent(first!.id));
    expect(ext.of('job.submit_decision')[0]).toMatchObject({ allowed: false, reason: 'queue is paused' });
    expect(await getJob(env.app, first!.id)).toMatchObject({ status: 'QUEUED', claimed_by: null, submit_intent_at: null });
    expect((await status()).active).toBeNull();

    // The background's stale heartbeat must not bring the job back.
    await env.app.queue.receive(ext, { type: 'heartbeat', job_id: first!.id, batch_id: null });
    expect((await getJob(env.app, first!.id)).lease_expires_at).toBeNull();

    json(await env.app.inject({ method: 'POST', url: '/queue/resume', payload: { confirm: true } }), 200);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(2));
    expect((await status()).active).toMatchObject({ kind: 'job' });
  });

  it('a user pause during prepare releases the batch, and resume dispatches it again', async () => {
    await withReferences();
    const { video } = await seedVideo(env.app, project.id, [
      { prompt: 'Pip waits', character_names: ['Pip'] },
      { prompt: 'Mira steers', character_names: ['Captain Mira'] },
    ]);
    json(await env.app.inject({ method: 'POST', url: `/videos/${video.id}/scene-images`, payload: { orientation: 'VERTICAL' } }), 202);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('batch.assign')).toHaveLength(1));
    const batch = ext.of('batch.assign')[0]!.batch;
    json(await env.app.inject({ method: 'POST', url: '/queue/pause', payload: {} }), 200);
    await env.app.queue.receive(ext, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: null, known_media_ids: [] });
    expect(ext.of('batch.send_decision')[0]).toMatchObject({ allowed: false, reason: 'queue is paused' });
    expect(json<{ status: string }>(await env.app.inject({ method: 'GET', url: `/batches/${batch.batch_id}` }), 200).status).toBe('FAILED');
    for (const item of batch.items) expect((await getJob(env.app, item.job_id)).status).toBe('QUEUED');
    expect((await status()).active).toBeNull();

    json(await env.app.inject({ method: 'POST', url: '/queue/resume', payload: { confirm: true } }), 200);
    await vi.waitFor(() => expect(ext.of('batch.assign')).toHaveLength(2));
    expect(ext.of('batch.assign')[1]!.batch.items.map((i) => i.job_id)).toEqual(batch.items.map((i) => i.job_id));
  });

  it('a duplicate submit intent keeps the first submit running, with its lease, and never resubmits', async () => {
    const [first, second] = await queueReferences('click', [entity('Pip').id, entity('Captain Mira').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    await env.app.queue.receive(ext, submitIntent(first!.id));
    // A second run of the same job (e.g. after a service worker restart) asks again.
    await env.app.queue.receive(ext, submitIntent(first!.id));
    expect(ext.of('job.submit_decision')).toEqual([
      { type: 'job.submit_decision', job_id: first!.id, allowed: true, reason: null },
      { type: 'job.submit_decision', job_id: first!.id, allowed: false, reason: 'submit intent already recorded; the first submit stands', duplicate: true },
    ]);
    // The job stays the active unit: no release, no reconcile, nothing else dispatched.
    expect((await status()).active).toMatchObject({ kind: 'job', id: first!.id });
    expect(await getJob(env.app, first!.id)).toMatchObject({ status: 'RUNNING', claimed_by: 'ext-1' });
    // The background keeps heartbeating for it, and the lease follows.
    const lease = (await getJob(env.app, first!.id)).lease_expires_at;
    await new Promise((resolve) => setTimeout(resolve, 15));
    await env.app.queue.receive(ext, { type: 'heartbeat', job_id: first!.id, batch_id: null });
    expect((await getJob(env.app, first!.id)).lease_expires_at).not.toBe(lease);

    // The first run's result is taken as soon as it arrives, then the queue moves on.
    const file = writePng(join(env.downloads, 'pip.png'), 768, 1376);
    await env.app.queue.receive(ext, { type: 'job.downloaded', job_id: first!.id, media: observed(1, { title: 'Fox in raincoat' }), file_path: file });
    expect(await getJob(env.app, first!.id)).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(1) });
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(2));
    expect(ext.of('job.assign')[1]?.job.job_id).toBe(second!.id);
    expect(ext.of('job.reconcile')).toHaveLength(0);
  });

  it('a duplicate send intent keeps the sent batch active', async () => {
    await withReferences();
    const { video } = await seedVideo(env.app, project.id, [
      { prompt: 'Pip waits', character_names: ['Pip'] },
      { prompt: 'Mira steers', character_names: ['Captain Mira'] },
    ]);
    json(await env.app.inject({ method: 'POST', url: `/videos/${video.id}/scene-images`, payload: { orientation: 'VERTICAL' } }), 202);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('batch.assign')).toHaveLength(1));
    const batch = ext.of('batch.assign')[0]!.batch;
    const intent = { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: null, known_media_ids: [] };
    await env.app.queue.receive(ext, intent);
    await env.app.queue.receive(ext, intent);
    expect(ext.of('batch.send_decision').map((d) => [d.allowed, d.duplicate])).toEqual([
      [true, undefined],
      [false, true],
    ]);
    expect((await status()).active).toMatchObject({ kind: 'batch', id: batch.batch_id });
    expect(ext.of('batch.reconcile')).toHaveLength(0);
  });

  it('a heartbeat extends only the lease of the unit it names', async () => {
    const [first, second] = await queueReferences('click', [entity('Pip').id, entity('Captain Mira').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    await env.app.queue.receive(ext, submitIntent(first!.id, 80)); // above the ceiling: the job fails and the next one starts
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(2));
    const lease = (await getJob(env.app, second!.id)).lease_expires_at;
    await new Promise((resolve) => setTimeout(resolve, 15));
    await env.app.queue.receive(ext, { type: 'heartbeat', job_id: first!.id, batch_id: null });
    expect((await getJob(env.app, second!.id)).lease_expires_at).toBe(lease);
    await env.app.queue.receive(ext, { type: 'heartbeat', job_id: second!.id, batch_id: null });
    expect((await getJob(env.app, second!.id)).lease_expires_at).not.toBe(lease);
  });

  it('deleting the project of the running job stops it and moves on to other work', async () => {
    const [doomed] = await queueReferences('click', [entity('Pip').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    await env.app.queue.receive(ext, submitIntent(doomed!.id));

    const other = await seedProject(env.app);
    const queued = json<{ queued: QueueJob[] }>(
      await env.app.inject({ method: 'POST', url: `/projects/${other.project.id}/reference-images`, payload: { driver: 'click', entity_ids: [other.entities[0]!.id] } }),
      202,
    );
    json(await env.app.inject({ method: 'DELETE', url: `/projects/${project.id}` }), 200);
    await vi.waitFor(() => expect(ext.of('abort')).toEqual([expect.objectContaining({ job_id: doomed!.id })]));
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(2));
    expect(ext.of('job.assign')[1]!.job.job_id).toBe(queued.queued[0]!.id);
    // A late message about the deleted job changes nothing.
    await env.app.queue.receive(ext, { type: 'job.failed', job_id: doomed!.id, code: 'TIMEOUT', message: 'late', failure_text: null });
    expect((await status()).active).toMatchObject({ id: queued.queued[0]!.id });
  });

  it('the lease watchdog also drops a unit whose row is gone', async () => {
    // The watchdog interval starts with the app, so rebuild the app under fake intervals.
    await env.cleanup();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      env = await createQueueTestEnv();
      ({ project, entities } = await seedProject(env.app));
      const [doomed] = await queueReferences('click', [entity('Pip').id]);
      const ext = await connect('ext-1');
      await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
      env.app.db.prepare('DELETE FROM provider_job WHERE id = ?').run(doomed!.id);
      vi.advanceTimersByTime(30_000);
      await vi.waitFor(async () => expect((await status()).active).toBeNull());
      expect(ext.of('abort')).toEqual([expect.objectContaining({ job_id: doomed!.id })]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows why the extension is still waiting for a Flow tab on the job, and changes nothing else', async () => {
    const [job] = await queueReferences('click', [entity('Pip').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const reason = 'tab 7 is loading, not complete; waiting for it to finish loading';
    await env.app.queue.receive(ext, { type: 'work.waiting', job_id: job!.id, batch_id: null, reason });
    expect(await getJob(env.app, job!.id)).toMatchObject({ status: 'CLAIMED', progress_message: `waiting for the Flow tab: ${reason}` });
    // Another unit's diagnostics are ignored.
    await env.app.queue.receive(ext, { type: 'work.waiting', job_id: 'someone-else', batch_id: null, reason: 'x' });
    expect((await getJob(env.app, job!.id)).progress_message).toBe(`waiting for the Flow tab: ${reason}`);
    expect(ext.of('job.assign')).toHaveLength(1);
  });

  it('a Flow tab closed before the submit intent puts the job back in the queue and assigns it again', async () => {
    const [job] = await queueReferences('click', [entity('Pip').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    await env.app.queue.receive(ext, { type: 'work.lost', job_id: job!.id, batch_id: null, reason: 'tab_closed' });
    // Nothing reached Flow, so the same job is simply handed out again (to the next Flow tab).
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(2));
    expect(ext.of('job.assign')[1]!.job.job_id).toBe(job!.id);
    expect(ext.of('job.reconcile')).toHaveLength(0);
    expect(await getJob(env.app, job!.id)).toMatchObject({ status: 'CLAIMED', submit_intent_at: null });
  });

  it('a Flow tab closed after the submit intent only reconciles the job, never submits it again', async () => {
    const [job] = await queueReferences('click', [entity('Pip').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    await env.app.queue.receive(ext, submitIntent(job!.id));
    expect(ext.of('job.submit_decision')).toEqual([expect.objectContaining({ allowed: true })]);

    await env.app.queue.receive(ext, { type: 'work.lost', job_id: job!.id, batch_id: null, reason: 'tab_reloaded' });
    await vi.waitFor(() => expect(ext.of('job.reconcile')).toHaveLength(1));
    expect(ext.of('job.reconcile')[0]).toMatchObject({ job: { job_id: job!.id }, known_media_ids: [uuid(90)] });
    expect(ext.of('job.assign')).toHaveLength(1);
    expect((await status()).active).toMatchObject({ kind: 'job', id: job!.id, reconcile: true });

    // A second submit for it is refused: the reconcile run only looks for the result.
    await env.app.queue.receive(ext, submitIntent(job!.id));
    expect(ext.of('job.submit_decision').filter((d) => d.allowed)).toHaveLength(1);

    // Not found within the reconcile window: the job fails and tells the user to check Flow.
    await env.app.queue.receive(ext, {
      type: 'job.failed',
      job_id: job!.id,
      code: 'RECONCILE_NOT_FOUND',
      message: 'No result for this job in Flow; it was not resubmitted. Check Flow and retry manually if needed.',
      failure_text: null,
    });
    expect(await getJob(env.app, job!.id)).toMatchObject({ status: 'FAILED', error_code: 'RECONCILE_NOT_FOUND' });
    expect((await getJob(env.app, job!.id)).error_message).toContain('Check Flow');
    expect((await status()).active).toBeNull();
    expect(ext.of('job.assign')).toHaveLength(1);
  });

  it('ignores a lost-tab report about a unit that is no longer active', async () => {
    const [first] = await queueReferences('click', [entity('Pip').id, entity('Captain Mira').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    await env.app.queue.receive(ext, submitIntent(first!.id, 80)); // refused above the ceiling; the next job starts
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(2));
    const second = ext.of('job.assign')[1]!.job.job_id;
    await env.app.queue.receive(ext, { type: 'work.lost', job_id: first!.id, batch_id: null, reason: 'tab_closed' });
    expect((await status()).active).toMatchObject({ id: second });
    expect(await getJob(env.app, second)).toMatchObject({ status: 'CLAIMED', claimed_by: 'ext-1' });
  });

  it('a Flow tab lost while a sent batch runs reconciles the batch instead of sending it again', async () => {
    await withReferences();
    const { video } = await seedVideo(env.app, project.id, [
      { prompt: 'Pip waits', character_names: ['Pip'] },
      { prompt: 'Mira steers', character_names: ['Captain Mira'] },
    ]);
    json(await env.app.inject({ method: 'POST', url: `/videos/${video.id}/scene-images`, payload: { orientation: 'VERTICAL' } }), 202);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('batch.assign')).toHaveLength(1));
    const batch = ext.of('batch.assign')[0]!.batch;
    await env.app.queue.receive(ext, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'work.lost', job_id: null, batch_id: batch.batch_id, reason: 'tab_closed' });
    await vi.waitFor(() => expect(ext.of('batch.reconcile')).toHaveLength(1));
    expect(ext.of('batch.reconcile')[0]!.batch.batch_id).toBe(batch.batch_id);
    expect(ext.of('batch.assign')).toHaveLength(1);
  });

  it('moves a unit that only heartbeats, with no progress past its deadline, to reconciliation', async () => {
    // The watchdog interval starts with the app, so rebuild the app under a fake clock.
    await env.cleanup();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      env = await createQueueTestEnv({ job_timeout_s: 60 });
      ({ project, entities } = await seedProject(env.app));
      const [job] = await queueReferences('click', [entity('Pip').id]);
      const ext = await connect('ext-1');
      await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
      await env.app.queue.receive(ext, submitIntent(job!.id));
      const beat = () => env.app.queue.receive(ext, { type: 'heartbeat', job_id: job!.id, batch_id: null });
      // Deadline: job_timeout_s (60 s) plus a 5 minute margin since the last progress message.
      vi.advanceTimersByTime(240_000);
      await beat();
      await env.app.queue.receive(ext, { type: 'job.status', job_id: job!.id, percent: 40 }); // progress at 240 s
      vi.advanceTimersByTime(240_000);
      await beat(); // 480 s: 240 s since the last progress, within the deadline
      await vi.waitFor(async () => expect((await status()).active).toMatchObject({ id: job!.id, reconcile: false }));
      expect(ext.of('abort')).toHaveLength(0);

      // Heartbeats alone from here on: the lease stays valid, but the deadline passes.
      vi.advanceTimersByTime(90_000);
      await beat();
      vi.advanceTimersByTime(90_000); // 660 s: 420 s since the last progress
      await vi.waitFor(() => expect(ext.of('job.reconcile')).toHaveLength(1));
      expect(ext.of('abort')).toEqual([expect.objectContaining({ job_id: job!.id, reason: 'no progress for 360s' })]);
      expect(ext.of('job.reconcile')[0]!.job.job_id).toBe(job!.id);
      expect(ext.of('job.assign')).toHaveLength(1);
      expect(ext.of('job.submit_decision').filter((d) => d.allowed)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases a unit stalled before its submit intent back to the queue', async () => {
    await env.cleanup();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      env = await createQueueTestEnv({ job_timeout_s: 60 });
      ({ project, entities } = await seedProject(env.app));
      const [job] = await queueReferences('click', [entity('Pip').id]);
      const ext = await connect('ext-1');
      await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
      for (let t = 0; t < 4; t += 1) {
        vi.advanceTimersByTime(120_000);
        await env.app.queue.receive(ext, { type: 'heartbeat', job_id: job!.id, batch_id: null });
      }
      await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(2));
      expect(ext.of('abort')).toEqual([expect.objectContaining({ job_id: job!.id })]);
      expect(ext.of('job.reconcile')).toHaveLength(0);
      expect(await getJob(env.app, job!.id)).toMatchObject({ submit_intent_at: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails an unsubmitted job that stalls on its third claim instead of queueing it forever', async () => {
    await env.cleanup();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      env = await createQueueTestEnv({ job_timeout_s: 60 });
      ({ project, entities } = await seedProject(env.app));
      const [job] = await queueReferences('click', [entity('Pip').id]);
      const ext = await connect('ext-1');
      // The extension holds each claim (heartbeats) but its run never reports anything.
      for (let claim = 1; claim <= 3; claim += 1) {
        await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(claim));
        for (let t = 0; t < 4; t += 1) {
          vi.advanceTimersByTime(120_000);
          await env.app.queue.receive(ext, { type: 'heartbeat', job_id: job!.id, batch_id: null });
        }
      }
      await vi.waitFor(async () => expect(await getJob(env.app, job!.id)).toMatchObject({ status: 'FAILED', error_code: 'TIMEOUT', retry_count: 3 }));
      expect((await getJob(env.app, job!.id)).error_message).toContain('never moved forward');
      expect(ext.of('abort')).toHaveLength(3);
      expect(ext.of('job.assign')).toHaveLength(3);
      expect((await status()).active).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the deadline a batch started with when agent_timeout_s is lowered while it waits', async () => {
    await env.cleanup();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      env = await createQueueTestEnv({ agent_timeout_s: 3600 });
      ({ project, entities } = await seedProject(env.app));
      await withReferences();
      const { video } = await seedVideo(env.app, project.id, [{ prompt: 'Pip waits', character_names: ['Pip'] }]);
      json(await env.app.inject({ method: 'POST', url: `/videos/${video.id}/scene-images`, payload: { orientation: 'VERTICAL' } }), 202);
      const ext = await connect('ext-1');
      await vi.waitFor(() => expect(ext.of('batch.assign')).toHaveLength(1));
      const batch = ext.of('batch.assign')[0]!.batch;
      expect(batch.timeout_s).toBe(3600);
      await env.app.queue.receive(ext, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: null, known_media_ids: [] });
      await env.app.queue.receive(ext, { type: 'batch.sent', batch_id: batch.batch_id, accepted: true });

      // The user lowers the timeout while Flow Agent is still rendering.
      json(await env.app.inject({ method: 'PATCH', url: '/queue/config', payload: { agent_timeout_s: 600 } }), 200);
      // The waiting driver only heartbeats; 30 min is past the new limit (600 s + 5 min) but well inside the one it started with.
      for (let t = 0; t < 15; t += 1) {
        vi.advanceTimersByTime(120_000);
        await env.app.queue.receive(ext, { type: 'heartbeat', job_id: null, batch_id: batch.batch_id });
      }
      await vi.waitFor(async () => expect((await status()).active).toMatchObject({ id: batch.batch_id, reconcile: false }));
      expect(ext.of('abort')).toHaveLength(0);
      expect(ext.of('batch.reconcile')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a warning seen outside the running driver aborts the running unit', async () => {
    const [job] = await queueReferences('click', [entity('Pip').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    // The self-check reports a warning with no job attached.
    await env.app.queue.receive(ext, { type: 'warning', kind: 'unusual_activity', text: 'unusual activity', job_id: null, batch_id: null });
    expect(ext.of('abort')).toEqual([expect.objectContaining({ job_id: job!.id, reason: 'Flow warning (unusual_activity)' })]);
    expect((await status()).pause.paused).toBe(true);
  });
});

describe('agent batch timeouts and ceilings', () => {
  async function startBatch(prompts: string[]) {
    await withReferences();
    const { video } = await seedVideo(env.app, project.id, prompts.map((prompt) => ({ prompt, character_names: ['Pip'] })));
    json(await env.app.inject({ method: 'POST', url: `/videos/${video.id}/scene-images`, payload: { orientation: 'VERTICAL' } }), 202);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('batch.assign')).toHaveLength(1));
    return { ext, batch: ext.of('batch.assign')[0]!.batch };
  }

  async function finishDownloads(ext: FakeExtension, batchId: string, from: number): Promise<void> {
    const download = ext.of('batch.download').at(-1)!;
    for (const [n, item] of download.items.entries()) {
      const file = writePng(join(env.downloads, `late${from + n}.png`), 768, 1376);
      await env.app.queue.receive(ext, { type: 'job.downloaded', job_id: item.job_id, media: observed(0, { media_id: item.media_id }), file_path: file });
    }
    await env.app.queue.receive(ext, { type: 'batch.done', batch_id: batchId });
  }

  it('after a timeout, waits for a reconcile pass before re-queuing missing prompts as click', async () => {
    const { ext, batch } = await startBatch(['Pip waits', 'Pip sails']);
    const [p1, p2] = batch.items;
    await env.app.queue.receive(ext, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'batch.sent', batch_id: batch.batch_id, accepted: true });
    await env.app.queue.receive(ext, {
      type: 'batch.observed',
      batch_id: batch.batch_id,
      agent_reply: 'Working on it...',
      timed_out: true,
      items: [observed(31, { prompt: p1!.prompt, ingredient_count: 1 })],
    });
    // P2 may still be generating: no click copy yet, the job stays live.
    expect((await listJobs(env.app)).filter((j) => j.retry_of === p2!.job_id)).toHaveLength(0);
    expect((await getJob(env.app, p2!.job_id)).status).toBe('RUNNING');
    await finishDownloads(ext, batch.batch_id, 0);
    expect(json<{ status: string }>(await env.app.inject({ method: 'GET', url: `/batches/${batch.batch_id}` }), 200).status).toBe('SENT');

    // The batch is reconciled next; Flow Agent finished P2 late, so it is downloaded, not paid for twice.
    await vi.waitFor(() => expect(ext.of('batch.reconcile')).toHaveLength(1));
    expect(ext.of('batch.reconcile')[0]!.batch.batch_id).toBe(batch.batch_id);
    await env.app.queue.receive(ext, {
      type: 'batch.observed',
      batch_id: batch.batch_id,
      agent_reply: '',
      timed_out: false,
      items: [observed(31, { prompt: p1!.prompt, ingredient_count: 1 }), observed(32, { prompt: p2!.prompt, ingredient_count: 1 })],
    });
    expect(ext.of('batch.download').at(-1)!.items).toEqual([expect.objectContaining({ job_id: p2!.job_id, media_id: uuid(32) })]);
    await finishDownloads(ext, batch.batch_id, 10);
    expect(await getJob(env.app, p2!.job_id)).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(32) });
    expect(json<{ status: string }>(await env.app.inject({ method: 'GET', url: `/batches/${batch.batch_id}` }), 200).status).toBe('DONE');
    expect((await listJobs(env.app)).filter((j) => j.driver === 'click' && j.retry_of)).toHaveLength(0);
  });

  it('re-queues as click what is still missing after the reconcile pass', async () => {
    const { ext, batch } = await startBatch(['Pip waits']);
    const [p1] = batch.items;
    await env.app.queue.receive(ext, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'batch.sent', batch_id: batch.batch_id, accepted: true });
    await env.app.queue.receive(ext, { type: 'batch.observed', batch_id: batch.batch_id, agent_reply: '', timed_out: true, items: [] });
    await vi.waitFor(() => expect(ext.of('batch.reconcile')).toHaveLength(1));
    await env.app.queue.receive(ext, { type: 'batch.observed', batch_id: batch.batch_id, agent_reply: '', timed_out: true, items: [] });
    expect(await getJob(env.app, p1!.job_id)).toMatchObject({ status: 'FAILED', error_code: 'VERIFICATION_FAILED' });
    expect((await listJobs(env.app)).find((j) => j.retry_of === p1!.job_id)).toMatchObject({ driver: 'click', status: 'QUEUED' });
    expect(json<{ status: string }>(await env.app.inject({ method: 'GET', url: `/batches/${batch.batch_id}` }), 200).status).toBe('DONE');
  });

  it('refuses a batch whose total cost is above max_credits_per_batch', async () => {
    json(await env.app.inject({ method: 'PATCH', url: '/queue/config', payload: { credit_cost_estimates: { 'Nano Banana 3': 3 }, max_credits_per_batch: 5 } }), 200);
    const { ext, batch } = await startBatch(['Pip waits', 'Pip sails']);
    await env.app.queue.receive(ext, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: null, known_media_ids: [] });
    expect(ext.of('batch.send_decision')[0]).toMatchObject({ allowed: false });
    expect(ext.of('batch.send_decision')[0]!.reason).toContain('batch ceiling of 5');
    for (const item of batch.items) expect(await getJob(env.app, item.job_id)).toMatchObject({ status: 'FAILED', error_code: 'CREDIT_CEILING', submit_intent_at: null });
  });
});

describe('reconciling a unit that failed after it reached Flow', () => {
  it('reopens a sent agent batch for reconcile instead of sending it again', async () => {
    await queueReferences('agent', [entity('Pip').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('batch.assign')).toHaveLength(1));
    const batch = ext.of('batch.assign')[0]!.batch;
    await env.app.queue.receive(ext, { type: 'batch.send_intent', batch_id: batch.batch_id, visible_cost: null, known_media_ids: [uuid(10)] });
    await env.app.queue.receive(ext, { type: 'batch.failed', batch_id: batch.batch_id, code: 'DOWNLOAD_FAILED', message: 'Detail page did not open' });
    expect((await getJob(env.app, batch.items[0]!.job_id)).status).toBe('FAILED');

    const reopened = json<{ status: string; reopened_jobs: number }>(
      await env.app.inject({ method: 'POST', url: `/batches/${batch.batch_id}/reconcile` }),
      202,
    );
    expect(reopened).toMatchObject({ status: 'SENT', reopened_jobs: 1 });
    await vi.waitFor(() => expect(ext.of('batch.reconcile')).toHaveLength(1));
    expect(ext.of('batch.reconcile')[0]).toMatchObject({ known_media_ids: [uuid(10)] });
    expect(ext.of('batch.assign')).toHaveLength(1); // never sent again
    // A job of a batch is reconciled through its batch.
    const viaJob = await env.app.inject({ method: 'POST', url: `/jobs/${batch.items[0]!.job_id}/reconcile` });
    expect(viaJob.statusCode).toBe(409);
  });

  it('refuses to reconcile what never reached Flow, and reopens a submitted click job', async () => {
    const [job] = await queueReferences('click', [entity('Pip').id]);
    const ext = await connect('ext-1');
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    expect((await env.app.inject({ method: 'POST', url: `/jobs/${job!.id}/reconcile` })).statusCode).toBe(409);
    await env.app.queue.receive(ext, submitIntent(job!.id));
    await env.app.queue.receive(ext, { type: 'job.failed', job_id: job!.id, code: 'DOWNLOAD_FAILED', message: 'Detail page did not open', failure_text: null });
    expect((await getJob(env.app, job!.id)).status).toBe('FAILED');

    expect((await env.app.inject({ method: 'POST', url: `/jobs/${job!.id}/reconcile` })).statusCode).toBe(202);
    await vi.waitFor(() => expect(ext.of('job.reconcile')).toHaveLength(1));
    expect(ext.of('job.assign')).toHaveLength(1);
  });
});

describe('offering a rebuilt extension', () => {
  it('asks an extension running an older build to reload, at most once a minute, and not one already current', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'sw-extension-dist-'));
    writeFileSync(join(dist, 'build-id.txt'), 'bbbbbbbbbbbb\n');
    await env.cleanup();
    process.env.SCENEWRIGHT_EXTENSION_DIST = dist;
    try {
      env = await createQueueTestEnv();
    } finally {
      delete process.env.SCENEWRIGHT_EXTENSION_DIST;
    }
    const old = new FakeExtension('ext-old');
    env.app.queue.connect(old);
    await env.app.queue.receive(old, { type: 'hello', extension_version: '0.1.0+aaaaaaaaaaaa', flow_tab_url: null });
    await vi.waitFor(() => expect(old.of('extension.reload')).toEqual([{ type: 'extension.reload', build: 'bbbbbbbbbbbb' }]));
    env.app.queue.kick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(old.of('extension.reload')).toHaveLength(1); // not again within a minute

    const current = new FakeExtension('ext-new');
    env.app.queue.connect(current);
    await env.app.queue.receive(current, { type: 'hello', extension_version: '0.1.0+bbbbbbbbbbbb', flow_tab_url: null });
    env.app.queue.kick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(current.of('extension.reload')).toHaveLength(0);
    rmSync(dist, { recursive: true, force: true });
  });
});
