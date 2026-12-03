import { SetActiveProjectSchema } from '@scenewright/shared';
import { notFound, parseInput } from '../http/errors.js';
import { getProject } from '../repositories/project-repository.js';
import { clearActiveProject, getActiveProject, setActiveProject } from '../services/active-project.js';
import type { RouteModule } from './route-module.js';

export const activeProjectRoutes: RouteModule = (app) => {
  app.get('/active-project', () => getActiveProject(app.db));

  app.put('/active-project', (request) => {
    const { project_id } = parseInput(SetActiveProjectSchema, request.body);
    const project = getProject(app.db, project_id);
    if (!project) throw notFound('Project');
    return setActiveProject(app.db, project);
  });

  app.delete('/active-project', () => {
    clearActiveProject(app.db);
    return { ok: true };
  });
};
