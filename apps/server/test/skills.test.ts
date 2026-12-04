// Validates the sw-* skills in the repository's skills/ directory against the
// server: frontmatter, forbidden leftovers from the old transport, and every
// API route a skill names must be registered by the real route modules.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { routeModules } from '../src/routes/index.js';

const SKILLS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills');

/** The 41 Flow Kit skills; each needs an sw-* counterpart or a documented removal in skills/README.md. */
const FLOWKIT_SKILLS = [
  'action-choreography', 'add-material', 'brand-logo', 'camera-guide', 'change-model', 'change-provider', 'character-bible',
  'cinematic-transitions', 'concat-fit-narrator', 'concat', 'create-project', 'creative-mix', 'dashboard', 'doctor', 'fix-uuids',
  'gen-chain-videos', 'gen-images', 'gen-music', 'gen-narrator', 'gen-refs', 'gen-text-overlays', 'gen-tts-template', 'gen-videos',
  'import-voice', 'insert-scene', 'monitor', 'pipeline', 'provider', 'refresh-urls', 'research', 'review-board', 'review-video',
  'scriptwriter', 'sound-design', 'status', 'switch-project', 'thumbnail-guide', 'thumbnail', 'upload-image', 'youtube-seo',
  'youtube-upload',
] as const;

const FORBIDDEN: { what: string; pattern: RegExp }[] = [
  { what: 'Flow Kit skill name', pattern: /fk-/i },
  { what: 'Flow RPC endpoint', pattern: /batchexecute/i },
  { what: 'RPC', pattern: /\bRPCs?\b/i },
  { what: 'token', pattern: /token/i },
  { what: 'muse2api', pattern: /muse2api/i },
];

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Method = (typeof METHODS)[number];

interface ApiRef {
  file: string;
  method: Method | null;
  path: string;
  raw: string;
}

function markdownFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return markdownFiles(path);
    return name.endsWith('.md') ? [path] : [];
  });
}

