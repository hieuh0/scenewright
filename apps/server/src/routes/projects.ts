import { ProjectCreateSchema, ProjectListQuerySchema, ProjectUpdateSchema } from '@scenewright/shared';
import { notFound, parseInput } from '../http/errors.js';
import { idParam } from '../http/params.js';
import { deleteProject, getProject, listProjects, updateProject } from '../repositories/project-repository.js';
import { assertMaterialExists, createProject } from '../services/projects.js';
import type { RouteModule } from './route-module.js';

export const projectRoutes: RouteModule = (app) => {
  app.get('/projects', (request) => {
    const { status } = parseInput(ProjectListQuerySchema, request.query);
    return listProjects(app.db, status);
  });

  app.post('/projects', (request, reply) => {
    const input = parseInput(ProjectCreateSchema, request.body);
    const { project, entities } = createProject(app.db, input);
    return reply.code(201).send({ ...project, entities });
  });

  app.get('/projects/:id', (request) => {
    const project = getProject(app.db, idParam(request.params));
    if (!project) throw notFound('Project');
    return project;
  });

  app.patch('/projects/:id', (request) => {
    const id = idParam(request.params);
    const patch = parseInput(ProjectUpdateSchema, request.body);
    if (patch.material !== undefined) assertMaterialExists(app.db, patch.material);
    const project = updateProject(app.db, id, patch);
    if (!project) throw notFound('Project');
    return project;
  });

  app.delete('/projects/:id', (request) => {
    if (!deleteProject(app.db, idParam(request.params))) throw notFound('Project');
    // The cascade may have removed the job or batch in flight: let the queue drop it and move on.
    app.queue.kick();
    return { ok: true };
  });
};
