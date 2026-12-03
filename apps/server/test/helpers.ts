import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';

export function createTestApp(): FastifyInstance {
  return buildApp({ dbPath: ':memory:' });
}

/** Parse a JSON response body, asserting the expected status first. */
export function json<T>(response: { statusCode: number; body: string }, status: number): T {
  if (response.statusCode !== status) {
    throw new Error(`Expected HTTP ${status}, got ${response.statusCode}: ${response.body}`);
  }
  return JSON.parse(response.body) as T;
}