function cleanPath(raw: string): string {
  const path = raw.split(/[?#]/)[0]?.replace(/[.,;:)\]'"`*]+$/, '') ?? '';
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

/** `METHOD /path` in prose or code, and curl URLs on 127.0.0.1 (method from -X, else POST with a body, else GET). */
export function extractApiRefs(file: string, text: string): ApiRef[] {
  const refs: ApiRef[] = [];
  for (const match of text.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[\w\-<>{}:$./]*)/g)) {
    const path = cleanPath(match[2] ?? '');
    if (path.length > 1) refs.push({ file, method: match[1] as Method, path, raw: match[0] });
  }
  const logicalLines = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/);
  for (const line of logicalLines) {
    for (const match of line.matchAll(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+(\/[^\s'"`\\)]*)?/g)) {
      const path = cleanPath(match[1] ?? '/');
      if (path.length <= 1) continue;
      let method: Method | null = null;
      if (/\bcurl\b/.test(line)) {
        const explicit = /(?:-X|--request)\s+['"]?([A-Z]+)/.exec(line)?.[1];
        method = explicit && (METHODS as readonly string[]).includes(explicit) ? (explicit as Method) : /\s(-d|--data\S*|-F|--form)\s/.test(line) ? 'POST' : 'GET';
      }
      refs.push({ file, method, path, raw: match[0] });
    }
  }
  return refs;
}

const isPlaceholder = (segment: string) => /^(<[^>]+>|\{[^}]+\}|\$\{?\w+\}?|:\w+)$/.test(segment);

function matches(routePath: string, path: string): boolean {
  const routeSegments = routePath.split('/');
  const segments = path.split('/');
  if (routeSegments.length !== segments.length) return false;
  return routeSegments.every((route, i) => {
    const segment = segments[i] ?? '';
    if (route.startsWith(':')) return segment.length > 0;
    return !isPlaceholder(segment) && route === segment;
  });
}

describe('skills', () => {
  let app: FastifyInstance;
  const routes: { method: string; url: string }[] = [];
  const files = markdownFiles(SKILLS_DIR);
  const skillFiles = files.filter((f) => /^sw-[a-z0-9-]+\.md$/.test(relative(SKILLS_DIR, f)));
  const read = (file: string) => readFileSync(file, 'utf8');

  beforeAll(async () => {
    // The real route modules on a bare app, recording every route they register.
    app = Fastify({ logger: false });
    app.decorate('db', openDatabase(':memory:'));
    app.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) routes.push({ method, url: route.url });
    });
    app.addHook('onClose', () => app.db.close());
    for (const register of routeModules) register(app);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('covers every Flow Kit skill with an sw-* file or a documented removal', () => {
    const readme = read(join(SKILLS_DIR, 'README.md'));
    const removed = /## Removed[\s\S]*$/.exec(readme)?.[0] ?? '';
    const missing = FLOWKIT_SKILLS.filter((name) => {
      const ported = skillFiles.some((f) => relative(SKILLS_DIR, f) === `sw-${name}.md`);
      const dropped = new RegExp(`\\|\\s*\`fk-${name}\`\\s*\\|[^|\\n]{20,}\\|`).test(removed);
      return ported === dropped; // exactly one of the two
    });
    expect(missing).toEqual([]);
    const droppedCount = (removed.match(/^\|\s*`fk-[a-z0-9-]+`/gm) ?? []).length;
    expect(skillFiles.length).toBe(FLOWKIT_SKILLS.length - droppedCount);
  });

  it('gives every sw-* skill frontmatter with its name and a description', () => {
    const bad = skillFiles.filter((file) => {
      const front = /^---\nname: (sw-[a-z0-9-]+)\ndescription: (.{20,})\n---\n/.exec(read(file));
      return !front || `${front[1]}.md` !== relative(SKILLS_DIR, file);
    });
    expect(bad.map((f) => relative(SKILLS_DIR, f))).toEqual([]);
  });

  it('leaves nothing of the old transport in sw-* skills', () => {
    const hits = skillFiles.flatMap((file) =>
      FORBIDDEN.flatMap(({ what, pattern }) => {
        const line = read(file).split('\n').findIndex((l) => pattern.test(l));
        return line >= 0 ? [`${relative(SKILLS_DIR, file)}:${line + 1} ${what}`] : [];
      }),
    );
    expect(hits).toEqual([]);
  });

  it('only links to sw-* skills that exist', () => {
    const names = new Set(skillFiles.map((f) => relative(SKILLS_DIR, f).replace(/\.md$/, '')));
    const dangling = files.flatMap((file) =>
      [...read(file).matchAll(/\/(sw-[a-z0-9-]+[a-z0-9])/g)].filter((m) => !names.has(m[1] ?? '')).map((m) => `${relative(SKILLS_DIR, file)}: ${m[0]}`),
    );
    expect([...new Set(dangling)]).toEqual([]);
  });

  it('names only API routes the server registers', () => {
    const refs = files.flatMap((file) => extractApiRefs(relative(SKILLS_DIR, file), read(file)));
    expect(refs.length).toBeGreaterThan(100);
    const unknown = refs.filter(
      (ref) => !routes.some((route) => (ref.method === null || route.method === ref.method) && matches(route.url, ref.path)),
    );
    expect(unknown.map((r) => `${r.file}: ${r.method ?? 'ANY'} ${r.path}  (${r.raw})`)).toEqual([]);
  });

  it('matches placeholders only against route parameters', () => {
    expect(matches('/projects/:id/videos', '/projects/<PID>/videos')).toBe(true);
    expect(matches('/projects/:id/videos', '/projects/$PID/videos')).toBe(true);
    expect(matches('/queue/config', '/queue/<X>')).toBe(false);
    expect(matches('/projects/:id', '/projects/<PID>/videos')).toBe(false);
    expect(extractApiRefs('x', "curl -s -X PATCH http://127.0.0.1:8787/scenes/<SID> \\\n  -d '{}'\nGET /queue?x=1.")).toEqual([
      { file: 'x', method: 'GET', path: '/queue', raw: 'GET /queue' },
      { file: 'x', method: 'PATCH', path: '/scenes/<SID>', raw: 'http://127.0.0.1:8787/scenes/<SID>' },
    ]);
  });
});
