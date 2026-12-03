import { EntityCreateSchema, EntityUpdateSchema } from '@scenewright/shared';
import { notFound, parseInput } from '../http/errors.js';
import { idParam, linkParams } from '../http/params.js';
import {
  deleteEntity,
  getEntity,
  listProjectEntities,
  unlinkEntity,
} from '../repositories/entity-repository.js';
import { getProject } from '../repositories/project-repository.js';
import { createProjectEntities, editEntity, linkExistingEntity } from '../services/entities.js';
import type { RouteModule } from './route-module.js';

export const entityRoutes: RouteModule = (app) => {
  app.get('/projects/:id/entities', (request) => {
    const projectId = idParam(request.params);
    if (!getProject(app.db, projectId)) throw notFound('Project');
    return listProjectEntities(app.db, projectId);
  });

  app.post('/projects/:id/entities', (request, reply) => {
    const project = getProject(app.db, idParam(request.params));
    if (!project) throw notFound('Project');
    const input = parseInput(EntityCreateSchema, request.body);
    const [entity] = createProjectEntities(app.db, project, [input]);
    return reply.code(201).send(entity);
  });

  app.put('/projects/:id/entities/:entityId', (request) => {
    const { id, entityId } = linkParams(request.params);
    if (!getProject(app.db, id)) throw notFound('Project');
    const entity = getEntity(app.db, entityId);
    if (!entity) throw notFound('Entity');
    linkExistingEntity(app.db, id, entity);
    return { ok: true };
  });

  app.delete('/projects/:id/entities/:entityId', (request) => {
    const { id, entityId } = linkParams(request.params);
    if (!unlinkEntity(app.db, id, entityId)) throw notFound('Project entity link');
    return { ok: true };
  });

  app.get('/entities/:id', (request) => {
    const entity = getEntity(app.db, idParam(request.params));
    if (!entity) throw notFound('Entity');
    return entity;
  });

  app.patch('/entities/:id', (request) => {
    const entity = getEntity(app.db, idParam(request.params));
    if (!entity) throw notFound('Entity');
    const patch = parseInput(EntityUpdateSchema, request.body);
    const updated = editEntity(app.db, entity, patch);
    if (!updated) throw notFound('Entity');
    return updated;
  });

  app.delete('/entities/:id', (request) => {
    if (!deleteEntity(app.db, idParam(request.params))) throw notFound('Entity');
    return { ok: true };
  });
};
