import type { Database } from 'better-sqlite3';
import type { Entity, Project, ProjectCreateSchema } from '@scenewright/shared';
import type { z } from 'zod';
import { HttpError } from '../http/errors.js';
import { insertProject } from '../repositories/project-repository.js';
import { findMaterial } from '../repositories/material-repository.js';
import { createProjectEntities } from './entities.js';

export function assertMaterialExists(db: Database, materialId: string): void {
  if (!findMaterial(db, materialId)) {
    throw new HttpError(400, `Unknown material '${materialId}'. List materials with GET /materials.`);
  }
}

/** Create a project and, atomically, any reference entities supplied with it. */
export function createProject(
  db: Database,
  input: z.output<typeof ProjectCreateSchema>,
): { project: Project; entities: Entity[] } {
  assertMaterialExists(db, input.material);
  const { entities: entityInputs, ...projectInput } = input;
  return db.transaction(() => {
    const project = insertProject(db, projectInput);
    const entities = entityInputs ? createProjectEntities(db, project, entityInputs) : [];
    return { project, entities };
  })();
}
