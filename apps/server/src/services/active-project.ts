import type { Database } from 'better-sqlite3';
import type { ActiveProject, Project } from '@scenewright/shared';
import { deleteState, getState, setState } from '../repositories/app-state-repository.js';
import { getProject, listProjects } from '../repositories/project-repository.js';
import { listVideos } from '../repositories/video-repository.js';

const ACTIVE_PROJECT_KEY = 'active_project_id';

function describe(db: Database, project: Project, source: ActiveProject['source']): ActiveProject {
  const video = listVideos(db, project.id)[0];
  return {
    project_id: project.id,
    project_name: project.name,
    video_id: video?.id ?? null,
    orientation: video?.orientation ?? null,
    material: project.material,
    status: project.status,
    source,
  };
}

/** The explicitly chosen project, else the newest project, else none. */
export function getActiveProject(db: Database): ActiveProject {
  const explicitId = getState(db, ACTIVE_PROJECT_KEY);
  if (explicitId) {
    const project = getProject(db, explicitId);
    if (project) return describe(db, project, 'explicit');
    deleteState(db, ACTIVE_PROJECT_KEY); // the project was deleted; drop the stale pointer
  }
  const newest = listProjects(db)[0];
  if (!newest) {
    return {
      project_id: null,
      project_name: null,
      video_id: null,
      orientation: null,
      material: null,
      status: null,
      source: 'none',
    };
  }
  return describe(db, newest, 'fallback_most_recent');
}

export function setActiveProject(db: Database, project: Project): ActiveProject {
  setState(db, ACTIVE_PROJECT_KEY, project.id);
  return describe(db, project, 'explicit');
}

export function clearActiveProject(db: Database): void {
  deleteState(db, ACTIVE_PROJECT_KEY);
}
