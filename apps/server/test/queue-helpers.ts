import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { ServerMessageSchema, type Entity, type ObservedMedia, type Project, type QueueJob, type Scene, type ServerMessage, type Video } from '@scenewright/shared';
import { buildApp } from '../src/app.js';
import type { ExtensionConnection } from '../src/queue/coordinator.js';
import { json } from './helpers.js';

export const FLOW_PROJECT_ID = '72da1ed2-b6c8-4b31-aae9-fecaf509cf67';

/** A stand-in for the browser extension's socket: records what the server sends. */
export class FakeExtension implements ExtensionConnection {
  readonly messages: ServerMessage[] = [];
  closed: string | null = null;
  constructor(readonly id: string) {}
  /** Messages the real extension would drop: they fail its schema (server-link.ts). */
  readonly rejected: { type: string; issues: string }[] = [];
  send(message: ServerMessage): void {
    const parsed = ServerMessageSchema.safeParse(message);
    if (!parsed.success) this.rejected.push({ type: message.type, issues: parsed.error.message });
    this.messages.push(message);
  }
  close(reason: string): void {
    this.closed = reason;
  }
  of<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    if (this.rejected.length) throw new Error(`The extension would drop: ${JSON.stringify(this.rejected)}`);
    return this.messages.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
  }
}

export interface QueueTestEnv {
  app: FastifyInstance;
  root: string;
  downloads: string;
  output: string;
  cleanup: () => Promise<void>;
}

/**
 * App with an in-memory database, a temp output folder and a temp "Chrome
 * downloads" folder. One job renders at a time (`max_in_flight: 1`) unless
 * `config` says otherwise.
 */
export async function createQueueTestEnv(config: Record<string, unknown> = {}): Promise<QueueTestEnv> {
  const root = mkdtempSync(join(tmpdir(), 'sw-queue-'));
  const downloads = join(root, 'downloads');
  const output = join(root, 'output');
  mkdirSync(downloads);
  const previous = process.env.SCENEWRIGHT_OUTPUT_DIR;
  process.env.SCENEWRIGHT_OUTPUT_DIR = output;
  const app = buildApp({ dbPath: ':memory:' });
  if (previous === undefined) delete process.env.SCENEWRIGHT_OUTPUT_DIR;
  else process.env.SCENEWRIGHT_OUTPUT_DIR = previous;
  json(
    await app.inject({
      method: 'PATCH',
      url: '/queue/config',
      payload: {
        min_delay_s: 0,
        max_delay_s: 0,
        download_roots: [downloads],
        credit_cost_estimates: { 'Nano Banana Pro': 0 },
        max_in_flight: 1,
        ...config,
      },
    }),
    200,
  );
  return {
    app,
    root,
    downloads,
    output,
    cleanup: async () => {
      await app.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Project with two characters and a location, linked to a Flow project. */
export async function seedProject(app: FastifyInstance): Promise<{ project: Project; entities: Entity[] }> {
  const project = json<Project & { entities: Entity[] }>(
    await app.inject({
      method: 'POST',
      url: '/projects',
      payload: {
        name: 'Harbor Tales',
        story: 'A fox and an otter run a boat',
        material: 'realistic',
        entities: [
          { name: 'Pip', entity_type: 'character', description: 'A small red fox in a yellow raincoat' },
          { name: 'Captain Mira', entity_type: 'character', description: 'An otter in an orange jacket' },
          { name: 'Harbor', entity_type: 'location', description: 'A stormy harbor town' },
        ],
      },
    }),
    201,
  );
  json(await app.inject({ method: 'PUT', url: `/projects/${project.id}/flow-project`, payload: { flow_project_id: FLOW_PROJECT_ID } }), 200);
  return { project, entities: project.entities };
}

export async function seedVideo(
  app: FastifyInstance,
  projectId: string,
  scenes: Record<string, unknown>[],
): Promise<{ video: Video; scenes: Scene[] }> {
  const video = json<Video>(await app.inject({ method: 'POST', url: `/projects/${projectId}/videos`, payload: { title: 'Episode 1' } }), 201);
  const created: Scene[] = [];
  for (const scene of scenes) {
    const payload = { ...scene };
    if (typeof payload.parent_index === 'number') {
      payload.parent_scene_id = created[payload.parent_index]?.id;
      delete payload.parent_index;
    }
    created.push(json<Scene>(await app.inject({ method: 'POST', url: `/videos/${video.id}/scenes`, payload }), 201));
  }
  return { video, scenes: created };
}

export async function getJob(app: FastifyInstance, id: string): Promise<QueueJob> {
  return json<QueueJob>(await app.inject({ method: 'GET', url: `/jobs/${id}` }), 200);
}

export async function listJobs(app: FastifyInstance): Promise<QueueJob[]> {
  return json<QueueJob[]>(await app.inject({ method: 'GET', url: '/jobs' }), 200);
}

/** A PNG header with the given size: enough for the server's image checks. */
export function writePng(path: string, width: number, height: number): string {
  const header = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  header[24] = 8;
  header[25] = 6;
  writeFileSync(path, header);
  return path;
}

export function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export function observed(n: number, over: Partial<ObservedMedia> = {}): ObservedMedia {
  return {
    media_id: uuid(n),
    title: `Image ${n}`,
    prompt: null,
    ingredient_count: 0,
    width: 768,
    height: 1376,
    status: 'ready',
    failure_text: null,
    ...over,
  };
}
