import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Per-user Scenewright state lives outside the repository: database, media
 * output, voice templates, YouTube credentials and backups.
 * `SCENEWRIGHT_HOME` overrides the default `~/.scenewright`.
 */
export function scenewrightHome(): string {
  const override = process.env.SCENEWRIGHT_HOME;
  return override ? resolve(override) : join(homedir(), '.scenewright');
}

/** Rendered media per project: `<home>/output/<project-slug>/`. */
export function outputRoot(): string {
  const override = process.env.SCENEWRIGHT_OUTPUT_DIR;
  return override ? resolve(override) : join(scenewrightHome(), 'output');
}

export function projectOutputDir(projectSlug: string): string {
  if (!/^[a-z0-9_]+$/.test(projectSlug)) throw new Error(`Invalid project slug: ${projectSlug}`);
  return join(outputRoot(), projectSlug);
}

export function voiceTemplatesDir(): string {
  return join(scenewrightHome(), 'tts-templates');
}

export function musicSharedDir(): string {
  return join(outputRoot(), '_shared', 'music');
}

/** Channel assets, OAuth client secrets and tokens: never inside the repo. */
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
