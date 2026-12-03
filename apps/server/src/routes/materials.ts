import { MaterialCreateSchema } from '@scenewright/shared';
import { HttpError, notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import {
  countCustomMaterials,
  countProjectsUsingMaterial,
  deleteCustomMaterial,
  findMaterial,
  insertCustomMaterial,
  listMaterials,
} from '../repositories/material-repository.js';
import { isBuiltinMaterial } from '../prompts/materials.js';
import type { RouteModule } from './route-module.js';

export const MAX_CUSTOM_MATERIALS = 50;

export const materialRoutes: RouteModule = (app) => {
  app.get('/materials', () => listMaterials(app.db));

  app.get('/materials/:id', (request) => {
    const material = findMaterial(app.db, idParam(request.params));
    if (!material) throw notFound('Material');
    return material;
  });

  app.post('/materials', (request, reply) => {
    const input = parseInput(MaterialCreateSchema, request.body);
    if (isBuiltinMaterial(input.id)) throw new HttpError(400, `Cannot override built-in material '${input.id}'`);
    if (findMaterial(app.db, input.id)) throw new HttpError(409, `Material '${input.id}' already exists`);
    if (countCustomMaterials(app.db) >= MAX_CUSTOM_MATERIALS) {
      throw new HttpError(409, `Custom material limit reached (${MAX_CUSTOM_MATERIALS})`);
    }
    return reply.code(201).send(insertCustomMaterial(app.db, input));
  });

  app.delete('/materials/:id', (request) => {
    const id = idParam(request.params);
    if (isBuiltinMaterial(id)) throw new HttpError(400, `Cannot delete built-in material '${id}'`);
    const inUse = countProjectsUsingMaterial(app.db, id);
    if (inUse > 0) throw new HttpError(409, `Material '${id}' is used by ${inUse} project(s)`);
    if (!deleteCustomMaterial(app.db, id)) throw notFound('Material');
    return { ok: true };
  });
};
