import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity, Project, QueueJob, Scene } from '@scenewright/shared';
import { classifyFlowFailure, promptFixGuidance } from '../src/pipelines/flow-failures.js';
import { upsertFlowAsset } from '../src/repositories/flow-asset-repository.js';
import { json } from './helpers.js';
import {
  FakeExtension,
  createQueueTestEnv,
  observed,
  seedProject,
  seedVideo,
  writePng,
  type QueueTestEnv,
} from './queue-helpers.js';

let env: QueueTestEnv;
let project: Project;
let entities: Entity[];

beforeEach(async () => {
  env = await createQueueTestEnv({ credit_cost_estimates: { 'Nano Banana 3': 0, 'Veo 3.1 - Lite': 10, 'Omni 1.2 Flash': 20 } });
  ({ project, entities } = await seedProject(env.app));
});
afterEach(async () => {
  await env.cleanup();
});

type Queued = { queued: QueueJob[]; skipped: { id: string; reason: string }[] };

/** Run every queued click job to success through a fake extension (one media id per job). */
let mediaCounter = 100;

async function completeAll(ext: FakeExtension, titles: Record<string, string> = {}): Promise<void> {
  for (;;) {
    const before = ext.of('job.assign').length;
    try {
      await vi.waitFor(() => expect(ext.of('job.assign').length).toBeGreaterThan(before), { timeout: 300 });
    } catch {
      return;
    }
    const spec = ext.of('job.assign').at(-1)!.job;
    const n = (mediaCounter += 1);
    await env.app.queue.receive(ext, { type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: [] });
    const portrait = spec.aspect === '9:16';
    const file = writePng(join(env.downloads, `f${n}.png`), portrait ? 768 : 1376, portrait ? 1376 : 768);
    await env.app.queue.receive(ext, {
      type: 'job.downloaded',
      job_id: spec.job_id,
      media: observed(n, { title: titles[spec.prompt] ?? `Title ${n}` }),
      file_path: file,
    });
  }
}

async function connect(): Promise<FakeExtension> {
  const ext = new FakeExtension('ext');
  env.app.queue.connect(ext);
  await env.app.queue.receive(ext, { type: 'hello', extension_version: '0.1.0', flow_tab_url: null });
  return ext;
}

describe('reference images', () => {
  it('uses portrait for characters and landscape for locations, once per entity', async () => {
    const result = json<Queued>(await env.app.inject({ method: 'POST', url: `/projects/${project.id}/reference-images`, payload: {} }), 202);
    const byEntity = Object.fromEntries(result.queued.map((job) => [(job.extra as { target: { entity_id: string } }).target.entity_id, job]));
    for (const entity of entities) {
      expect(byEntity[entity.id]).toMatchObject({
        kind: 'image',
        driver: 'agent',
        orientation: entity.entity_type === 'location' ? 'HORIZONTAL' : 'VERTICAL',
        prompt: entity.image_prompt,
      });
    }
    const again = json<Queued>(await env.app.inject({ method: 'POST', url: `/projects/${project.id}/reference-images`, payload: {} }), 202);
    expect(again.queued).toHaveLength(0);
    expect(again.skipped.map((s) => s.reason)).toEqual(Array(3).fill('a reference image is already queued'));
  });

  it('flags reference titles shared by two entities; Flow Agent cannot use them, the click driver picks by picture', async () => {
    json(await env.app.inject({ method: 'POST', url: `/projects/${project.id}/reference-images`, payload: { driver: 'click' } }), 202);
    const ext = await connect();
    await completeAll(ext, Object.fromEntries(entities.map((e) => [e.image_prompt ?? '', 'Same title'])));
    const assets = json<{ id: string; flag: string | null; role: string }[]>(
      await env.app.inject({ method: 'GET', url: `/projects/${project.id}/flow-assets` }),
      200,
    );
    expect(assets.filter((a) => a.role === 'reference').every((a) => a.flag === 'duplicate_title')).toBe(true);
    const { video } = await seedVideo(env.app, project.id, [{ prompt: 'Pip waits', character_names: ['Pip'] }]);
    // Asked for Flow Agent, which attaches by title only: refused with the way out.
    const agent = json<Queued>(await env.app.inject({ method: 'POST', url: `/videos/${video.id}/scene-images`, payload: { orientation: 'VERTICAL', driver: 'agent' } }), 202);
    expect(agent.skipped[0]?.reason).toMatch(/not unique/);
    // Driver left out: the click driver takes it and picks Pip's reference by its media id.
    const result = json<Queued>(await env.app.inject({ method: 'POST', url: `/videos/${video.id}/scene-images`, payload: { orientation: 'VERTICAL' } }), 202);
    expect(result.skipped).toEqual([]);
    expect(result.queued[0]).toMatchObject({ driver: 'click' });
    const pip = (result.queued[0]!.extra as { ingredients: { name: string; media_id: string | null }[] }).ingredients[0]!;
    expect(pip).toMatchObject({ name: 'Pip', title: 'Same title' });
    expect(pip.media_id).toBeTruthy();
    // Renaming in Flow and recording the new title clears the flag, and Flow Agent can use it again.
    json(await env.app.inject({ method: 'POST', url: `/jobs/${result.queued[0]!.id}/cancel` }), 200);
    for (const [i, asset] of assets.entries()) {
      json(await env.app.inject({ method: 'PATCH', url: `/flow-assets/${asset.id}`, payload: { title: `Unique ${i}` } }), 200);
    }
    const retry = json<Queued>(await env.app.inject({ method: 'POST', url: `/videos/${video.id}/scene-images`, payload: { orientation: 'VERTICAL', driver: 'agent' } }), 202);
    expect(retry.queued).toHaveLength(1);
  });
});

