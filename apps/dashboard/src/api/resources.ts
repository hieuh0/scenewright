import type {
  ActiveProject,
  CliProvider,
  CliRole,
  Entity,
  FlowCharacter,
  FlowVoiceListing,
  Orientation,
  Project,
  ProjectStatus,
  ProjectUpdate,
  QueueJob,
  ReviewFeedback,
  ReviewMode,
  RoleEntry,
  Scene,
  SceneReview,
  Video,
  VoicePreviewOutcome,
} from '@scenewright/shared';
import { request, sendFile } from './client';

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

export const patchEntity = (id: string, patch: Partial<Pick<Entity, 'description' | 'name' | 'flow_voice' | 'voice_style'>>) =>
  request<Entity>('PATCH', `/entities/${encodeURIComponent(id)}`, patch);

export const listVideos = (projectId: string) =>
  request<Video[]>('GET', `/projects/${encodeURIComponent(projectId)}/videos`);

export const getVideo = (id: string) => request<Video>('GET', `/videos/${encodeURIComponent(id)}`);

export const listScenes = (videoId: string) =>
  request<Scene[]>('GET', `/videos/${encodeURIComponent(videoId)}/scenes`);

// ─── Image uploads and Flow characters ──────────────────────────

/** Image types the server takes as an upload. */
export const UPLOAD_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export interface UploadImageTarget {
  /** The picture becomes this entity's reference image. */
  entity_id?: string;
  /** The picture becomes this scene's image (the first frame of its video). */
  scene_id?: string;
  orientation?: Orientation;
}

/** Send a local image to the server, which queues uploading it to Flow. */
export function uploadImage(projectId: string, file: File, target: UploadImageTarget): Promise<QueueJob> {
  const query = new URLSearchParams({ file_name: file.name });
  if (target.entity_id) query.set('entity_id', target.entity_id);
  if (target.scene_id) query.set('scene_id', target.scene_id);
  if (target.orientation) query.set('orientation', target.orientation);
  return sendFile<QueueJob>(`/projects/${encodeURIComponent(projectId)}/uploads/file?${query.toString()}`, file);
}

/** Keep a local image on the server for a later request; answers its server-side path. */
export function storeImage(projectId: string, file: File): Promise<{ path: string; file_name: string }> {
  const query = new URLSearchParams({ file_name: file.name });
  return sendFile(`/projects/${encodeURIComponent(projectId)}/files?${query.toString()}`, file);
}

export interface QueuedResult {
  queued: QueueJob[];
  skipped: { id: string; reason: string }[];
}

/**
 * Queue an entity's Flow character from an uploaded portrait, with a body picture uploaded
 * into its Body slot, or a body Flow draws from `bodyPrompt`, or neither.
 */
export function createFlowCharacterFromImages(
  projectId: string,
  entityId: string,
  portraitPath: string,
  body: { path?: string; prompt?: string } = {},
): Promise<QueuedResult> {
  return request<QueuedResult>('POST', `/projects/${encodeURIComponent(projectId)}/flow-characters`, {
    entity_ids: [entityId],
    portrait_path: portraitPath,
    ...(body.path ? { body_path: body.path } : {}),
    ...(!body.path && body.prompt ? { views: ['body'], body_prompt: body.prompt } : {}),
  });
}

export const listFlowCharacters = (projectId: string) =>
  request<FlowCharacter[]>('GET', `/projects/${encodeURIComponent(projectId)}/flow-characters`);

// ─── Flow voices ────────────────────────────────────────────────

/** The voices a Flow character can speak with, each with Flow's stock sample. */
export const listFlowVoices = (signal?: AbortSignal) => request<FlowVoiceListing>('GET', '/flow-voices', undefined, signal);

/** Have Flow speak `text` in `voice`: the cached preview, or the job that makes it. */
export const previewFlowVoice = (projectId: string, input: { voice: string; text: string; style?: string }) =>
  request<VoicePreviewOutcome>('POST', `/projects/${encodeURIComponent(projectId)}/flow-voices/preview`, input);

// ─── Active project ─────────────────────────────────────────────

export const getActiveProject = (signal?: AbortSignal) =>
  request<ActiveProject>('GET', '/active-project', undefined, signal);

export const setActiveProject = (projectId: string) =>
  request<ActiveProject>('PUT', '/active-project', { project_id: projectId });

// ─── AI review and the human review board ───────────────────────

export const reviewScene = (sceneId: string, mode: ReviewMode, orientation?: Orientation) =>
  request<SceneReview>('POST', `/scenes/${encodeURIComponent(sceneId)}/review`, orientation ? { mode, orientation } : { mode });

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

/** A CLI's models: the server's cached list, or with `force` a refresh (a POST, rate-limited by the server). */
export const listProviderModels = (provider: CliProvider, force = false) => {
  const path = `/cli-providers/${encodeURIComponent(provider)}/models`;
  return force
    ? request<{ provider: CliProvider; models: ProviderModel[] }>('POST', `${path}/refresh`)
    : request<{ provider: CliProvider; models: ProviderModel[] }>('GET', path);
};
