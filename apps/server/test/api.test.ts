import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActiveProject, Entity, Material, ModelCatalog, Project, Scene, Video } from '@scenewright/shared';
import { createTestApp, json } from './helpers.js';
import { expectedProfile, findGolden } from './golden.js';

const STORY = 'A young fox and an old otter run a fishing boat in a stormy harbor town';
const REALISTIC_PREFIX = 'Real RAW photograph, shot on Canon EOS R5, 35mm lens, natural available light.';

type ProjectWithEntities = Project & { entities: Entity[] };

let app: FastifyInstance;
beforeEach(() => {
  app = createTestApp();
});
afterEach(async () => {
  await app.close();
});

async function createProject(body: Record<string, unknown>): Promise<ProjectWithEntities> {
  return json<ProjectWithEntities>(await app.inject({ method: 'POST', url: '/projects', payload: body }), 201);
}

describe('GET /health', () => {
  it('reports ok', async () => {
    expect(json(await app.inject({ method: 'GET', url: '/health' }), 200)).toEqual({ status: 'ok', service: 'scenewright-server' });
  });
});

describe('project with 3 entities, 1 video, 2 chained scenes', () => {
  it('stores prompts that match Flow Kit except for the two fixed bugs', async () => {
    // Created with the project: Flow Kit's own path. Pip and the lantern go through it.
    const project = await createProject({
      name: 'Harbor Tales',
      story: STORY,
      material: 'realistic',
      entities: [
        { name: 'Pip', entity_type: 'character', description: 'A small red fox with a yellow raincoat and green boots', voice_description: 'Bright, quick voice' },
        { name: 'Brass Lantern', entity_type: 'visual_asset', description: 'A dented brass storm lantern with a glass chimney' },
      ],
    });
    expect(project.entities.map((e) => e.slug)).toEqual(['pip', 'brass_lantern']);

    // Created on its own: Flow Kit stored it raw; Scenewright builds the profile too.
    const harbor = json<Entity>(
      await app.inject({
        method: 'POST',
        url: `/projects/${project.id}/entities`,
        payload: { name: 'Old Harbor', entity_type: 'location', description: 'A misty wooden harbor with fishing boats at dawn' },
      }),
      201,
    );

    const entities = json<Entity[]>(await app.inject({ method: 'GET', url: `/projects/${project.id}/entities` }), 200);
    expect(entities.map((e) => e.name)).toEqual(['Pip', 'Brass Lantern', 'Old Harbor']);
    expect(entities[2]).toEqual(harbor);

    for (const entity of entities) {
      const reference = findGolden((i) => i.material === 'realistic' && i.name === entity.name && i.story === STORY && !i.description?.endsWith('.'));
      // realistic has no character-only style text and no description ends in ".", so this is Flow Kit verbatim
      expect(expectedProfile(reference)).toEqual(reference.flowkit);
      expect({ description: entity.description, image_prompt: entity.image_prompt }).toEqual(reference.flowkit);
    }
    expect(entities[0]?.voice_description).toBe('Bright, quick voice');

    const video = json<Video>(
      await app.inject({ method: 'POST', url: `/projects/${project.id}/videos`, payload: { title: 'Episode 1', orientation: 'VERTICAL' } }),
      201,
    );
    expect(video).toMatchObject({ project_id: project.id, status: 'DRAFT', orientation: 'VERTICAL', display_order: 0, privacy: 'unlisted' });

    const root = json<Scene>(
      await app.inject({
        method: 'POST',
        url: `/videos/${video.id}/scenes`,
        payload: { prompt: 'Pip stands on the pier holding the lantern.', character_names: ['pip', 'brass_lantern', 'old_harbor'] },
      }),
      201,
    );
    const continuation = json<Scene>(
      await app.inject({
        method: 'POST',
        url: `/videos/${video.id}/scenes`,
        payload: {
          prompt: 'Low angle: Pip raises the lantern as waves crash behind.',
          chain_type: 'CONTINUATION',
          parent_scene_id: root.id,
          character_names: ['pip', 'brass_lantern'],
          transition_prompt: 'Camera pushes in as Pip lifts the lantern.',
        },
      }),
      201,
    );

    expect(root).toMatchObject({
      display_order: 0,
      chain_type: 'ROOT',
      parent_scene_id: null,
      source: 'root',
      prompt: `${REALISTIC_PREFIX} Pip stands on the pier holding the lantern.`,
      character_names: ['pip', 'brass_lantern', 'old_harbor'],
      vertical_image_status: 'PENDING',
      horizontal_image_status: 'PENDING',
      vertical_video_status: 'PENDING',
      horizontal_upscale_status: 'PENDING',
    });
    expect(continuation).toMatchObject({
      display_order: 1,
      chain_type: 'CONTINUATION',
      parent_scene_id: root.id,
      prompt: `${REALISTIC_PREFIX} Low angle: Pip raises the lantern as waves crash behind.`,
      transition_prompt: 'Camera pushes in as Pip lifts the lantern.',
    });

    const scenes = json<Scene[]>(await app.inject({ method: 'GET', url: `/videos/${video.id}/scenes` }), 200);
    expect(scenes.map((s) => s.id)).toEqual([root.id, continuation.id]);
  });

  it('builds fixed prompts for a 3D Pixar location and a description ending in "."', async () => {
    const project = await createProject({ name: 'Pixar Harbor', story: STORY, material: '3d_pixar' });
    const location = json<Entity>(
      await app.inject({
        method: 'POST',
        url: `/projects/${project.id}/entities`,
        payload: { name: 'Old Harbor', entity_type: 'location', description: 'A misty wooden harbor.' },
      }),
      201,
    );
    const reference = findGolden((i) => i.material === '3d_pixar' && i.entity_type === 'location' && i.description === 'A misty wooden harbor.');
    expect(reference.flowkit.image_prompt).toContain('harbor.. 3D animated');
    expect(reference.flowkit.image_prompt).toContain('skin, expressive cartoon eyes');
    expect({ description: location.description, image_prompt: location.image_prompt }).toEqual(expectedProfile(reference));
    expect(location.image_prompt).not.toMatch(/\.\.|skin|eyes/);
  });
});

