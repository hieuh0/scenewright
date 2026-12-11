import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity, FlowCharacter, Project, QueueJob, Scene } from '@scenewright/shared';
import { json } from './helpers.js';
import { FakeExtension, createQueueTestEnv, getJob, observed, seedProject, seedVideo, uuid, writePng, type QueueTestEnv } from './queue-helpers.js';

let env: QueueTestEnv;
let project: Project;
let entities: Entity[];
type Queued = { queued: QueueJob[]; skipped: { id: string; reason: string }[] };

beforeEach(async () => {
  env = await createQueueTestEnv({ credit_cost_estimates: { 'Nano Banana 3': 0, 'Omni 1.2 Flash': 20 } });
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
    await makeReferences(ext);
    json(await env.app.inject({ method: 'PATCH', url: `/entities/${pip.id}`, payload: { personality: 'Curious', flow_voice: 'Fenrir', voice_style: 'Excited' } }), 200);

    expect((await post(`/projects/${project.id}/flow-characters`, { views: ['body', 'body'] })).statusCode).toBe(400);
    const result = json<Queued>(await post(`/projects/${project.id}/flow-characters`, { views: ['portrait', 'body'] }), 202);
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
      character: { name: 'Pip', personality: 'Curious', voice: 'Fenrir', voice_style: 'Excited', views: ['portrait', 'body'] },
    });
    expect(spec.character?.body_prompt).toBe(
      'Full body view of Pip alone, head to toe, standing, on a plain neutral background, no other characters or props. A small red fox in a yellow raincoat.',
    );
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'job.character_saved', job_id: spec.job_id, flow_character_id: uuid(900), name: 'Pip', voice: 'Fenrir', views: ['portrait', 'body'] });
    expect(await getJob(env.app, spec.job_id)).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(900), flow_title: 'Pip', result: { views: ['portrait', 'body'] } });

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

  it('sends scene images that show a Flow character to the click driver when no driver is given', async () => {
    const ext = await connect();
    // Pip is drawn from his look: he has a Flow character but no reference image.
    json(await post(`/projects/${project.id}/flow-characters`, { entity_ids: [entities[0]!.id] }), 202);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const made = ext.of('job.assign')[0]!.job;
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: made.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'job.character_saved', job_id: made.job_id, flow_character_id: uuid(903), name: 'Pip', voice: null });

    const { video } = await seedVideo(env.app, project.id, [
      { prompt: 'Pip on the pier', character_names: ['Pip'] },
      { prompt: '@Pip waves from the boat', character_names: [] },
      { prompt: 'An empty pier at dawn', character_names: [] },
    ]);
    const result = json<Queued>(await post(`/videos/${video.id}/scene-images`, { orientation: 'VERTICAL' }), 202);
    expect(result.skipped).toEqual([]);
    expect(result.queued.map((job) => job.driver)).toEqual(['click', 'click', 'agent']);
    expect((result.queued[0]!.extra as { ingredients: unknown[] }).ingredients).toEqual([{ name: 'Pip', title: 'Pip', media_id: null, character: true }]);

    // Asked for Flow Agent explicitly, the scene is skipped with the way out.
    const other = await seedVideo(env.app, project.id, [{ prompt: 'Pip alone on the pier', character_names: ['Pip'] }]);
    const agent = json<Queued>(await post(`/videos/${other.video.id}/scene-images`, { orientation: 'VERTICAL', driver: 'agent' }), 202);
    expect(agent.queued).toEqual([]);
    expect(agent.skipped[0]!.reason).toBe('"Pip" is a Flow character with no reference image; Flow Agent cannot attach a Flow character, use driver "click"');
  });

  it('warns when a voiced Flow character speaks in a Veo video, and not on Omni', async () => {
    const ext = await connect();
    json(await env.app.inject({ method: 'PATCH', url: `/entities/${entities[0]!.id}`, payload: { flow_voice: 'Fenrir' } }), 200);
    json(await post(`/projects/${project.id}/flow-characters`, { entity_ids: [entities[0]!.id] }), 202);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const made = ext.of('job.assign')[0]!.job;
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: made.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'job.character_saved', job_id: made.job_id, flow_character_id: uuid(904), name: 'Pip', voice: 'Fenrir' });

    const { video, scenes } = await seedVideo(env.app, project.id, [
      { prompt: 'Pip on the pier', video_prompt: '@Pip waves and says: "Ahoy!"', character_names: [] },
      { prompt: 'Pip on the boat', video_prompt: '@Pip waves and says: "Ahoy!"', character_names: [] },
      { prompt: 'Pip runs', video_prompt: '@Pip runs along the pier, closed mouth, no one speaking', character_names: [] },
    ]);
    const veo = json<Queued & { warnings: { id: string; reason: string }[] }>(
      await post(`/videos/${video.id}/scene-videos`, { orientation: 'VERTICAL', mode: 'text', duration_s: 8, model_label: 'Veo 3.1 - Lite', scene_ids: [scenes[0]!.id, scenes[2]!.id] }),
      202,
    );
    expect(veo.queued).toHaveLength(2);
    expect(veo.warnings).toEqual([
      { id: scenes[0]!.id, reason: 'Veo 3.1 - Lite does not speak in the characters\' voices; @Pip will lose their voice. Use "Omni 1.2 Flash" for on-screen dialogue' },
    ]);
    const omni = json<Queued & { warnings: unknown[] }>(
      await post(`/videos/${video.id}/scene-videos`, { orientation: 'VERTICAL', mode: 'text', duration_s: 8, model_label: 'Omni 1.2 Flash', scene_ids: [scenes[1]!.id] }),
      202,
    );
    expect(omni.queued).toHaveLength(1);
    expect(omni.warnings).toEqual([]);
  });

  it('draws characters from their look when they have no reference, and then makes no reference for them', async () => {
    const ext = await connect();
    const [pip, mira, harbor] = entities as [Entity, Entity, Entity];
    const result = json<Queued>(await post(`/projects/${project.id}/flow-characters`), 202);
    expect(result.queued).toHaveLength(2);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const spec = ext.of('job.assign')[0]!.job;
    expect(spec.source).toBeNull();
    expect(spec.character?.describe).toBe(pip.image_prompt);

    // Characters get their Flow character instead; only the location needs a reference.
    const refs = json<Queued>(await post(`/projects/${project.id}/reference-images`, { driver: 'click' }), 202);
    expect(refs.queued.map((j) => j.prompt)).toEqual([harbor.image_prompt]);
    expect(refs.skipped).toEqual([
      { id: pip.id, reason: 'entity has a Flow character; it needs no reference image' },
      { id: mira.id, reason: 'entity has a Flow character; it needs no reference image' },
    ]);
    // Named explicitly, one is made anyway.
    expect(json<Queued>(await post(`/projects/${project.id}/reference-images`, { driver: 'click', entity_ids: [mira.id] }), 202).queued).toHaveLength(1);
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

  it('passes @mentioned Flow characters to every scene job: click images, Frames videos and Flow Agent batches', async () => {
    const ext = await connect();
    await makeReferences(ext);
    json(await post(`/projects/${project.id}/flow-characters`, { entity_ids: [entities[0]!.id] }), 202);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(entities.length + 1));
    const made = ext.of('job.assign').at(-1)!.job;
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: made.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'job.character_saved', job_id: made.job_id, flow_character_id: uuid(902), name: 'Pip', voice: null });
    const pip = { name: 'Pip', title: 'Pip', media_id: null, character: true };

    // No character_names: the mention alone brings Pip in. Captain Mira has no Flow character: plain text.
    const { video, scenes } = await seedVideo(env.app, project.id, [
      { prompt: '@Pip runs along the pier past @Captain Mira', video_prompt: '@Pip waves and shouts: "Ahoy!"', character_names: [] },
    ]);
    const click = json<Queued>(await post(`/videos/${video.id}/scene-images`, { orientation: 'VERTICAL', driver: 'click' }), 202);
    expect((click.queued[0]!.extra as { ingredients: unknown[] }).ingredients).toEqual([pip]);

    // Finish the image, then a Frames video (Veo 3.1 - Lite, 8 s) carries the mention too.
    await vi.waitFor(() => expect(ext.of('job.assign').at(-1)!.job.job_id).toBe(click.queued[0]!.id));
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: click.queued[0]!.id, visible_cost: 0, model_label: null, known_media_ids: [] });
    const file = writePng(join(env.downloads, 'scene.png'), 768, 1376);
    await env.app.queue.receive(ext, { type: 'job.downloaded', job_id: click.queued[0]!.id, media: observed(50, { title: 'Pip on the pier' }), file_path: file });
    const frames = json<Queued>(await post(`/videos/${video.id}/scene-videos`, { orientation: 'VERTICAL', mode: 'first_frame', duration_s: 8, model_label: 'Veo 3.1 - Lite' }), 202);
    expect(frames.skipped).toEqual([]);
    const extra = frames.queued[0]!.extra as { ingredients: unknown[]; video: { start: { title: string } } };
    expect(extra.ingredients).toEqual([pip]);
    expect(extra.video.start.title).toBe('Pip on the pier');

    // Flow Agent: the batch names the characters its message mentions.
    json(await post(`/videos/${video.id}/scene-images`, { orientation: 'HORIZONTAL', driver: 'agent', scene_ids: [scenes[0]!.id] }), 202);
    await vi.waitFor(() => expect(ext.of('job.assign').at(-1)!.job.job_id).toBe(frames.queued[0]!.id));
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: frames.queued[0]!.id, visible_cost: 0, model_label: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'job.failed', job_id: frames.queued[0]!.id, code: 'TIMEOUT', message: 'test', failure_text: null });
    await vi.waitFor(() => expect(ext.of('batch.assign')).toHaveLength(1));
    expect(ext.of('batch.assign')[0]!.batch.characters).toEqual(['Pip']);

    // An edit of that image (a CONTINUATION scene) gets no mention: one made Flow redraw the character alone.
    const edit = json<Scene>(
      await env.app.inject({
        method: 'POST',
        url: `/videos/${video.id}/scenes`,
        payload: { prompt: '@Pip now holds a lantern', chain_type: 'CONTINUATION', parent_scene_id: scenes[0]!.id, character_names: [] },
      }),
      201,
    );
    const edits = json<Queued>(await post(`/videos/${video.id}/scene-images`, { orientation: 'VERTICAL', driver: 'click', scene_ids: [edit.id] }), 202);
    expect(edits.queued[0]).toMatchObject({ kind: 'edit_image' });
    expect((edits.queued[0]!.extra as { ingredients?: unknown[] }).ingredients ?? []).toEqual([]);
  });

  it('makes a Flow character from an uploaded portrait and body, with no prompt or reference image', async () => {
    const pip = entities[0]!;
    const store = async (name: string, width: number, height: number) => {
      const bytes = readFileSync(writePng(join(env.root, name), width, height));
      const url = `/projects/${project.id}/files?file_name=${name}`;
      return json<{ path: string; file_name: string }>(await env.app.inject({ method: 'POST', url, headers: { 'content-type': 'image/png' }, payload: bytes }), 201);
    };
    const portrait = await store('face.png', 600, 900);
    const body = await store('body.png', 600, 1200);
    expect(portrait.path.startsWith(join(env.output, ''))).toBe(true);

    // One entity only, and a body is uploaded or drawn, not both.
    expect((await post(`/projects/${project.id}/flow-characters`, { portrait_path: portrait.path })).statusCode).toBe(400);
    expect((await post(`/projects/${project.id}/flow-characters`, { entity_ids: [pip.id], body_path: body.path, views: ['body'] })).statusCode).toBe(400);
    expect((await post(`/projects/${project.id}/flow-characters`, { entity_ids: [pip.id], portrait_path: join(env.root, 'missing.png') })).statusCode).toBe(400);

    const result = json<Queued>(await post(`/projects/${project.id}/flow-characters`, { entity_ids: [pip.id], portrait_path: portrait.path, body_path: body.path }), 202);
    expect(result.skipped).toEqual([]);
    const ext = await connect();
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const spec = ext.of('job.assign')[0]!.job;
    const served = (slot: string) => ({ file_url: `http://127.0.0.1:8787/jobs/${spec.job_id}/upload-file?slot=${slot}`, mime: 'image/png' });
    expect(spec).toMatchObject({ kind: 'character', source: null, character: { name: 'Pip', describe: null, portrait_file: served('portrait'), body_file: served('body') } });

    for (const [slot, file] of [['portrait', portrait], ['body', body]] as const) {
      const response = await env.app.inject({ method: 'GET', url: `/jobs/${spec.job_id}/upload-file?slot=${slot}` });
      expect(response.statusCode).toBe(200);
      expect(response.rawPayload.equals(readFileSync(file.path))).toBe(true);
    }
    expect((await env.app.inject({ method: 'GET', url: `/jobs/${spec.job_id}/upload-file` })).statusCode).toBe(404);

    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    await env.app.queue.receive(ext, { type: 'job.character_saved', job_id: spec.job_id, flow_character_id: uuid(910), name: 'Pip', voice: null, views: ['portrait', 'body'] });
    expect(await getJob(env.app, spec.job_id)).toMatchObject({ status: 'SUCCEEDED', media_id: uuid(910) });
    // The dashboard shows the uploaded portrait as the entity's picture.
    const entity = json<Entity[]>(await env.app.inject({ method: 'GET', url: `/projects/${project.id}/entities` }), 200).find((e) => e.id === pip.id)!;
    expect(entity.reference_image_url).toBe(portrait.path);
  });

  it('draws the body from the prompt the caller gives, after an uploaded portrait', async () => {
    const pip = entities[0]!;
    const bytes = readFileSync(writePng(join(env.root, 'face.png'), 600, 900));
    const portrait = json<{ path: string }>(
      await env.app.inject({ method: 'POST', url: `/projects/${project.id}/files?file_name=face.png`, headers: { 'content-type': 'image/png' }, payload: bytes }),
      201,
    );
    const prompt = 'Full body of Pip in a yellow raincoat and red boots, standing on a plain grey background';

    // body_prompt only with the body view, for one entity.
    expect((await post(`/projects/${project.id}/flow-characters`, { entity_ids: [pip.id], body_prompt: prompt })).statusCode).toBe(400);
    expect((await post(`/projects/${project.id}/flow-characters`, { views: ['body'], body_prompt: prompt })).statusCode).toBe(400);
    expect((await post(`/projects/${project.id}/flow-characters`, { entity_ids: [pip.id], views: ['body'], body_prompt: '  ' })).statusCode).toBe(400);

    const result = json<Queued>(
      await post(`/projects/${project.id}/flow-characters`, { entity_ids: [pip.id], portrait_path: portrait.path, views: ['body'], body_prompt: `  ${prompt} ` }),
      202,
    );
    expect(result.skipped).toEqual([]);
    const ext = await connect();
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    expect(ext.of('job.assign')[0]!.job.character).toMatchObject({ views: ['body'], body_prompt: prompt, body_file: null });
  });
});
