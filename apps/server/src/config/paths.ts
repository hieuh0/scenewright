import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Project } from '@scenewright/shared';
import { slugify } from '../prompts/slugify.js';

/**
 * Per-user Scenewright state lives outside the repository: database, media
 * output, voice templates, YouTube credentials and backups.
 * `SCENEWRIGHT_HOME` overrides the default `~/.scenewright`.
 */
export function scenewrightHome(): string {
  const override = process.env.SCENEWRIGHT_HOME;
  return override ? resolve(override) : join(homedir(), '.scenewright');
}

/** The SQLite database: `$SCENEWRIGHT_DB`, else `<home>/scenewright.db`. */
export function databasePath(): string {
  const override = process.env.SCENEWRIGHT_DB;
  return override ? resolve(override) : join(scenewrightHome(), 'scenewright.db');
}

/**
 * Root of all project media: `$SCENEWRIGHT_OUTPUT_DIR`, else `<home>/output`.
 * The single source of truth for the queue's downloads, post-production,
 * publishing and the dashboard's local media.
 */
export function outputRoot(): string {
  const override = process.env.SCENEWRIGHT_OUTPUT_DIR;
  return override ? resolve(override) : join(scenewrightHome(), 'output');
}

/** `<root>/<project-slug>_<id8>/`: the slug plus an id prefix, so equal names never collide. */
export function projectOutputDir(project: Pick<Project, 'id' | 'name'>, root: string = outputRoot()): string {
  const slug = slugify(project.name) || 'project';
  const id8 = project.id.slice(0, 8);
  if (!/^[A-Za-z0-9-]{1,8}$/.test(id8)) throw new Error(`Invalid project id: ${project.id}`);
  return join(root, `${slug}_${id8}`);
}

/** Flow voice previews, cached by voice, line and style: not tied to a project. */
export function voicePreviewsDir(): string {
  return join(scenewrightHome(), 'voice-previews');
}

export function voiceTemplatesDir(): string {
  return join(scenewrightHome(), 'tts-templates');
}

/** Channel assets (icon, cover, SEO rules): never inside the repo. */
export function youtubeChannelsDir(): string {
  return join(scenewrightHome(), 'youtube', 'channels');
}

export function backupsDir(): string {
  return join(scenewrightHome(), 'backups');
}

/** Canonical per-scene file name, shared with Flow Kit: `scene_NNN_<id>.<ext>`. */
export function sceneFileName(displayOrder: number, sceneId: string, ext: string): string {
  return `scene_${String(displayOrder).padStart(3, '0')}_${sceneId}.${ext}`;
}
