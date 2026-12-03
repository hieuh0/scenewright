import type { Database } from 'better-sqlite3';
import type { QueueJob } from '@scenewright/shared';
import { nowIso } from '../db/database.js';
import { resolveModelLabel, resolveReferences } from '../pipelines/job-factory.js';
import { getProject } from '../repositories/project-repository.js';
import { getQueueJob } from '../repositories/queue-job-repository.js';

/**
 * Jobs written straight into provider_job without the queue's job repository
 * (for example rows from an older database) may carry only the original columns,
 * such as `extra.project_id` and `extra.character_names`. Fill in what the
 * queue needs before the first dispatch: the project, the image model label,
 * and reference images for the named characters.
 * Returns the updated job, or an error message when it cannot run.
 */
export function adoptExternalJob(db: Database, job: QueueJob): { job: QueueJob } | { error: string } {
  const extra: Record<string, unknown> = { ...(job.extra ?? {}) };
  let projectId = job.project_id;
  if (!projectId && typeof extra.project_id === 'string' && getProject(db, extra.project_id)) projectId = extra.project_id;
  let changed = projectId !== job.project_id;
  if ((job.kind === 'image' || job.kind === 'edit_image') && typeof extra.model_label !== 'string') {
    extra.model_label = resolveModelLabel(db, 'image');
    changed = true;
  }
  const names = Array.isArray(extra.character_names) ? extra.character_names.filter((n): n is string => typeof n === 'string') : [];
  if (names.length && !Array.isArray(extra.ingredients)) {
    if (!projectId) return { error: 'Job names characters but has no project' };
    const refs = resolveReferences(db, projectId, names);
    if (!refs.ok) return { error: refs.reason };
    extra.ingredients = refs.refs;
    changed = true;
  }
  if (!changed) return { job };
  db.prepare('UPDATE provider_job SET project_id = ?, extra = ?, updated_at = ? WHERE id = ?').run(
    projectId,
    JSON.stringify(extra),
    nowIso(),
    job.id,
  );
  const updated = getQueueJob(db, job.id);
  return updated ? { job: updated } : { error: 'job vanished' };
}
