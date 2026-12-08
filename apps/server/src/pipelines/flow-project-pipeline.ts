import { z } from 'zod';
import type { Database } from 'better-sqlite3';
import type { Project, QueueJob } from '@scenewright/shared';
import { HttpError } from '../http/errors.js';
import { getFlowProjectId } from '../repositories/flow-asset-repository.js';
import { createRequestAndJob } from './job-factory.js';

export const CreateFlowProjectRequestSchema = z.strictObject({
  /** Title of the new Flow project; defaults to the Scenewright project's name. */
  title: z.string().trim().min(1).max(200).optional(),
});

/**
 * Queue a `flow_project` job: the extension presses "New project" on Flow's
 * home page, titles the new project and reports its id, which links it to
 * this Scenewright project. Refused when a link or such a job already exists,
 * so a second Flow project is never made by mistake.
 */
export function queueCreateFlowProject(db: Database, project: Project, input: z.output<typeof CreateFlowProjectRequestSchema>): QueueJob {
  const linked = getFlowProjectId(db, project.id);
  if (linked) throw new HttpError(409, `The project is already linked to Flow project ${linked}`);
  const open = db
    .prepare(`SELECT id FROM provider_job WHERE project_id = ? AND kind = 'flow_project' AND status IN ('QUEUED','CLAIMED','RUNNING')`)
    .get(project.id) as { id: string } | undefined;
  if (open) throw new HttpError(409, `A Flow project is already being made for this project (job ${open.id})`);
  return createRequestAndJob(db, {
    request: null,
    kind: 'flow_project',
    driver: 'click',
    prompt: '',
    orientation: null,
    project_id: project.id,
    extra: { target: { type: 'flow_project' }, flow_project: { title: input.title ?? project.name } },
  });
}
