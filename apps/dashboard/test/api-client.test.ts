import { describe, expect, it } from 'vitest';
import { ApiError, apiUrl } from '../src/api/client';
import { cancelJob, getQueueStatus, listJobs, pauseQueue, resumeQueue, retryJob } from '../src/api/queue';
import {
  getActiveProject,
  getCliRoles,
  getReviewFeedback,
  listEntities,
  listProjects,
  listProviderModels,
  listScenes,
  listVideos,
  patchCliRole,
  patchEntity,
  patchProject,
  putReviewFeedback,
  reviewScene,
  setActiveProject,
} from '../src/api/resources';
import { entityImageUrl, filmUrl, sceneClipUrl, sceneMediaUrl } from '../src/lib/media';
import { mockApi } from './fetch-mock';
import { job, queueStatus, scene, video } from './fixtures';

const PAUSE = { paused: false, reason: null, detail: null, job_id: null, batch_id: null, at: null };

describe('resource paths', () => {
  it('calls the Scenewright routes with the right method, path and body', async () => {
    // Every route answers {}: only the requests matter here.
    const { calls } = mockApi({}, () => ({}));
    await listProjects('ACTIVE');
    await listProjects();
    await listEntities('p 1');
    await listVideos('p1');
    await listScenes('v1');
    await getActiveProject();
    await setActiveProject('p1');
    await patchProject('p1', { story: 'New' });
    await patchEntity('e1', { description: null });
    await reviewScene('s1', 'deep', 'VERTICAL');
    await getReviewFeedback('v1');
    await putReviewFeedback('v1', { s1: { rating: 'good' } });
    await getCliRoles();
    await patchCliRole('video_review', { provider: 'claude', model: null, effort: 'high' });
    await listProviderModels('codex', true);
    await listProviderModels('agy');

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /projects?status=ACTIVE',
      'GET /projects',
      'GET /projects/p%201/entities',
      'GET /projects/p1/videos',
      'GET /videos/v1/scenes',
      'GET /active-project',
      'PUT /active-project',
      'PATCH /projects/p1',
      'PATCH /entities/e1',
      'POST /scenes/s1/review',
      'GET /videos/v1/review-feedback',
      'PUT /videos/v1/review-feedback',
      'GET /cli-providers/roles',
      'PATCH /cli-providers/roles',
      'POST /cli-providers/codex/models/refresh',
      'GET /cli-providers/agy/models',
    ]);
    expect(calls[6]?.body).toEqual({ project_id: 'p1' });
    expect(calls[9]?.body).toEqual({ mode: 'deep', orientation: 'VERTICAL' });
    expect(calls[11]?.body).toEqual({ s1: { rating: 'good' } });
    expect(calls[13]?.body).toEqual({ roles: { video_review: { provider: 'claude', model: null, effort: 'high' } } });
  });

  it('turns a server error into an ApiError with the server message', async () => {
    mockApi({ 'GET /projects/nope': () => ({ status: 404, body: { error: 'Project not found' } }) });
    const { getProject } = await import('../src/api/resources');
    await expect(getProject('nope')).rejects.toMatchObject({ name: 'ApiError', status: 404, message: 'Project not found' });
    await expect(getProject('nope')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('queue client', () => {
  it('reads /queue and /jobs and validates them against the shared schemas', async () => {
    const status = queueStatus({ counts: { QUEUED: 2, FAILED: 1 } });
    const { calls } = mockApi({
      'GET /queue': () => status,
      'GET /jobs': () => [job('j1'), job('j2', { status: 'FAILED', error_code: 'TIMEOUT' })],
    });
    expect(await getQueueStatus()).toEqual(status);
    const jobs = await listJobs({ status: 'FAILED' });
    expect(jobs.map((j) => j.id)).toEqual(['j1', 'j2']);
    expect(calls.map((c) => c.path)).toEqual(['/queue', '/jobs?limit=500&status=FAILED']);
  });

  it('sends the confirmation resume requires, and the user pause, cancel and retry bodies', async () => {
    const { calls } = mockApi({
      'POST /queue/resume': () => ({ pause: PAUSE }),
      'POST /queue/pause': () => ({ pause: { ...PAUSE, paused: true, reason: 'user' } }),
      'POST /jobs/j1/cancel': () => job('j1', { status: 'CANCELLED' }),
      'POST /jobs/j1/retry': () => ({ status: 201, body: job('j9', { retry_of: 'j1' }) }),
    });
    expect((await resumeQueue()).paused).toBe(false);
    expect((await pauseQueue('look at Flow')).reason).toBe('user');
    expect((await cancelJob('j1')).status).toBe('CANCELLED');
    expect((await retryJob('j1')).retry_of).toBe('j1');
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', '/queue/resume', { confirm: true }],
      ['POST', '/queue/pause', { detail: 'look at Flow' }],
      ['POST', '/jobs/j1/cancel', {}],
      ['POST', '/jobs/j1/retry', { driver: 'click' }],
    ]);
  });

  it('rejects a /queue answer that does not match the protocol', async () => {
    mockApi({ 'GET /queue': () => ({ paused: true }) });
    await expect(getQueueStatus()).rejects.toThrow(/Unexpected \/queue response at pause/);
  });
});

describe('media URLs', () => {
  it('loads remote references directly and streams local files through the server', () => {
    const s = scene('s1', 0, {
      vertical_image_url: '/Users/me/out/scene_000_s1.png',
      vertical_video_url: 'https://storage.example/clip.mp4',
      horizontal_video_url: 'file:///Users/me/out/h.mp4',
    });
    expect(sceneMediaUrl(s, 'VERTICAL', 'image')).toBe(apiUrl('/local-media/scenes/s1/vertical/image'));
    expect(sceneMediaUrl(s, 'VERTICAL', 'video')).toBe('https://storage.example/clip.mp4');
    expect(sceneMediaUrl(s, 'VERTICAL', 'upscale')).toBeNull();
    expect(sceneClipUrl(s, 'VERTICAL')).toBe('https://storage.example/clip.mp4');
    expect(sceneClipUrl(s, 'HORIZONTAL')).toBe(apiUrl('/local-media/scenes/s1/horizontal/clip'));
    expect(filmUrl(video({ vertical_url: '/tmp/film.mp4' }), 'VERTICAL')).toBe(apiUrl('/local-media/videos/v1/vertical'));
    expect(entityImageUrl({ id: 'e1', reference_image_url: null } as never)).toBeNull();
  });
});
