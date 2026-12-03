import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Project, Scene, SceneReview, Video } from '@scenewright/shared';
import { allowedOrigins } from '../src/dashboard/cors.js';
import { resolveInside } from '../src/dashboard/dashboard-static.js';
import { parseRange } from '../src/dashboard/file-response.js';
import { createTestApp, json } from './helpers.js';

let app: FastifyInstance;
let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sw-dashboard-'));
  const dist = join(tmp, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(dist, 'assets', 'app-abc.js'), 'console.log(1)');
  writeFileSync(join(tmp, 'secret.txt'), 'nope');
  process.env.SCENEWRIGHT_DASHBOARD_DIR = dist;
});

afterAll(() => {
  delete process.env.SCENEWRIGHT_DASHBOARD_DIR;
  rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  app = createTestApp();
});

afterEach(async () => {
  await app.close();
});

async function seed(): Promise<{ project: Project; video: Video; scenes: Scene[] }> {
  const project = json<Project>(await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Board test', story: 'A fox at sea' } }), 201);
  const video = json<Video>(await app.inject({ method: 'POST', url: `/projects/${project.id}/videos`, payload: { title: 'Ep 1', orientation: 'VERTICAL' } }), 201);
  const scenes: Scene[] = [];
  for (const prompt of ['Fox wakes up', 'Fox sails out']) {
    scenes.push(json<Scene>(await app.inject({ method: 'POST', url: `/videos/${video.id}/scenes`, payload: { prompt } }), 201));
  }
  return { project, video, scenes };
}

describe('CORS for the dashboard dev server', () => {
  let dev: FastifyInstance;
  beforeEach(() => {
    process.env.SCENEWRIGHT_DASHBOARD_DEV = '1';
    dev = createTestApp();
    delete process.env.SCENEWRIGHT_DASHBOARD_DEV;
  });
  afterEach(async () => {
    await dev.close();
  });

  it.each(['http://127.0.0.1:5173', 'http://localhost:5173'])('answers a preflight from the Vite origin %s when the dev flag is set', async (origin) => {
    const res = await dev.inject({ method: 'OPTIONS', url: '/projects', headers: { origin, 'access-control-request-method': 'POST' } });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(origin);
    expect(String(res.headers['access-control-allow-methods'])).toContain('PATCH');
  });

  it('adds the header to normal and error responses for that origin only', async () => {
    const missing = await dev.inject({ method: 'GET', url: '/projects/nope', headers: { origin: 'http://127.0.0.1:5173' } });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['access-control-allow-origin']).toBe('http://127.0.0.1:5173');
    for (const origin of ['http://localhost:5174', 'https://evil.example']) {
      const foreign = await dev.inject({ method: 'GET', url: '/health', headers: { origin } });
      expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('allows no other origin by default, and only opted-in origins otherwise', async () => {
    expect([...allowedOrigins({})]).toEqual([]);
    expect([...allowedOrigins({ SCENEWRIGHT_DASHBOARD_DEV: '1' })]).toEqual(['http://127.0.0.1:5173', 'http://localhost:5173']);
    expect([...allowedOrigins({ SCENEWRIGHT_DASHBOARD_ORIGINS: 'http://127.0.0.1:4000/, http://a.local' })]).toEqual(['http://127.0.0.1:4000', 'http://a.local']);
    const preflight = await app.inject({ method: 'OPTIONS', url: '/projects', headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST' } });
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('static dashboard', () => {
  it('serves index, hashed assets and falls back to index for client routes', async () => {
    const index = await app.inject({ method: 'GET', url: '/dashboard/' });
    expect(index.statusCode).toBe(200);
    expect(index.headers['content-type']).toContain('text/html');
    const asset = await app.inject({ method: 'GET', url: '/dashboard/assets/app-abc.js' });
    expect(asset.body).toBe('console.log(1)');
    expect(asset.headers['cache-control']).toContain('immutable');
    const route = await app.inject({ method: 'GET', url: '/dashboard/projects/123' });
    expect(route.body).toContain('id="root"');
    expect((await app.inject({ method: 'GET', url: '/dashboard/missing.js' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/dashboard' })).statusCode).toBe(302);
    const root = await app.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(302);
    expect(root.headers.location).toBe('/dashboard/');
  });

  it('never leaves the dist directory', async () => {
    const res = await app.inject({ method: 'GET', url: '/dashboard/..%2Fsecret.txt' });
    expect(res.body).not.toContain('nope');
    expect(resolveInside('/srv/dist', '../secret.txt')).toBeNull();
    expect(resolveInside('/srv/dist', 'a/../../x')).toBeNull();
    expect(resolveInside('/srv/dist', 'assets/a.js')).toBe('/srv/dist/assets/a.js');
  });
});

describe('local media', () => {
  it('streams a scene image stored as a local path, with byte ranges', async () => {
    const { scenes } = await seed();
    const scene = scenes[0]!;
    const file = join(tmp, 'scene.png');
    writeFileSync(file, Buffer.from('0123456789'));
    json(await app.inject({ method: 'PATCH', url: `/scenes/${scene.id}`, payload: { vertical_image_url: file } }), 200);

    const full = await app.inject({ method: 'GET', url: `/local-media/scenes/${scene.id}/vertical/image` });
    expect(full.statusCode).toBe(200);
    expect(full.headers['content-type']).toBe('image/png');
    expect(full.body).toBe('0123456789');

    const part = await app.inject({ method: 'GET', url: `/local-media/scenes/${scene.id}/vertical/image`, headers: { range: 'bytes=2-4' } });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 2-4/10');
    expect(part.body).toBe('234');

    expect((await app.inject({ method: 'GET', url: `/local-media/scenes/${scene.id}/horizontal/image` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/local-media/scenes/${scene.id}/vertical/clip` })).statusCode).toBe(404);
  });

  it('refuses non-media files and remote URLs', async () => {
    const { scenes } = await seed();
    const scene = scenes[0]!;
    json(await app.inject({ method: 'PATCH', url: `/scenes/${scene.id}`, payload: { vertical_image_url: join(tmp, 'secret.txt'), vertical_video_url: 'https://example.com/a.mp4' } }), 200);
    expect((await app.inject({ method: 'GET', url: `/local-media/scenes/${scene.id}/vertical/image` })).statusCode).toBe(415);
    expect((await app.inject({ method: 'GET', url: `/local-media/scenes/${scene.id}/vertical/video` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/local-media/scenes/${scene.id}/sideways/image` })).statusCode).toBe(400);
  });

  it('parses ranges', () => {
    expect(parseRange(undefined, 10)).toBeNull();
    expect(parseRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
    expect(parseRange('bytes=5-', 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange('bytes=5-100', 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange('bytes=10-', 10)).toBe('unsatisfiable');
    expect(parseRange('bytes=0-1,4-5', 10)).toBeNull();
  });
});

describe('review board feedback', () => {
  const review: SceneReview = {
    scene_id: 'x',
    overall_score: 7.5,
    verdict: 'good',
    dimensions: { character_consistency: 8, prompt_adherence: 7, motion_quality: 7, visual_fidelity: 8, temporal_coherence: 7, composition: 8 },
    errors: [],
    usable_segments: [],
    fix_guide: 'Keep it.',
    frames_analyzed: 8,
    fps_used: 1,
    has_critical_errors: false,
    provider: 'claude',
  };

  it('starts empty, stores ratings, notes, history and AI reviews per video', async () => {
    const { video, scenes } = await seed();
    const [a, b] = [scenes[0]!, scenes[1]!];
    expect(json(await app.inject({ method: 'GET', url: `/videos/${video.id}/review-feedback` }), 200)).toEqual({});

    const body = {
      [a.id]: { rating: 'redo', text: 'Hands melt', ai_review: { ...review, scene_id: a.id } },
      [b.id]: { history: [{ rating: 'skip', text: '', resolved_at: '2026-12-04T01:02:03.000Z' }] },
    };
    expect(json(await app.inject({ method: 'PUT', url: `/videos/${video.id}/review-feedback`, payload: body }), 200)).toEqual(body);
    expect(json(await app.inject({ method: 'GET', url: `/videos/${video.id}/review-feedback` }), 200)).toEqual(body);

    // A deleted scene drops out of what is read back.
    json(await app.inject({ method: 'DELETE', url: `/scenes/${b.id}` }), 200);
    expect(Object.keys(json<Record<string, unknown>>(await app.inject({ method: 'GET', url: `/videos/${video.id}/review-feedback` }), 200))).toEqual([a.id]);
  });

  it('rejects unknown scenes, bad ratings and unknown videos', async () => {
    const { video, scenes } = await seed();
    const other = await seed();
    const foreign = await app.inject({ method: 'PUT', url: `/videos/${video.id}/review-feedback`, payload: { [other.scenes[0]!.id]: { rating: 'good' } } });
    expect(foreign.statusCode).toBe(400);
    const bad = await app.inject({ method: 'PUT', url: `/videos/${video.id}/review-feedback`, payload: { [scenes[0]!.id]: { rating: 'meh' } } });
    expect(bad.statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/videos/missing/review-feedback' })).statusCode).toBe(404);
  });
});
