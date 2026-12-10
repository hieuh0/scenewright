import { describe, expect, it } from 'vitest';
import { ClickJobSpecSchema, ExtensionMessageSchema, QueueConfigUpdateSchema, ServerMessageSchema } from '../src/index.js';

const PROJECT_URL = 'https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67';
const MEDIA = '00000000-0000-4000-8000-000000000001';

const spec = {
  job_id: 'job-1',
  kind: 'i2v',
  flow_project_url: PROJECT_URL,
  ui_language: 'en',
  prompt: 'Pip waves',
  aspect: '9:16',
  model_label: 'Veo 3.1 - Lite',
  ingredients: [],
  source: null,
  video: null,
  upload: null,
  timeout_s: 600,
};

const collect = {
  collect_id: 'c-1',
  flow_project_url: PROJECT_URL,
  ui_language: 'en',
  budget_s: 120,
  items: [{ job_id: 'job-1', kind: 'i2v', prompt: 'Pip waves', characters: ['Pip'], known_media_ids: [MEDIA] }],
  skip_ids: [],
};

describe('pipelined queue contract', () => {
  it('parses a click spec written before handoff existed, and one that hands off', () => {
    expect(ClickJobSpecSchema.parse(spec).handoff).toBeUndefined();
    expect(ClickJobSpecSchema.parse({ ...spec, handoff: true }).handoff).toBe(true);
  });

  it('keeps max_in_flight between 1 and 4', () => {
    expect(QueueConfigUpdateSchema.safeParse({ max_in_flight: 1 }).success).toBe(true);
    expect(QueueConfigUpdateSchema.safeParse({ max_in_flight: 4 }).success).toBe(true);
    expect(QueueConfigUpdateSchema.safeParse({ max_in_flight: 0 }).success).toBe(false);
    expect(QueueConfigUpdateSchema.safeParse({ max_in_flight: 5 }).success).toBe(false);
    expect(QueueConfigUpdateSchema.safeParse({ max_in_flight: 2.5 }).success).toBe(false);
  });

  it('parses jobs.collect and refuses one with a missing field', () => {
    expect(ServerMessageSchema.parse({ type: 'jobs.collect', collect })).toEqual({ type: 'jobs.collect', collect });
    const without = <T extends object>(value: T, key: keyof T) => Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
    expect(ServerMessageSchema.safeParse({ type: 'jobs.collect', collect: without(collect, 'skip_ids') }).success).toBe(false);
    const noKnown = without(collect.items[0]!, 'known_media_ids');
    expect(ServerMessageSchema.safeParse({ type: 'jobs.collect', collect: { ...collect, items: [noKnown] } }).success).toBe(false);
    expect(ServerMessageSchema.safeParse({ type: 'jobs.collect', collect: { ...collect, items: [] } }).success).toBe(false);
  });

  it('parses collect.done and refuses one with a missing field', () => {
    const done = { type: 'collect.done', collect_id: 'c-1', matched_ids: [MEDIA], unmatched_ids: [] };
    expect(ExtensionMessageSchema.parse(done)).toEqual(done);
    expect(ExtensionMessageSchema.safeParse({ type: 'collect.done', collect_id: 'c-1', matched_ids: [] }).success).toBe(false);
    expect(ExtensionMessageSchema.safeParse({ type: 'collect.done', matched_ids: [], unmatched_ids: [] }).success).toBe(false);
  });

  it('names a collect pass in heartbeat, abort and work.lost, and still parses them without it', () => {
    expect(ExtensionMessageSchema.parse({ type: 'heartbeat', job_id: null, batch_id: null, collect_id: 'c-1' })).toMatchObject({ collect_id: 'c-1' });
    expect(ExtensionMessageSchema.safeParse({ type: 'heartbeat', job_id: 'j', batch_id: null }).success).toBe(true);
    expect(ExtensionMessageSchema.safeParse({ type: 'work.lost', job_id: null, batch_id: null, collect_id: 'c-1', reason: 'tab_closed' }).success).toBe(true);
    expect(ServerMessageSchema.safeParse({ type: 'abort', job_id: null, batch_id: null, collect_id: 'c-1', reason: 'x' }).success).toBe(true);
    expect(ServerMessageSchema.safeParse({ type: 'abort', job_id: 'j', batch_id: null, reason: 'x' }).success).toBe(true);
  });
});