describe('projects', () => {
  it('validates input at the boundary', async () => {
    const missingName = await app.inject({ method: 'POST', url: '/projects', payload: {} });
    expect(missingName.statusCode).toBe(400);
    const unknownField = await app.inject({ method: 'POST', url: '/projects', payload: { name: 'x', style: '3D' } });
    expect(unknownField.statusCode).toBe(400);
    const badMaterial = await app.inject({ method: 'POST', url: '/projects', payload: { name: 'x', material: 'nope' } });
    expect(json<{ error: string }>(badMaterial, 400).error).toMatch(/Unknown material/);
    const dupes = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { name: 'x', entities: [{ name: 'Pip' }, { name: 'PIP!' }] },
    });
    expect(json<{ error: string }>(dupes, 400).error).toMatch(/Duplicate entity slugs: pip/);
    expect(json<Project[]>(await app.inject({ method: 'GET', url: '/projects' }), 200)).toEqual([]);
  });

  it('lists newest first, filters by status, updates and deletes', async () => {
    const first = await createProject({ name: 'First' });
    const second = await createProject({ name: 'Second', allow_music: true });
    expect(second.allow_music).toBe(true);
    expect(first).toMatchObject({ material: 'realistic', language: 'en', status: 'ACTIVE', video_model_family: 'veo', allow_voice: false });

    const list = json<Project[]>(await app.inject({ method: 'GET', url: '/projects' }), 200);
    expect(list.map((p) => p.name)).toEqual(['Second', 'First']);

    const archived = json<Project>(
      await app.inject({ method: 'PATCH', url: `/projects/${first.id}`, payload: { status: 'ARCHIVED', story: null } }),
      200,
    );
    expect(archived).toMatchObject({ status: 'ARCHIVED', story: null });
    expect(archived.updated_at >= first.updated_at).toBe(true);
    const onlyArchived = json<Project[]>(await app.inject({ method: 'GET', url: '/projects?status=ARCHIVED' }), 200);
    expect(onlyArchived.map((p) => p.id)).toEqual([first.id]);
    expect((await app.inject({ method: 'PATCH', url: `/projects/${first.id}`, payload: { material: 'nope' } })).statusCode).toBe(400);

    expect(json(await app.inject({ method: 'DELETE', url: `/projects/${first.id}` }), 200)).toEqual({ ok: true });
    expect((await app.inject({ method: 'GET', url: `/projects/${first.id}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/projects/${first.id}` })).statusCode).toBe(404);
  });

  it('deleting a project through the API removes its videos, scenes and entity links', async () => {
    const project = await createProject({ name: 'Doomed', entities: [{ name: 'Pip' }] });
    const video = json<Video>(await app.inject({ method: 'POST', url: `/projects/${project.id}/videos`, payload: { title: 'Ep' } }), 201);
    const scene = json<Scene>(await app.inject({ method: 'POST', url: `/videos/${video.id}/scenes`, payload: { prompt: 'x' } }), 201);

    await app.inject({ method: 'DELETE', url: `/projects/${project.id}` });
    expect((await app.inject({ method: 'GET', url: `/videos/${video.id}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/scenes/${scene.id}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/entities/${project.entities[0]?.id}` })).statusCode).toBe(404);
  });
});

