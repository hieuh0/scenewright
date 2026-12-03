import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database } from 'better-sqlite3';
import type { Orientation, Project, Scene, Video } from '@scenewright/shared';
import { projectOutputDir, sceneFileName } from '../config/paths.js';
import { HttpError, notFound } from '../http/errors.js';
import { slugify } from '../prompts/slugify.js';
import { getProject } from '../repositories/project-repository.js';
import { listScenes } from '../repositories/scene-repository.js';
import { getVideo } from '../repositories/video-repository.js';

/** A video with its project, ordered scenes and on-disk working directories. */
export interface VideoWorkspace {
  project: Project;
  video: Video;
  scenes: Scene[];
  orientation: Orientation;
  projectDir: string;
  /** Per-video renders: trimmed clips, overlays, subtitles, the final film. */
  videoDir: string;
  /** Per-scene narration WAVs, shared by every video of the project. */
  ttsDir: string;
}

export function projectDirFor(project: Project): string {
  return projectOutputDir(slugify(project.name) || 'project');
}

/** Orientation from the request, the video, then whichever slot scenes filled first. */
export function resolveOrientation(video: Video, scenes: readonly Scene[], requested?: Orientation): Orientation {
  if (requested) return requested;
  if (video.orientation) return video.orientation;
  for (const scene of scenes) {
    if (scene.horizontal_video_url) return 'HORIZONTAL';
    if (scene.vertical_video_url) return 'VERTICAL';
  }
  return 'VERTICAL';
}

export function loadVideoWorkspace(db: Database, videoId: string, requested?: Orientation): VideoWorkspace {
  const video = getVideo(db, videoId);
  if (!video) throw notFound('Video');
  const project = getProject(db, video.project_id);
  if (!project) throw notFound('Project');
  const scenes = listScenes(db, videoId).sort((a, b) => a.display_order - b.display_order);
  const projectDir = projectDirFor(project);
  return {
    project,
    video,
    scenes,
    orientation: resolveOrientation(video, scenes, requested),
    projectDir,
    videoDir: join(projectDir, 'videos', video.id),
    ttsDir: join(projectDir, 'tts'),
  };
}

/**
 * The local file behind a stored media reference: `file://` URLs and plain
 * paths resolve; http(s) URLs (signed, may have expired) do not.
 */
export function localMediaPath(reference: string | null | undefined): string | null {
  if (!reference) return null;
  if (reference.startsWith('file://')) {
    try {
      return fileURLToPath(reference);
    } catch {
      return null;
    }
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(reference)) return null;
  return isAbsolute(reference) ? reference : resolve(reference);
}

export function isFile(path: string | null): boolean {
  if (!path) return false;
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Best local clip for a scene: the upscale, then the regular video, then the
 * canonical files a download step leaves under the project directory.
 */
export function sceneClipPath(workspace: VideoWorkspace, scene: Scene): string | null {
  const prefix = workspace.orientation === 'VERTICAL' ? 'vertical' : 'horizontal';
  const candidates = [
    localMediaPath(scene[`${prefix}_upscale_url`]),
    localMediaPath(scene[`${prefix}_video_url`]),
    join(workspace.projectDir, '4k', sceneFileName(scene.display_order, scene.id, 'mp4')),
    join(workspace.projectDir, 'scenes', sceneFileName(scene.display_order, scene.id, 'mp4')),
  ];
  return candidates.find((candidate): candidate is string => isFile(candidate)) ?? null;
}

export function narrationPath(workspace: VideoWorkspace, scene: Scene): string {
  return join(workspace.ttsDir, sceneFileName(scene.display_order, scene.id, 'wav'));
}

/** Narration WAV for a scene if one exists and is not a stub (> 1 KB, as in Flow Kit). */
export function existingNarration(workspace: VideoWorkspace, scene: Scene): string | null {
  const path = narrationPath(workspace, scene);
  return existsSync(path) && statSync(path).size > 1024 ? path : null;
}

/** Resolve a user-supplied path and require an existing file. */
export function requireFile(path: string, what: string): string {
  const resolved = localMediaPath(path);
  if (!resolved || !isFile(resolved)) throw new HttpError(400, `${what} not found: ${path}`);
  return resolved;
}
