import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity, FlowCharacter, Project, QueueJob } from '@scenewright/shared';
import { json } from './helpers.js';
import { FakeExtension, createQueueTestEnv, getJob, observed, seedProject, seedVideo, uuid, writePng, type QueueTestEnv } from './queue-helpers.js';

let env: QueueTestEnv;
let project: Project;
let entities: Entity[];
type Queued = { queued: QueueJob[]; skipped: { id: string; reason: string }[] };

beforeEach(async () => {
  env = await createQueueTestEnv({ credit_cost_estimates: { 'Nano Banana Pro': 0, 'Omni 1.2 Flash': 20 } });
  ({ project, entities } = await seedProject(env.app));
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

/** Give every entity a reference image in Flow, titled after the entity. */
async function makeReferences(ext: FakeExtension): Promise<void> {
  json(await env.app.inject({ method: 'POST', url: `/projects/${project.id}/reference-images`, payload: { driver: 'click' } }), 202);
  for (let n = 1; n <= entities.length; n += 1) {
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(n));
    const spec = ext.of('job.assign')[n - 1]!.job;
    const entity = entities.find((e) => e.image_prompt === spec.prompt)!;
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    const portrait = spec.aspect === '9:16';
    const file = writePng(join(env.downloads, `ref${n}.png`), portrait ? 768 : 1376, portrait ? 1376 : 768);
    await env.app.queue.receive(ext, { type: 'job.downloaded', job_id: spec.job_id, media: observed(n, { title: `${entity.name} portrait` }), file_path: file });
  }
}

const post = (url: string, payload: unknown = {}) => env.app.inject({ method: 'POST', url, payload: payload as Record<string, unknown> });

describe('Flow characters', () => {
  it('stores a personality and a Flow voice on an entity, and refuses an unknown voice', async () => {
    const pip = entities[0]!;
    const patched = json<Entity>(
      await env.app.inject({ method: 'PATCH', url: `/entities/${pip.id}`, payload: { personality: 'Curious and brave', flow_voice: 'Fenrir', voice_style: 'Excited, quick' } }),
      200,
    );
    expect(patched).toMatchObject({ personality: 'Curious and brave', flow_voice: 'Fenrir', voice_style: 'Excited, quick' });
    expect((await env.app.inject({ method: 'PATCH', url: `/entities/${pip.id}`, payload: { flow_voice: 'Nobody' } })).statusCode).toBe(400);
  });

  it('makes a Flow character from each character reference, records it, and attaches it to click scenes', async () => {
    const ext = await connect();
    const [pip, mira, harbor] = entities as [Entity, Entity, Entity];
    // Without references nothing can be made.
    const early = json<Queued>(await post(`/projects/${project.id}/flow-characters`), 202);
    expect(early.queued).toHaveLength(0);
    expect(early.skipped.map((s) => s.reason)).toEqual(Array(2).fill('entity has no reference image in Flow yet (queue reference images first)'));

    await makeReferences(ext);
    json(await env.app.inject({ method: 'PATCH', url: `/entities/${pip.id}`, payload: { personality: 'Curious', flow_voice: 'Fenrir', voice_style: 'Excited' } }), 200);

    const result = json<Queued>(await post(`/projects/${project.id}/flow-characters`), 202);
    // Locations keep a plain reference image.
    expect(result.queued.map((j) => (j.extra as { target: { entity_id: string } }).target.entity_id)).toEqual([pip.id, mira.id]);
    expect(result.queued.every((j) => j.kind === 'character' && j.driver === 'click')).toBe(true);
    expect(json<Queued>(await post(`/projects/${project.id}/flow-characters`), 202).skipped.map((s) => s.reason)).toEqual(
      Array(2).fill('a Flow character is already queued'),
    );

    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(entities.length + 1));
    const spec = ext.of('job.assign').at(-1)!.job;
    expect(spec).toMatchObject({
      kind: 'character',
      source: { name: 'Pip', title: 'Pip portrait' },
      character: { name: 'Pip', personality: 'Curious', voice: 'Fenrir', voice_style: 'Excited' },
    });
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'job.character_saved', job_id: spec.job_id, flow_character_id: uuid(900), name: 'Pip', voice: 'Fenrir' });
    expect(await getJob(env.app, spec.job_id)).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(900), flow_title: 'Pip' });

    const saved = json<FlowCharacter[]>(await env.app.inject({ method: 'GET', url: `/projects/${project.id}/flow-characters` }), 200);
    expect(saved).toEqual([expect.objectContaining({ character_id: pip.id, flow_character_id: uuid(900), name: 'Pip', voice: 'Fenrir', job_id: spec.job_id })]);
    expect(json<Queued>(await post(`/projects/${project.id}/flow-characters`, { entity_ids: [pip.id] }), 202).skipped[0]!.reason).toMatch(/already has a Flow character \(.*discard/);
    // A second character under one name would make every pick ambiguous: there is no force.
    expect((await post(`/projects/${project.id}/flow-characters`, { entity_ids: [pip.id], force: true })).statusCode).toBe(400);

    // Scenes: the click driver attaches Pip's Flow character, Flow Agent keeps the reference image.
    const { video } = await seedVideo(env.app, project.id, [{ prompt: 'Pip on the pier', character_names: ['Pip', 'Harbor'] }]);
    const click = json<Queued>(await post(`/videos/${video.id}/scene-images`, { orientation: 'VERTICAL', driver: 'click' }), 202);
    expect(click.skipped).toEqual([]);
    expect((click.queued[0]!.extra as { ingredients: unknown[] }).ingredients).toEqual([
      { name: 'Pip', title: 'Pip', media_id: null, character: true },
      expect.objectContaining({ name: harbor.name, title: 'Harbor portrait' }),
    ]);
  });

  it('never restarts a character job whose outcome is unknown', async () => {
    const ext = await connect();
    await makeReferences(ext);
    json(await post(`/projects/${project.id}/flow-characters`, { entity_ids: [entities[0]!.id] }), 202);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(entities.length + 1));
    const spec = ext.of('job.assign').at(-1)!.job;
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    env.app.queue.disconnect(ext);
    const again = await connect();
    await vi.waitFor(async () => expect((await getJob(env.app, spec.job_id)).status).toBe('FAILED'));
    expect((await getJob(env.app, spec.job_id)).error_message).toMatch(/check the Characters page in Flow/);
    expect(again.of('job.reconcile')).toHaveLength(0);
  });

  it('queues moving a Flow character to the trash and forgets it once done', async () => {
    const ext = await connect();
    await makeReferences(ext);
    json(await post(`/projects/${project.id}/flow-characters`, { entity_ids: [entities[0]!.id] }), 202);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(entities.length + 1));
    const made = ext.of('job.assign').at(-1)!.job;
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: made.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'job.character_saved', job_id: made.job_id, flow_character_id: uuid(901), name: 'Pip', voice: null });

    expect((await post(`/projects/${project.id}/flow-characters/discard`, { flow_character_id: 'not-a-uuid', name: 'Pip' })).statusCode).toBe(400);
    const job = json<QueueJob>(await post(`/projects/${project.id}/flow-characters/discard`, { flow_character_id: uuid(901), name: 'Pip' }), 202);
    expect(job).toMatchObject({ kind: 'character', driver: 'click' });
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(entities.length + 2));
    expect(ext.of('job.assign').at(-1)!.job.character).toMatchObject({ name: 'Pip', discard_id: uuid(901) });
    await env.app.queue.receive(ext, { type: 'job.character_discarded', job_id: job.id, flow_character_id: uuid(901) });
    expect(await getJob(env.app, job.id)).toMatchObject({ status: 'SUCCEEDED' });
    expect(json<FlowCharacter[]>(await env.app.inject({ method: 'GET', url: `/projects/${project.id}/flow-characters` }), 200)).toEqual([]);
  });
});