describe('entities', () => {
  it('rejects a slug already used in the project, links and unlinks existing entities', async () => {
    const a = await createProject({ name: 'A', entities: [{ name: 'Pip' }] });
    const b = await createProject({ name: 'B' });
    const pip = a.entities[0]!;

    const clash = await app.inject({ method: 'POST', url: `/projects/${a.id}/entities`, payload: { name: 'pip' } });
    expect(clash.statusCode).toBe(409);

    expect(json(await app.inject({ method: 'PUT', url: `/projects/${b.id}/entities/${pip.id}` }), 200)).toEqual({ ok: true });
    expect(json<Entity[]>(await app.inject({ method: 'GET', url: `/projects/${b.id}/entities` }), 200).map((e) => e.id)).toEqual([pip.id]);
    expect(json(await app.inject({ method: 'DELETE', url: `/projects/${b.id}/entities/${pip.id}` }), 200)).toEqual({ ok: true });
    expect((await app.inject({ method: 'DELETE', url: `/projects/${b.id}/entities/${pip.id}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/projects/missing/entities` })).statusCode).toBe(404);
  });

  it('patches raw fields, re-slugs on rename and deletes', async () => {
    const project = await createProject({ name: 'A', entities: [{ name: 'Pip' }, { name: 'Mira' }] });
    const [pip, mira] = project.entities as [Entity, Entity];

    const renamed = json<Entity>(
      await app.inject({ method: 'PATCH', url: `/entities/${pip.id}`, payload: { name: 'Pip the Fox', media_id: 'abc', image_prompt: 'custom' } }),
      200,
    );
    expect(renamed).toMatchObject({ name: 'Pip the Fox', slug: 'pip_the_fox', media_id: 'abc', image_prompt: 'custom' });
    expect((await app.inject({ method: 'PATCH', url: `/entities/${mira.id}`, payload: { name: 'Pip the fox' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PATCH', url: `/entities/${mira.id}`, payload: { entity_type: 'spaceship' } })).statusCode).toBe(400);

    expect(json(await app.inject({ method: 'DELETE', url: `/entities/${pip.id}` }), 200)).toEqual({ ok: true });
    expect(json<Entity[]>(await app.inject({ method: 'GET', url: `/projects/${project.id}/entities` }), 200).map((e) => e.id)).toEqual([mira.id]);
  });
});

describe('videos and scenes', () => {
  async function setup() {
    const project = await createProject({ name: 'P', material: 'anime' });
    const video = json<Video>(await app.inject({ method: 'POST', url: `/projects/${project.id}/videos`, payload: { title: 'Ep' } }), 201);
    return { project, video };
  }

  it('enforces the scene chain rules', async () => {
    const { project, video } = await setup();
    const other = json<Video>(await app.inject({ method: 'POST', url: `/projects/${project.id}/videos`, payload: { title: 'Other' } }), 201);
    expect(other.display_order).toBe(1);
    const root = json<Scene>(await app.inject({ method: 'POST', url: `/videos/${video.id}/scenes`, payload: { prompt: 'a' } }), 201);
    const foreign = json<Scene>(await app.inject({ method: 'POST', url: `/videos/${other.id}/scenes`, payload: { prompt: 'z' } }), 201);

    const post = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: `/videos/${video.id}/scenes`, payload });
    expect((await post({ prompt: 'b', chain_type: 'CONTINUATION' })).statusCode).toBe(400);
    expect((await post({ prompt: 'b', parent_scene_id: root.id })).statusCode).toBe(400);
    expect((await post({ prompt: 'b', chain_type: 'CONTINUATION', parent_scene_id: foreign.id })).statusCode).toBe(400);
    expect((await post({ prompt: '' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/videos/missing/scenes', payload: { prompt: 'x' } })).statusCode).toBe(404);

    const child = json<Scene>(await post({ prompt: 'b', chain_type: 'CONTINUATION', parent_scene_id: root.id }), 201);
    const cycle = await app.inject({ method: 'PATCH', url: `/scenes/${root.id}`, payload: { chain_type: 'CONTINUATION', parent_scene_id: child.id } });
    expect(json<{ error: string }>(cycle, 400).error).toMatch(/cycle/);
    const toRoot = await app.inject({ method: 'PATCH', url: `/scenes/${child.id}`, payload: { chain_type: 'ROOT', parent_scene_id: null } });
    expect(json<Scene>(toRoot, 200)).toMatchObject({ chain_type: 'ROOT', parent_scene_id: null });
  });

  it('prefixes the material style once, inserts with shifting, patches media slots and cleans up', async () => {
    const { video } = await setup();
    const prefix = 'Anime style, cel-shaded, vibrant colors, clean linework, dramatic anime lighting.';
    const post = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: `/videos/${video.id}/scenes`, payload });

    const a = json<Scene>(await post({ prompt: 'a' }), 201);
    const b = json<Scene>(await post({ prompt: `${prefix} b`, source: 'system' }), 201);
    expect(a.prompt).toBe(`${prefix} a`);
    expect(b.prompt).toBe(`${prefix} b`);

    const inserted = json<Scene>(await post({ prompt: 'mid', chain_type: 'INSERT', display_order: 1, source: 'user' }), 201);
    const ordered = json<Scene[]>(await app.inject({ method: 'GET', url: `/videos/${video.id}/scenes` }), 200);
    expect(ordered.map((s) => [s.id, s.display_order])).toEqual([[a.id, 0], [inserted.id, 1], [b.id, 2]]);

    const patched = json<Scene>(
      await app.inject({
        method: 'PATCH',
        url: `/scenes/${a.id}`,
        payload: { horizontal_image_status: 'COMPLETED', horizontal_image_media_id: 'm-1', character_names: ['pip'], narrator_text: 'Hello' },
      }),
      200,
    );
    expect(patched).toMatchObject({ horizontal_image_status: 'COMPLETED', horizontal_image_media_id: 'm-1', vertical_image_status: 'PENDING', character_names: ['pip'], narrator_text: 'Hello' });
    expect((await app.inject({ method: 'PATCH', url: `/scenes/${a.id}`, payload: { vertical_video_status: 'DONE' } })).statusCode).toBe(400);

    const cleanup = await app.inject({ method: 'DELETE', url: `/videos/${video.id}/scenes?source=system` });
    expect(json(cleanup, 200)).toEqual({ deleted: 1, remaining: 2 });
    const left = json<Scene[]>(await app.inject({ method: 'GET', url: `/videos/${video.id}/scenes` }), 200);
    expect(left.map((s) => [s.id, s.display_order])).toEqual([[a.id, 0], [inserted.id, 1]]);

    expect(json(await app.inject({ method: 'DELETE', url: `/scenes/${a.id}` }), 200)).toEqual({ ok: true });
    expect((await app.inject({ method: 'GET', url: `/scenes/${a.id}` })).statusCode).toBe(404);
  });

  it('patches and deletes videos', async () => {
    const { video } = await setup();
    const patched = json<Video>(
      await app.inject({ method: 'PATCH', url: `/videos/${video.id}`, payload: { status: 'COMPLETED', target_duration_s: 60, privacy: 'private' } }),
      200,
    );
    expect(patched).toMatchObject({ status: 'COMPLETED', target_duration_s: 60, privacy: 'private' });
    expect((await app.inject({ method: 'PATCH', url: `/videos/${video.id}`, payload: { orientation: 'SQUARE' } })).statusCode).toBe(400);
    expect(json(await app.inject({ method: 'DELETE', url: `/videos/${video.id}` }), 200)).toEqual({ ok: true });
    expect((await app.inject({ method: 'PATCH', url: `/videos/${video.id}`, payload: { title: 'x' } })).statusCode).toBe(404);
  });
});

describe('active project', () => {
  it('falls back to the newest project, honours an explicit choice and forgets deleted projects', async () => {
    expect(json<ActiveProject>(await app.inject({ method: 'GET', url: '/active-project' }), 200).source).toBe('none');

    const older = await createProject({ name: 'Older' });
    const newer = await createProject({ name: 'Newer' });
    expect(json<ActiveProject>(await app.inject({ method: 'GET', url: '/active-project' }), 200)).toMatchObject({
      project_id: newer.id,
      source: 'fallback_most_recent',
    });

    const video = json<Video>(await app.inject({ method: 'POST', url: `/projects/${older.id}/videos`, payload: { title: 'Ep', orientation: 'HORIZONTAL' } }), 201);
    const set = json<ActiveProject>(await app.inject({ method: 'PUT', url: '/active-project', payload: { project_id: older.id } }), 200);
    expect(set).toEqual({
      project_id: older.id,
      project_name: 'Older',
      video_id: video.id,
      orientation: 'HORIZONTAL',
      material: 'realistic',
      status: 'ACTIVE',
      source: 'explicit',
    });
    expect((await app.inject({ method: 'PUT', url: '/active-project', payload: { project_id: 'missing' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: '/active-project', payload: {} })).statusCode).toBe(400);

    await app.inject({ method: 'DELETE', url: `/projects/${older.id}` });
    expect(json<ActiveProject>(await app.inject({ method: 'GET', url: '/active-project' }), 200)).toMatchObject({
      project_id: newer.id,
      source: 'fallback_most_recent',
    });

    await app.inject({ method: 'PUT', url: '/active-project', payload: { project_id: newer.id } });
    expect(json(await app.inject({ method: 'DELETE', url: '/active-project' }), 200)).toEqual({ ok: true });
    expect(json<ActiveProject>(await app.inject({ method: 'GET', url: '/active-project' }), 200).source).toBe('fallback_most_recent');
  });
});

describe('materials', () => {
  it('lists 13 built-ins, manages custom materials and uses their style for entities', async () => {
    const all = json<Material[]>(await app.inject({ method: 'GET', url: '/materials' }), 200);
    expect(all).toHaveLength(13);
    expect(all.every((m) => m.is_builtin)).toBe(true);
    expect(json<Material>(await app.inject({ method: 'GET', url: '/materials/lego' }), 200).name).toBe('LEGO');
    expect((await app.inject({ method: 'GET', url: '/materials/nope' })).statusCode).toBe(404);

    const builtinClash = await app.inject({ method: 'POST', url: '/materials', payload: { id: 'anime', name: 'x', style_instruction: 'long enough text' } });
    expect(builtinClash.statusCode).toBe(400);

    const created = json<Material>(
      await app.inject({
        method: 'POST',
        url: '/materials',
        payload: { id: 'paper_cutout', name: 'Paper Cutout', style_instruction: 'Layered paper cutout style.', scene_prefix: 'Paper cutout style.' },
      }),
      201,
    );
    expect(created).toEqual({
      id: 'paper_cutout',
      name: 'Paper Cutout',
      style_instruction: 'Layered paper cutout style.',
      environment_style_instruction: null,
      negative_prompt: null,
      scene_prefix: 'Paper cutout style.',
      lighting: 'Studio lighting, highly detailed',
      is_builtin: false,
    });
    expect((await app.inject({ method: 'POST', url: '/materials', payload: { id: 'paper_cutout', name: 'x', style_instruction: 'long enough text' } })).statusCode).toBe(409);

    const project = await createProject({ name: 'Paper', material: 'paper_cutout', entities: [{ name: 'Bridge', entity_type: 'location', description: 'A rope bridge' }] });
    expect(project.entities[0]?.image_prompt).toMatch(/^Reference image of A rope bridge\. Layered paper cutout style\. COMPOSITION: Establishing shot/);

    expect((await app.inject({ method: 'DELETE', url: '/materials/paper_cutout' })).statusCode).toBe(409);
    await app.inject({ method: 'DELETE', url: `/projects/${project.id}` });
    expect(json(await app.inject({ method: 'DELETE', url: '/materials/paper_cutout' }), 200)).toEqual({ ok: true });
    expect((await app.inject({ method: 'DELETE', url: '/materials/realistic' })).statusCode).toBe(400);
  });
});

describe('models', () => {
  it('lists Flow models by UI label and persists default choices', async () => {
    const catalog = json<ModelCatalog>(await app.inject({ method: 'GET', url: '/models' }), 200);
    expect(catalog.default_image_model).toBe('NANO_BANANA_3');
    expect(catalog.default_video_model).toBe('VEO_3_1_LITE');
    // Every model some account tier offers stays listed; the extension falls back when Flow lacks one.
    expect(catalog.image_models.map((m) => m.ui_label)).toEqual(['Nano Banana 3', 'Nano Banana Pro', 'Nano Banana 2.1', 'Nano Banana 2 Lite']);
    expect(catalog.video_models.map((m) => m.ui_label)).toEqual(['Veo 3.1 - Lite', 'Omni 1.2 Flash']);
    expect([...catalog.image_models, ...catalog.video_models].every((m) => m.verified_in_ui)).toBe(true);
    expect((await app.inject({ method: 'PATCH', url: '/models', payload: { default_video_model: 'OMNI_1_1_FLASH' } })).statusCode).toBe(400);

    const updated = json<ModelCatalog>(
      await app.inject({ method: 'PATCH', url: '/models', payload: { default_image_model: 'NANO_BANANA_2_1', default_video_model: 'OMNI_1_2_FLASH' } }),
      200,
    );
    expect(updated).toMatchObject({ default_image_model: 'NANO_BANANA_2_1', default_video_model: 'OMNI_1_2_FLASH' });
    expect(json<ModelCatalog>(await app.inject({ method: 'GET', url: '/models' }), 200).default_video_model).toBe('OMNI_1_2_FLASH');
    expect((await app.inject({ method: 'PATCH', url: '/models', payload: { default_image_model: 'IMAGEN_9' } })).statusCode).toBe(400);
    const pro = json<ModelCatalog>(await app.inject({ method: 'PATCH', url: '/models', payload: { default_image_model: 'NANO_BANANA_PRO' } }), 200);
    expect(pro.default_image_model).toBe('NANO_BANANA_PRO');
  });
});

describe('errors', () => {
  it('returns 404 for unknown routes and 400 for malformed JSON', async () => {
    expect((await app.inject({ method: 'GET', url: '/nope' })).statusCode).toBe(404);
    const malformed = await app.inject({ method: 'POST', url: '/projects', headers: { 'content-type': 'application/json' }, payload: '{bad' });
    expect(malformed.statusCode).toBe(400);
  });
});
