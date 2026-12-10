import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, QueueJob } from '@scenewright/shared';
import { json } from './helpers.js';
import { FakeExtension, createQueueTestEnv, getJob, seedProject, type QueueTestEnv } from './queue-helpers.js';

interface Listing {
  source: 'flow' | 'builtin';
  read_at: string | null;
  voices: { name: string; gender: string | null; description: string; sample_url: string }[];
}
interface PreviewOutcome {
  status: 'ready' | 'queued';
  voice: string;
  key: string;
  url: string;
  job?: QueueJob;
}

let env: QueueTestEnv;
let project: Project;
let previousHome: string | undefined;

/** A tiny but valid WAV header plus two samples. */
function wav(): Buffer {
  const data = Buffer.from([0, 0, 1, 0]);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24000, 24);
  header.writeUInt32LE(48000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const FLOW_VOICES = [
  { name: 'Kore', description: 'Female, firm, mid pitch' },
  { name: 'Fenrir', description: 'Male, excitable, younger pitch' },
  { name: 'Nova', description: 'Female, bright, high pitch' },
];

beforeEach(async () => {
  env = await createQueueTestEnv();
  previousHome = process.env.SCENEWRIGHT_HOME;
  process.env.SCENEWRIGHT_HOME = env.root;
  ({ project } = await seedProject(env.app));
});
afterEach(async () => {
  if (previousHome === undefined) delete process.env.SCENEWRIGHT_HOME;
  else process.env.SCENEWRIGHT_HOME = previousHome;
  await env.cleanup();
});

async function connect(): Promise<FakeExtension> {
  const ext = new FakeExtension('ext');
  env.app.queue.connect(ext);
  await env.app.queue.receive(ext, { type: 'hello', extension_version: '0.1.0', flow_tab_url: null });
  return ext;
}

const list = async () => json<Listing>(await env.app.inject({ method: 'GET', url: '/flow-voices' }), 200);
const preview = (payload: Record<string, unknown>, id = project.id) =>
  env.app.inject({ method: 'POST', url: `/projects/${id}/flow-voices/preview`, payload });

describe('Flow voices', () => {
  it('lists the built-in voices with gender and Flow\'s stock sample before Flow was read', async () => {
    const listing = await list();
    expect(listing).toMatchObject({ source: 'builtin', read_at: null });
    expect(listing.voices).toHaveLength(30);
    expect(listing.voices.find((voice) => voice.name === 'Kore')).toEqual({
      name: 'Kore',
      gender: 'female',
      description: 'Female, firm, mid pitch',
      sample_url: 'https://www.gstatic.com/aitestkitchen/voices/samples/Kore.wav',
    });
    expect(listing.voices.find((voice) => voice.name === 'Pulcherrima')?.gender).toBe('ungendered');
  });

  it('re-reads the list from Flow and serves what the extension read', async () => {
    const ext = await connect();
    const job = json<QueueJob>(await env.app.inject({ method: 'POST', url: `/projects/${project.id}/flow-voices/refresh` }), 202);
    expect(job).toMatchObject({ kind: 'voice', driver: 'click' });
    // A second refresh while one is open reuses it.
    expect(json<QueueJob>(await env.app.inject({ method: 'POST', url: `/projects/${project.id}/flow-voices/refresh` }), 202).id).toBe(job.id);

    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const spec = ext.of('job.assign')[0]!.job;
    expect(spec).toMatchObject({ kind: 'voice', voice: { preview: null } });
    await env.app.queue.receive(ext, { type: 'job.voice_result', job_id: spec.job_id, voices: FLOW_VOICES, preview: null });

    expect(await getJob(env.app, job.id)).toMatchObject({ status: 'SUCCEEDED', result: { voices: 3 } });
    const listing = await list();
    expect(listing.source).toBe('flow');
    expect(listing.read_at).not.toBeNull();
    expect(listing.voices.map((voice) => voice.name)).toEqual(['Kore', 'Fenrir', 'Nova']);
  });

  it('has Flow speak a line, stores the audio and answers the same request from the cache', async () => {
    const ext = await connect();
    const body = { voice: 'kore', text: 'Xin chào, tôi là Lan.', style: 'Nói chậm, ấm áp' };
    const queued = json<PreviewOutcome>(await preview(body), 202);
    expect(queued).toMatchObject({ status: 'queued', voice: 'Kore' });
    expect(queued.url).toBe(`/flow-voices/previews/${queued.key}`);
    // The same request while the job runs gets the same job.
    expect(json<PreviewOutcome>(await preview(body), 202).job?.id).toBe(queued.job?.id);
    expect((await env.app.inject({ method: 'GET', url: queued.url })).statusCode).toBe(404);

    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const spec = ext.of('job.assign')[0]!.job;
    expect(spec.voice).toEqual({ preview: { name: 'Kore', text: 'Xin chào, tôi là Lan.', style: 'Nói chậm, ấm áp' } });
    const audio = wav();
    await env.app.queue.receive(ext, {
      type: 'job.voice_result',
      job_id: spec.job_id,
      voices: FLOW_VOICES,
      preview: { mime: 'audio/wav', audio_base64: audio.toString('base64') },
    });

    const job = await getJob(env.app, spec.job_id);
    expect(job).toMatchObject({ status: 'SUCCEEDED', flow_title: 'Kore', result: { voice: 'Kore', key: queued.key, url: queued.url } });
    expect(job.output_path).toBe(join(env.root, 'voice-previews', `${queued.key}.wav`));
    expect(existsSync(job.output_path!)).toBe(true);

    const served = await env.app.inject({ method: 'GET', url: queued.url });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('audio/wav');
    expect(served.rawPayload.equals(audio)).toBe(true);

    expect(json<PreviewOutcome>(await preview(body), 200)).toEqual({ status: 'ready', voice: 'Kore', key: queued.key, url: queued.url });
    // A different style is a different preview.
    expect((await preview({ ...body, style: 'Hào hứng' })).statusCode).toBe(202);
  });

  it('fails a preview when Flow played nothing or the audio is not WAV', async () => {
    const ext = await connect();
    json(await preview({ voice: 'Fenrir', text: 'Một' }), 202);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(1));
    const first = ext.of('job.assign')[0]!.job;
    await env.app.queue.receive(ext, { type: 'job.voice_result', job_id: first.job_id, voices: FLOW_VOICES, preview: null });
    expect(await getJob(env.app, first.job_id)).toMatchObject({ status: 'FAILED', error_code: 'DOWNLOAD_FAILED' });

    json(await preview({ voice: 'Fenrir', text: 'Hai' }), 202);
    await vi.waitFor(() => expect(ext.of('job.assign')).toHaveLength(2));
    const second = ext.of('job.assign')[1]!.job;
    await env.app.queue.receive(ext, {
      type: 'job.voice_result',
      job_id: second.job_id,
      voices: FLOW_VOICES,
      preview: { mime: 'audio/wav', audio_base64: Buffer.from('not audio').toString('base64') },
    });
    expect(await getJob(env.app, second.job_id)).toMatchObject({ status: 'FAILED', error_code: 'VALIDATION_FAILED' });
  });

  it('refuses unknown voices, long lines and projects without a Flow project', async () => {
    expect((await preview({ voice: 'Nobody', text: 'Hi' })).statusCode).toBe(400);
    expect((await preview({ voice: 'Kore', text: 'x'.repeat(121) })).statusCode).toBe(400);
    expect((await preview({ voice: 'Kore', text: '' })).statusCode).toBe(400);
    const unlinked = json<Project>(await env.app.inject({ method: 'POST', url: '/projects', payload: { name: 'Unlinked' } }), 201);
    expect((await preview({ voice: 'Kore', text: 'Hi' }, unlinked.id)).statusCode).toBe(409);
    expect((await env.app.inject({ method: 'POST', url: `/projects/${unlinked.id}/flow-voices/refresh` })).statusCode).toBe(409);
    expect((await env.app.inject({ method: 'GET', url: '/flow-voices/previews/not-a-key' })).statusCode).toBe(400);
  });
});
