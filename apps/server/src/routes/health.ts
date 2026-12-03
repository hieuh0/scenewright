import type { RouteModule } from './route-module.js';

export const healthRoutes: RouteModule = (app) => {
  app.get('/health', () => {
    app.db.prepare('SELECT 1').get(); // fails loudly if the database is unusable
    return { status: 'ok', service: 'scenewright-server' };
  });
};
