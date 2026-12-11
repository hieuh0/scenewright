import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Project, Scene, Video } from '@scenewright/shared';
import { PassThrough } from 'node:stream';
import { claudeSegment, collect, readStdin, renderLine, scenewrightSegment, serverBaseUrl, type FetchLike } from '../src/statusline/statusline.js';
import { createTestApp, json } from './helpers.js';

// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\x1b\[\d+m/g, '');

/** A port nothing listens on: bind, read the port, close. */
async function closedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

const CLAUDE_JSON = JSON.stringify({
  model: { display_name: 'Opus' },
  context_window: { used_percentage: 14.7 },
  rate_limits: { five_hour: { used_percentage: 18 }, seven_day: { used_percentage: 67.2 } },
});

/**
 * This block checks what the line shows, not how fast: under a full parallel test run one request can
 * take longer than the statusline's own 800 ms budget and the line would read empty. Speed is checked
 * by "reports down quickly" below.
 */
const CONTENT_TIMEOUT_MS = 10_000;

describe('statusline against a live server', () => {
  let app: FastifyInstance;
  let base: string;

  beforeEach(async () => {
    app = createTestApp();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });

  afterEach(async () => {
    await app.close();
  });

  it('shows the active project, scene progress and a paused queue with its reason', async () => {
    const project = json<Project>(await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Operation Hormuz Strait', story: 'Ships' } }), 201);
    const video = json<Video>(await app.inject({ method: 'POST', url: `/projects/${project.id}/videos`, payload: { title: 'Ep 1', orientation: 'HORIZONTAL' } }), 201);
    const scenes: Scene[] = [];
    for (const prompt of ['Dawn', 'Convoy', 'Storm']) {
      scenes.push(json<Scene>(await app.inject({ method: 'POST', url: `/videos/${video.id}/scenes`, payload: { prompt } }), 201));
    }
    for (const s of scenes.slice(0, 2)) {
      json(await app.inject({ method: 'PATCH', url: `/scenes/${s.id}`, payload: { horizontal_image_status: 'COMPLETED' } }), 200);
    }
    json(await app.inject({ method: 'PUT', url: '/active-project', payload: { project_id: project.id } }), 200);

    const running = plain(scenewrightSegment(await collect(base, fetch, CONTENT_TIMEOUT_MS)));
    expect(running).toContain('ext:✗');
    expect(running).toContain('Operation Hormu ');
    expect(running).toContain('H 3sc img:2 vid:0');
    expect(running).toContain('Q:0→0');
    expect(running).not.toContain('PAUSED');

    json(await app.inject({ method: 'POST', url: '/queue/pause', payload: { detail: 'checking Flow' } }), 200);
    const paused = plain(scenewrightSegment(await collect(base, fetch, CONTENT_TIMEOUT_MS)));
    expect(paused).toContain('⏸ PAUSED (user: checking Flow)');
  });
});

describe('statusline when the server is unavailable', () => {
  it('reports down quickly when nothing listens', async () => {
    const started = Date.now();
    const data = await collect(`http://127.0.0.1:${await closedPort()}`);
    expect(data).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(plain(renderLine('', data))).toBe('SW: down');
  });

  it('gives up on a hanging server after the timeout', async () => {
    const hanging: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const started = Date.now();
    expect(await collect('http://x', hanging, 50)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('runs as a script: prints Claude info plus "down", exits 0, writes nothing to stderr', async () => {
    const script = fileURLToPath(new URL('../src/statusline/statusline.ts', import.meta.url));
    const result = spawnSync(process.execPath, [script], {
      input: CLAUDE_JSON,
      env: { ...process.env, SCENEWRIGHT_URL: `http://127.0.0.1:${await closedPort()}` },
      encoding: 'utf8',
      timeout: 25_000,
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(plain(result.stdout).trim()).toBe('Opus ctx:14% rl:18%/5h 67%/7d | SW: down');
  }, 30_000); // a cold Node start under a busy parallel test run can take seconds
});

describe('statusline stdin', () => {
  it('reads the whole pipe even when the JSON arrives late and in pieces', async () => {
    const pipe = new PassThrough();
    const read = readStdin(pipe, 5000);
    // Later than the old 200 ms window, as on a busy machine.
    await new Promise((resolve) => setTimeout(resolve, 300));
    pipe.write(CLAUDE_JSON.slice(0, 20));
    await new Promise((resolve) => setTimeout(resolve, 50));
    pipe.end(CLAUDE_JSON.slice(20));
    expect(await read).toBe(CLAUDE_JSON);
  });

  it('gives up on a pipe that never closes after the guard, and reads nothing from a TTY', async () => {
    const silent = new PassThrough();
    expect(await readStdin(silent, 50)).toBe('');
    const tty = Object.assign(new PassThrough(), { isTTY: true });
    expect(await readStdin(tty, 5000)).toBe('');
  });
});

describe('statusline formatting', () => {
  it('parses Claude session JSON and ignores junk', () => {
    expect(plain(claudeSegment(CLAUDE_JSON))).toBe('Opus ctx:14% rl:18%/5h 67%/7d');
    expect(claudeSegment('not json')).toBe('');
    expect(claudeSegment('{}')).toBe('');
  });

  it('builds the base URL from the environment', () => {
    expect(serverBaseUrl({})).toBe('http://127.0.0.1:8787');
    expect(serverBaseUrl({ SCENEWRIGHT_PORT: '9000' })).toBe('http://127.0.0.1:9000');
    expect(serverBaseUrl({ SCENEWRIGHT_URL: 'http://host:1/' })).toBe('http://host:1');
  });

  it('omits the queue segment when the queue answer is missing', () => {
    expect(plain(scenewrightSegment({ active: null, queue: null, scenes: null, videoOrientation: null }))).toBe('SW:');
  });
});
