import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, QueueJob } from '@scenewright/shared';
import { json } from './helpers.js';
import { FakeExtension, createQueueTestEnv, getJob, uuid, type QueueTestEnv } from './queue-helpers.js';

let env: QueueTestEnv;
let project: Project;

beforeEach(async () => {
  env = await createQueueTestEnv();
  project = json<Project>(await env.app.inject({ method: 'POST', url: '/projects', payload: { name: 'Harbor Tales', story: 'A fox runs a boat' } }), 201);
});
afterEach(async () => {
  await env.cleanup();
});

async function connect(): Promise<FakeExtension> {
  const ext = new FakeExtension('ext');
  env.app.queue.connect(ext);
  await env.app.queue.receive(ext, { type: 'hello', extension_version: '0.1.0', flow_tab_url: null });
  return ext;
}

const create = (payload: Record<string, unknown> = {}) => env.app.inject({ method: 'POST', url: `/projects/${project.id}/flow-project`, payload });
const linked = async () => json<{ flow_project_id: string | null }>(await env.app.inject({ method: 'GET', url: `/projects/${project.id}/flow-project` }), 200).flow_project_id;

describe('making a Flow project', () => {
  it('queues one job from Flow home, links the reported project and refuses a second one', async () => {
    const ext = await connect();
    const job = json<QueueJob>(await create(), 202);
    expect(job).toMatchObject({ kind: 'flow_project', driver: 'click' });
    expect((await create()).statusCode).toBe(409);

    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const spec = ext.of('job.assign')[0]!.job;
    expect(spec).toMatchObject({ kind: 'flow_project', flow_project_url: 'https://flow.google.com/', flow_project: { title: 'Harbor Tales' } });

    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'job.flow_project_created', job_id: spec.job_id, flow_project_id: uuid(700), title: 'Harbor Tales' });
    expect(await getJob(env.app, spec.job_id)).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(700), flow_title: 'Harbor Tales' });
    expect(await linked()).toBe(uuid(700));
    expect((await create()).statusCode).toBe(409);
  });

  it('keeps a link made by hand meanwhile and is never retried', async () => {
    const ext = await connect();
    json(await create(), 202);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const spec = ext.of('job.assign')[0]!.job;
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    json(await env.app.inject({ method: 'PUT', url: `/projects/${project.id}/flow-project`, payload: { flow_project_id: uuid(701) } }), 200);
    await env.app.queue.receive(ext, { type: 'job.flow_project_created', job_id: spec.job_id, flow_project_id: uuid(702), title: 'Harbor Tales' });
    const job = await getJob(env.app, spec.job_id);
    expect(job.status).toBe('FAILED');
    expect(job.error_message).toContain(`already linked to ${uuid(701)}`);
    expect(await linked()).toBe(uuid(701));
    expect((await env.app.inject({ method: 'POST', url: `/jobs/${spec.job_id}/retry`, payload: {} })).statusCode).toBe(409);
  });

  it('takes a custom title', async () => {
    const ext = await connect();
    json(await create({ title: 'Harbor Tales — pilot' }), 202);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    expect(ext.of('job.assign')[0]!.job.flow_project).toEqual({ title: 'Harbor Tales — pilot' });
  });

  it('never makes a second project when the outcome is unknown', async () => {
    const ext = await connect();
    json(await create(), 202);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const spec = ext.of('job.assign')[0]!.job;
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    env.app.queue.disconnect(ext);
    const again = await connect();
    await vi.waitFor(async () => expect((await getJob(env.app, spec.job_id)).status).toBe('FAILED'));
    expect((await getJob(env.app, spec.job_id)).error_message).toMatch(/check Flow's home page/);
    expect(again.of('job.reconcile')).toHaveLength(0);
    expect(await linked()).toBeNull();
  });
});
