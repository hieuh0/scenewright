import { z } from 'zod';
import { IdSchema } from '@scenewright/shared';
import { parseInput } from './errors.js';

const IdParamsSchema = z.object({ id: IdSchema });
const LinkParamsSchema = z.object({ id: IdSchema, entityId: IdSchema });

export function idParam(params: unknown): string {
  return parseInput(IdParamsSchema, params).id;
}

export function linkParams(params: unknown): { id: string; entityId: string } {
  return parseInput(LinkParamsSchema, params);
}
