import type { FastifyInstance } from 'fastify';

/** A group of routes for one resource. Registered in order by `buildApp`. */
export type RouteModule = (app: FastifyInstance) => void;
