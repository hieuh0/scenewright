import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import {
  QueueConfigSchema,
  QueuePauseSchema,
  type QueueConfig,
  type QueueConfigUpdate,
  type QueuePause,
} from '@scenewright/shared';
import { nowIso } from '../db/database.js';
import { deleteState, getState, setState } from './app-state-repository.js';

const PAUSE_KEY = 'queue.pause';
const CONFIG_KEY = 'queue.config';

const NOT_PAUSED: QueuePause = { paused: false, reason: null, detail: null, job_id: null, batch_id: null, at: null };

/**
 * Defaults keep a human pace: 20-45 s between units of work, one job or one
 * agent batch at a time. Credit costs are unknown until the user enters them,
 * so a submit is blocked unless Flow shows its cost or an estimate exists.
 */
export const DEFAULT_QUEUE_CONFIG: QueueConfig = {
  min_delay_s: 20,
  max_delay_s: 45,
  max_credits_per_job: 50,
  max_credits_per_batch: 500,
  credit_cost_estimates: {},
  batch_size: 10,
  verification: 'text',
  agent_timeout_s: 600,
  job_timeout_s: 600,
  lease_ttl_s: 300,
  ui_language: 'en',
  download_roots: [join(homedir(), 'Downloads')],
};

function readJson(raw: string | undefined): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function getQueuePause(db: Database): QueuePause {
  const parsed = QueuePauseSchema.safeParse(readJson(getState(db, PAUSE_KEY)));
  return parsed.success ? parsed.data : NOT_PAUSED;
}

export function setQueuePause(
  db: Database,
  pause: Omit<QueuePause, 'paused' | 'at'>,
): QueuePause {
  const value: QueuePause = { ...pause, paused: true, at: nowIso() };
  setState(db, PAUSE_KEY, JSON.stringify(value));
  return value;
}

export function clearQueuePause(db: Database): QueuePause {
  deleteState(db, PAUSE_KEY);
  return NOT_PAUSED;
}

export function getQueueConfig(db: Database): QueueConfig {
  const stored = readJson(getState(db, CONFIG_KEY));
  const merged = { ...DEFAULT_QUEUE_CONFIG, ...(typeof stored === 'object' && stored !== null ? stored : {}) };
  const parsed = QueueConfigSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_QUEUE_CONFIG;
}

export function updateQueueConfig(db: Database, patch: QueueConfigUpdate): QueueConfig {
  const next = QueueConfigSchema.parse({ ...getQueueConfig(db), ...patch });
  if (next.min_delay_s > next.max_delay_s) throw new RangeError('min_delay_s must not exceed max_delay_s');
  setState(db, CONFIG_KEY, JSON.stringify(next));
  return next;
}
