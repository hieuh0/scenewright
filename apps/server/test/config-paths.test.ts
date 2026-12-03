import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databasePath, outputRoot, projectOutputDir, scenewrightHome } from '../src/config/paths.js';
import { projectDirFor } from '../src/post-production/workspace.js';

const KEYS = ['SCENEWRIGHT_HOME', 'SCENEWRIGHT_OUTPUT_DIR', 'SCENEWRIGHT_DB'] as const;
const project = { id: '1a2b3c4d-0000-4000-8000-000000000000', name: 'Harbor Tales' };

describe('config paths', () => {
  const saved: Partial<Record<(typeof KEYS)[number], string>> = {};

  beforeEach(() => {
    for (const key of KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('defaults everything under ~/.scenewright', () => {
    expect(scenewrightHome()).toBe(join(homedir(), '.scenewright'));
    expect(outputRoot()).toBe(join(homedir(), '.scenewright', 'output'));
    expect(databasePath()).toBe(join(homedir(), '.scenewright', 'scenewright.db'));
  });

  it('follows SCENEWRIGHT_HOME for output and database', () => {
    process.env.SCENEWRIGHT_HOME = '/tmp/sw-home';
    expect(outputRoot()).toBe(resolve('/tmp/sw-home/output'));
    expect(databasePath()).toBe(resolve('/tmp/sw-home/scenewright.db'));
  });

  it('lets SCENEWRIGHT_OUTPUT_DIR and SCENEWRIGHT_DB override the home', () => {
    process.env.SCENEWRIGHT_HOME = '/tmp/sw-home';
    process.env.SCENEWRIGHT_OUTPUT_DIR = 'relative-out';
    process.env.SCENEWRIGHT_DB = '/tmp/other.db';
    expect(outputRoot()).toBe(resolve('relative-out'));
    expect(databasePath()).toBe(resolve('/tmp/other.db'));
  });

  it('names project folders <slug>_<id8> under the output root', () => {
    process.env.SCENEWRIGHT_OUTPUT_DIR = '/tmp/sw-out';
    expect(projectOutputDir(project)).toBe(join(resolve('/tmp/sw-out'), 'harbor_tales_1a2b3c4d'));
    expect(projectOutputDir({ ...project, name: '!!!' }, '/x')).toBe(join('/x', 'project_1a2b3c4d'));
  });

  it('gives post-production the same project folder as the queue', () => {
    process.env.SCENEWRIGHT_OUTPUT_DIR = '/tmp/sw-out';
    expect(projectDirFor(project)).toBe(projectOutputDir(project));
  });

  it('rejects ids that would escape the output root', () => {
    expect(() => projectOutputDir({ ...project, id: '../../x' }, '/x')).toThrow(/Invalid project id/);
  });
});
