import type { RouteModule } from '../routes/route-module.js';
import { dashboardCors } from './cors.js';
import { dashboardStatic } from './dashboard-static.js';
import { localMediaRoutes } from './local-media.js';
import { reviewFeedbackRoutes } from './review-feedback.js';

/** Everything the dashboard needs from the server: CORS for the dev origin, static files, local media and review feedback. */
export const dashboardRoutes: RouteModule = (app) => {
  dashboardCors(app);
  dashboardStatic(app);
  localMediaRoutes(app);
  reviewFeedbackRoutes(app);
};
