import { dashboardRoutes } from '../dashboard/index.js';
import { activeProjectRoutes } from './active-project.js';
import { entityRoutes } from './entities.js';
import { flowPipelineRoutes } from './flow-pipelines.js';
import { healthRoutes } from './health.js';
import { materialRoutes } from './materials.js';
import { modelRoutes } from './models.js';
import { postProductionRoutes } from './post-production.js';
import { projectRoutes } from './projects.js';
import { publishingRoutes } from './publishing.js';
import { reviewRoutes } from './reviews.js';
import { queueRoutes } from './queue.js';
import type { RouteModule } from './route-module.js';
import { sceneRoutes } from './scenes.js';
import { selfCheckRoutes } from './selfcheck.js';
import { videoRoutes } from './videos.js';
import { voiceRoutes } from './voices.js';

export type { RouteModule } from './route-module.js';

/** Every resource's routes. Add one line per new route file. */
export const routeModules: readonly RouteModule[] = [
  healthRoutes,
  projectRoutes,
  entityRoutes,
  videoRoutes,
  sceneRoutes,
  activeProjectRoutes,
  materialRoutes,
  modelRoutes,
  postProductionRoutes,
  reviewRoutes,
  publishingRoutes,
  queueRoutes,
  flowPipelineRoutes,
  voiceRoutes,
  selfCheckRoutes,
  dashboardRoutes,
];
