import { ModelDefaultsUpdateSchema } from '@scenewright/shared';
import { parseInput } from '../http/errors.js';
import { getModelCatalog, updateModelDefaults } from '../services/model-catalog.js';
import type { RouteModule } from './route-module.js';

export const modelRoutes: RouteModule = (app) => {
  app.get('/models', () => getModelCatalog(app.db));

  app.patch('/models', (request) =>
    updateModelDefaults(app.db, parseInput(ModelDefaultsUpdateSchema, request.body)),
  );
};
