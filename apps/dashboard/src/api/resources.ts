import type {
  ActiveProject,
  CliProvider,
  CliRole,
  Entity,
  Orientation,
  Project,
  ProjectStatus,
  ProjectUpdate,
  RoleEntry,
  Scene,
  SceneReview,
  Video,
} from '@scenewright/shared';
import { request } from './client';

// Every Scenewright resource the dashboard reads or edits. Queue and job calls
// live in ./queue.ts because they come from a separate server module.

export interface Health {
  status: string;
  service: string;
}

export const getHealth = (signal?: AbortSignal) => request<Health>('GET', '/health', undefined, signal);

// ─── Projects, entities, videos, scenes ────────────────────────

export function listProjects(status?: ProjectStatus): Promise<Project[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  return request<Project[]>('GET', `/projects${query}`);
}

export const getProject = (id: string) => request<Project>('GET', `/projects/${encodeURIComponent(id)}`);

export const patchProject = (id: string, patch: ProjectUpdate) =>
  request<Project>('PATCH', `/projects/${encodeURIComponent(id)}`, patch);

export const listEntities = (projectId: string) =>
  request<Entity[]>('GET', `/projects/${encodeURIComponent(projectId)}/entities`);

export const patchEntity = (id: string, patch: Partial<Pick<Entity, 'description' | 'name'>>) =>
  request<Entity>('PATCH', `/entities/${encodeURIComponent(id)}`, patch);

export const listVideos = (projectId: string) =>
  request<Video[]>('GET', `/projects/${encodeURIComponent(projectId)}/videos`);

export const getVideo = (id: string) => request<Video>('GET', `/videos/${encodeURIComponent(id)}`);

export const listScenes = (videoId: string) =>
  request<Scene[]>('GET', `/videos/${encodeURIComponent(videoId)}/scenes`);

// ─── Active project ─────────────────────────────────────────────

export const getActiveProject = (signal?: AbortSignal) =>
  request<ActiveProject>('GET', '/active-project', undefined, signal);

export const setActiveProject = (projectId: string) =>
  request<ActiveProject>('PUT', '/active-project', { project_id: projectId });

// ─── AI review and the human review board ───────────────────────

export type ReviewMode = 'light' | 'deep';

export const reviewScene = (sceneId: string, mode: ReviewMode, orientation?: Orientation) =>
  request<SceneReview>('POST', `/scenes/${encodeURIComponent(sceneId)}/review`, orientation ? { mode, orientation } : { mode });

export type ReviewRating = 'good' | 'redo' | 'skip';

export interface FeedbackHistoryEntry {
  rating: ReviewRating;
  text: string;
  resolved_at: string;
}

/** The board's per-scene record: a human rating and notes, resolved rounds, and the last AI review. */
export interface SceneFeedback {
  rating?: ReviewRating;
  text?: string;
  history?: FeedbackHistoryEntry[];
  ai_review?: SceneReview;
}

export type ReviewFeedback = Record<string, SceneFeedback>;

export const getReviewFeedback = (videoId: string) =>
  request<ReviewFeedback>('GET', `/videos/${encodeURIComponent(videoId)}/review-feedback`);

export const putReviewFeedback = (videoId: string, feedback: ReviewFeedback) =>
  request<ReviewFeedback>('PUT', `/videos/${encodeURIComponent(videoId)}/review-feedback`, feedback);

// ─── CLI provider roles (settings) ──────────────────────────────

export interface CliProviderInfo {
  provider: CliProvider;
  binary: string | null;
  installed: boolean;
  efforts: string[];
}

export interface CliRolesResponse {
  roles: Record<CliRole, RoleEntry>;
  known_roles: Record<CliRole, { label: string; description: string }>;
  providers: CliProviderInfo[];
}

export interface ProviderModel {
  id: string;
  label: string;
  efforts?: string[];
}

export const getCliRoles = () => request<CliRolesResponse>('GET', '/cli-providers/roles');

export const patchCliRole = (role: CliRole, entry: RoleEntry) =>
  request<{ roles: Record<CliRole, RoleEntry> }>('PATCH', '/cli-providers/roles', { roles: { [role]: entry } });

export const listProviderModels = (provider: CliProvider, force = false) =>
  request<{ provider: CliProvider; models: ProviderModel[] }>(
    'GET',
    `/cli-providers/${encodeURIComponent(provider)}/models${force ? '?force=true' : ''}`,
  );