describe('scene images and videos', () => {
  async function prepared(): Promise<{ scenes: Scene[]; videoId: string; ext: FakeExtension }> {
    json(await env.app.inject({ method: 'POST', url: `/projects/${project.id}/reference-images`, payload: { driver: 'click' } }), 202);
    const ext = await connect();
    await completeAll(ext);
    const { video, scenes } = await seedVideo(env.app, project.id, [
      { prompt: 'Pip waits on the pier', character_names: ['Pip', 'Harbor'], video_prompt: 'Pip looks around', transition_prompt: 'Camera pans to the boat' },
      { prompt: 'Mira steers', character_names: ['Captain Mira'], video_prompt: 'Mira turns the wheel' },
      { prompt: 'Mira smiles at Pip', chain_type: 'CONTINUATION', parent_index: 1 },
      { prompt: 'Who is this?', character_names: ['Nobody'] },
    ]);
    return { scenes, videoId: video.id, ext };
  }

  it('attaches references for ROOT scenes and edits the parent image for CONTINUATION scenes', async () => {
    const { scenes, videoId, ext } = await prepared();
    const first = json<Queued>(await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-images`, payload: { orientation: 'VERTICAL', driver: 'click' } }), 202);
    expect(first.queued.map((j) => j.kind)).toEqual(['image', 'image']);
    expect((first.queued[0]!.extra as { ingredients: unknown[] }).ingredients).toHaveLength(2);
    expect(first.skipped).toEqual([
      { id: scenes[2]!.id, reason: 'parent scene image is not in Flow yet; generate the parent first' },
      { id: scenes[3]!.id, reason: 'unknown entity "Nobody"' },
    ]);
    await completeAll(ext);
    const second = json<Queued>(await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-images`, payload: { orientation: 'VERTICAL' } }), 202);
    expect(second.queued).toHaveLength(1);
    expect(second.queued[0]).toMatchObject({ kind: 'edit_image', driver: 'click' });
    expect(second.queued[0]!.prompt).toContain('Mira smiles at Pip');
    expect((second.queued[0]!.extra as { source: { media_id: string } }).source.media_id).toBeTruthy();
  });

  it('sends a scene whose reference has another shape to the click driver, which sets the aspect', async () => {
    await prepared(); // references: characters portrait, the Harbor landscape
    const { video } = await seedVideo(env.app, project.id, [
      { prompt: 'The harbor at dawn', character_names: ['Harbor'] },
      { prompt: 'Pip alone', character_names: ['Pip'] },
      { prompt: 'Clouds over the sea', character_names: [] },
    ]);
    // Flow Agent drew a 9:16 scene with a 16:9 reference as 16:9 (seen twice 11/12).
    const vertical = json<Queued>(await env.app.inject({ method: 'POST', url: `/videos/${video.id}/scene-images`, payload: { orientation: 'VERTICAL' } }), 202);
    expect(vertical.skipped).toEqual([]);
    expect(vertical.queued.map((j) => j.driver)).toEqual(['click', 'agent', 'agent']);
    // A driver the caller chose is kept.
    const other = await seedVideo(env.app, project.id, [{ prompt: 'The harbor at noon', character_names: ['Harbor'] }]);
    const agent = json<Queued>(await env.app.inject({ method: 'POST', url: `/videos/${other.video.id}/scene-images`, payload: { orientation: 'VERTICAL', driver: 'agent' } }), 202);
    expect(agent.queued.map((j) => j.driver)).toEqual(['agent']);
  });

  it('queues chained videos with transition prompts and first+last frames', async () => {
    const { scenes, videoId, ext } = await prepared();
    json(await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-images`, payload: { orientation: 'VERTICAL', driver: 'click' } }), 202);
    await completeAll(ext);
    json(await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-images`, payload: { orientation: 'VERTICAL' } }), 202);
    await completeAll(ext);

    const payload = { orientation: 'VERTICAL', chain: true, duration_s: 8, model_label: 'Omni 1.2 Flash' };
    const blocked = json<Queued>(await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-videos`, payload: { ...payload, scene_ids: [scenes[2]!.id] } }), 202);
    expect(blocked.skipped).toEqual([{ id: scenes[2]!.id, reason: 'next scene image is not in Flow yet' }]);
    json(await env.app.inject({ method: 'DELETE', url: `/scenes/${scenes[3]!.id}` }), 200);
    const result = json<Queued>(await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-videos`, payload }), 202);
    const [a, b, c] = result.queued;
    type V = { video: { mode: string; start: { media_id: string }; end: { media_id: string } | null } };
    expect(a).toMatchObject({ kind: 'i2v', driver: 'click', prompt: 'Camera pans to the boat' });
    expect((a!.extra as V).video).toMatchObject({ mode: 'first_last', duration_s: 8, resolution: '720p' });
    expect((a!.extra as V).video.end?.media_id).toBe((b!.extra as V).video.start.media_id);
    expect(b!.prompt).toBe('Mira turns the wheel'); // no transition_prompt: falls back to video_prompt
    expect((b!.extra as V).video.mode).toBe('first_last');
    // The last scene of the chain has nothing to run into: first frame only.
    expect((c!.extra as V).video).toMatchObject({ mode: 'first_frame', end: null });

    // An edited image keeps its source's Flow title.
    const assets = json<{ id: string; media_id: string; title: string }[]>(await env.app.inject({ method: 'GET', url: `/projects/${project.id}/flow-assets` }), 200);
    const startAsset = assets.find((x) => x.media_id === (a!.extra as V).video.start.media_id)!;
    const endAsset = assets.find((x) => x.media_id === (a!.extra as V).video.end!.media_id)!;
    json(await env.app.inject({ method: 'PATCH', url: `/flow-assets/${endAsset.id}`, payload: { title: startAsset.title } }), 200);
    json(await env.app.inject({ method: 'POST', url: `/jobs/${a!.id}/cancel` }), 200);
    const shared = json<Queued>(
      await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-videos`, payload: { ...payload, force: true, scene_ids: [scenes[0]!.id] } }),
      202,
    );
    // An image and its edit share a title (one stack in Flow): the extension selects each version before
    // attaching it, so the scene runs into its CONTINUATION.
    expect(shared.skipped).toEqual([]);
    expect((shared.queued[0]!.extra as V).video).toMatchObject({
      mode: 'first_last',
      start: { media_id: startAsset.media_id },
      end: { media_id: endAsset.media_id },
    });
    json(await env.app.inject({ method: 'POST', url: `/jobs/${shared.queued[0]!.id}/cancel` }), 200);

    // A title shared with some other image no longer blocks a frame with a media id: the extension picks it by its picture.
    json(await env.app.inject({ method: 'PATCH', url: `/flow-assets/${endAsset.id}`, payload: { title: 'Mira at the wheel' } }), 200);
    const other = assets.find((x) => x.media_id !== startAsset.media_id && x.media_id !== endAsset.media_id)!;
    json(await env.app.inject({ method: 'PATCH', url: `/flow-assets/${other.id}`, payload: { title: 'Mira at the wheel' } }), 200);
    const picked = json<Queued>(
      await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-videos`, payload: { ...payload, force: true, scene_ids: [scenes[0]!.id] } }),
      202,
    );
    expect(picked.skipped).toEqual([]);
    expect((picked.queued[0]!.extra as V).video.end?.media_id).toBe(endAsset.media_id);
    json(await env.app.inject({ method: 'POST', url: `/jobs/${picked.queued[0]!.id}/cancel` }), 200);

    // A first-frame video selects its start image's version by media id first, so the shared title does not block it.
    const lone = json<Queued>(
      await env.app.inject({
        method: 'POST',
        url: `/videos/${videoId}/scene-videos`,
        payload: { orientation: 'VERTICAL', duration_s: 8, model_label: 'Omni 1.2 Flash', force: true, scene_ids: [scenes[0]!.id] },
      }),
      202,
    );
    expect(lone.skipped).toEqual([]);
    expect((lone.queued[0]!.extra as V).video).toMatchObject({ mode: 'first_frame', end: null, start: { media_id: startAsset.media_id } });
  });

  it('does not count a video that Flow gave an image\'s title as a shared title (seen 10/12)', async () => {
    const { scenes, videoId, ext } = await prepared();
    json(await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-images`, payload: { orientation: 'VERTICAL', driver: 'click' } }), 202);
    await completeAll(ext);
    const assets = json<{ media_id: string; title: string; scene_id: string | null }[]>(await env.app.inject({ method: 'GET', url: `/projects/${project.id}/flow-assets` }), 200);
    const image = assets.find((x) => x.scene_id === scenes[1]!.id)!;
    // Another scene's finished video that Flow titled like this scene's image.
    upsertFlowAsset(env.app.db, { project_id: project.id, media_id: '00000000-0000-4000-8000-00000000a11d', title: image.title, kind: 'video', role: 'scene_video', scene_id: scenes[0]!.id, orientation: 'VERTICAL' });
    const result = json<Queued>(
      await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-videos`, payload: { orientation: 'VERTICAL', mode: 'reference', duration_s: 8, model_label: 'Omni 1.2 Flash', scene_ids: [scenes[1]!.id] } }),
      202,
    );
    expect(result.skipped).toEqual([]);
    expect(result.queued).toHaveLength(1);
  });

  it('supports Omni reference and text modes, and reports unsupported features', async () => {
    const { videoId, ext } = await prepared();
    json(await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-images`, payload: { orientation: 'VERTICAL', driver: 'click' } }), 202);
    await completeAll(ext);
    const refs = json<Queued>(
      await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-videos`, payload: { orientation: 'VERTICAL', mode: 'reference', duration_s: 6, model_label: 'Omni 1.2 Flash' } }),
      202,
    );
    expect(refs.queued[0]).toMatchObject({ kind: 'r2v' });
    expect((refs.queued[0]!.extra as { ingredients: unknown[] }).ingredients).toHaveLength(3); // Pip, Harbor, scene image
    // Veo 3.1 - Lite takes ingredients too (seen 04/12).
    const veoRefs = await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-videos`, payload: { orientation: 'HORIZONTAL', mode: 'reference', duration_s: 8, model_label: 'Veo 3.1 - Lite' } });
    expect(veoRefs.statusCode).toBe(202);
    expect(json<Queued>(veoRefs, 202).queued[0]).toMatchObject({ kind: 'r2v' });
    const upscale = await env.app.inject({ method: 'POST', url: `/videos/${videoId}/upscale` });
    expect(upscale.statusCode).toBe(422);
    expect(JSON.parse(upscale.body)).toMatchObject({ details: { feature: 'video_upscale' } });
    // Veo 3.1 - Lite has no length control: 8 s only. Retired models are unknown.
    const badDuration = await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-videos`, payload: { orientation: 'VERTICAL', duration_s: 6, model_label: 'Veo 3.1 - Lite' } });
    expect(badDuration.statusCode).toBe(400);
    const retired = await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-videos`, payload: { orientation: 'VERTICAL', duration_s: 8, model_label: 'Omni 1.1 Flash' } });
    expect(retired.statusCode).toBe(400);
    const text = json<Queued>(
      await env.app.inject({ method: 'POST', url: `/videos/${videoId}/scene-videos`, payload: { orientation: 'HORIZONTAL', mode: 'text', duration_s: 8, model_label: 'Omni 1.2 Flash' } }),
      202,
    );
    // The Veo reference videos above already hold the scenes that had an image.
    expect(text.queued.map((j) => j.kind)).toEqual(Array(4 - json<Queued>(veoRefs, 202).queued.length).fill('t2v'));
  });

  it('queues a local upload through the click driver', async () => {
    const file = writePng(join(env.root, 'portrait.png'), 600, 900);
    const job = json<QueueJob>(
      await env.app.inject({ method: 'POST', url: `/projects/${project.id}/uploads`, payload: { path: file, entity_id: entities[0]!.id } }),
      202,
    );
    expect(job).toMatchObject({ kind: 'upload', driver: 'click', orientation: 'VERTICAL' });
    const ext = await connect();
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    expect(ext.of('job.assign')[0]!.job.upload).toEqual({ file_url: `http://127.0.0.1:8787/jobs/${job.id}/upload-file`, file_name: 'portrait.png', mime: 'image/png' });
    const served = await env.app.inject({ method: 'GET', url: `/jobs/${job.id}/upload-file` });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect((await env.app.inject({ method: 'POST', url: `/projects/${project.id}/uploads`, payload: { path: 'relative.png' } })).statusCode).toBe(400);
  });

  it('keeps an image sent as the body under the project and queues its upload', async () => {
    const bytes = readFileSync(writePng(join(env.root, 'sent.png'), 600, 900));
    const url = `/projects/${project.id}/uploads/file?entity_id=${entities[0]!.id}&file_name=Pip%20face.png`;
    const job = json<QueueJob>(await env.app.inject({ method: 'POST', url, headers: { 'content-type': 'image/png' }, payload: bytes }), 202);
    expect(job).toMatchObject({ kind: 'upload', driver: 'click', orientation: 'VERTICAL' });
    const extra = job.extra as { upload: { path: string; file_name: string } };
    expect(extra.upload.path.startsWith(join(env.output, ''))).toBe(true);
    expect(extra.upload.file_name).toMatch(/^Pip-face-[0-9a-f]{8}\.png$/);
    expect(readFileSync(extra.upload.path).equals(bytes)).toBe(true);
  });

  it('refuses a body that is not an image, and leaves no file behind a bad request', async () => {
    const png = readFileSync(writePng(join(env.root, 'x.png'), 10, 10));
    const base = `/projects/${project.id}/uploads/file`;
    expect((await env.app.inject({ method: 'POST', url: base, headers: { 'content-type': 'image/png' }, payload: Buffer.from('not an image') })).statusCode).toBe(400);
    expect((await env.app.inject({ method: 'POST', url: base, headers: { 'content-type': 'text/plain' }, payload: 'hi' })).statusCode).toBe(415);
    expect((await env.app.inject({ method: 'POST', url: `${base}?entity_id=e&scene_id=s`, headers: { 'content-type': 'image/png' }, payload: png })).statusCode).toBe(400);
    expect((await env.app.inject({ method: 'POST', url: `${base}?flow_character=true`, headers: { 'content-type': 'image/png' }, payload: png })).statusCode).toBe(400);
    expect(existsSync(join(env.output))).toBe(false);
  });
});

describe('Flow failure classification', () => {
  it('maps policy and minor texts to codes with guidance', () => {
    expect(classifyFlowFailure('This might violate our policies')).toBe('UNSAFE_GENERATION');
    expect(classifyFlowFailure('PUBLIC_ERROR_MINOR_INPUT_IMAGE')).toBe('MINOR_INPUT_IMAGE');
    expect(classifyFlowFailure('Something went wrong')).toBeNull();
    expect(promptFixGuidance('MINOR_INPUT_IMAGE', 'scene')).toMatch(/children/);
    expect(promptFixGuidance('UNSAFE_GENERATION', 'scene')).toMatch(/character_names to \[\]/);
  });
});
