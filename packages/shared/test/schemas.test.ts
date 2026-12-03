import { describe, expect, it } from 'vitest';
import {
  EntityCreateSchema,
  ProjectCreateSchema,
  ProviderJobCreateSchema,
  RequestCreateSchema,
  SceneCreateSchema,
} from '../src/index.js';

describe('shared schemas', () => {
  it('provider jobs default to the agent driver and accept click', () => {
    expect(ProviderJobCreateSchema.parse({ kind: 'image' })).toMatchObject({ provider: 'flow', driver: 'agent', prompt: '' });
    expect(ProviderJobCreateSchema.parse({ kind: 'i2v', driver: 'click' }).driver).toBe('click');
    expect(ProviderJobCreateSchema.safeParse({ kind: 'image', driver: 'rpc' }).success).toBe(false);
  });

  it('scenes default to a ROOT chain from the root source', () => {
    expect(SceneCreateSchema.parse({ prompt: 'x' })).toEqual({ prompt: 'x', chain_type: 'ROOT', source: 'root' });
    expect(SceneCreateSchema.safeParse({ prompt: 'x', chain_type: 'BRANCH' }).success).toBe(false);
  });

  it('projects apply Flow Kit defaults and reject unknown fields', () => {
    expect(ProjectCreateSchema.parse({ name: ' Harbor ' })).toEqual({
      name: 'Harbor',
      language: 'en',
      user_paygate_tier: 'PAYGATE_TIER_ONE',
      material: 'realistic',
      allow_music: false,
      allow_voice: false,
      video_model_family: 'veo',
    });
    expect(ProjectCreateSchema.safeParse({ name: 'x', flow_project_id: 'abc' }).success).toBe(false);
    expect(ProjectCreateSchema.safeParse({ name: 'x', material: 'Bad Id' }).success).toBe(false);
  });

  it('entities default to character', () => {
    expect(EntityCreateSchema.parse({ name: 'Pip' }).entity_type).toBe('character');
    expect(EntityCreateSchema.safeParse({ name: '' }).success).toBe(false);
  });

  it('requests require the ids their type needs', () => {
    expect(RequestCreateSchema.safeParse({ type: 'GENERATE_IMAGE', project_id: 'p', video_id: 'v', scene_id: 's' }).success).toBe(true);
    const missing = RequestCreateSchema.safeParse({ type: 'GENERATE_IMAGE', project_id: 'p' });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues.map((i) => i.path.join('.'))).toEqual(['scene_id', 'video_id']);
    expect(RequestCreateSchema.safeParse({ type: 'EDIT_CHARACTER_IMAGE', project_id: 'p', character_id: 'c' }).success).toBe(true);
  });
});
