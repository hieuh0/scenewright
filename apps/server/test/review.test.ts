import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { RoleEntry } from '@scenewright/shared';
import type { ProcessRunner } from '../src/media/process.js';
import { CommandNotFoundError } from '../src/media/process.js';
import {
  parseAgyModels,
  parseCodexModelsCache,
  ProviderCatalog,
  resolveRole,
  RoleConfigError,
  saveRoles,
  validateRoleEntry,
  type ProviderEnv,
} from '../src/review/cli-providers.js';
import { buildCliInvocation, CliProviderError, CliRunner, extractJsonObject, parseAgyEnvelope } from '../src/review/cli-runner.js';
import { createContactSheets, gridFor, sampleFrames } from '../src/review/contact-sheets.js';
import { scoreReviewAnswer, verdict } from '../src/review/review-scoring.js';
import { VideoReviewer } from '../src/review/video-reviewer.js';
import { openDatabase } from '../src/db/database.js';
import { createTestApp, json } from './helpers.js';
import { cleanupTempDirs, makeClip, tempDir } from './media-helpers.js';

const fixture = (name: string): string => readFileSync(join(import.meta.dirname, 'fixtures', 'review', name), 'utf8');
const role = (provider: RoleEntry['provider'], model: string | null = null, effort: string | null = null): RoleEntry => ({ provider, model, effort });

afterAll(cleanupTempDirs);

describe('review answer parsing (captured CLI output samples)', () => {
  it('scores a fenced claude answer, repairing near-miss keys', () => {
    const review = scoreReviewAnswer('s1', extractJsonObject(fixture('claude-answer.txt')), 32, 4, 'claude');
    // 8.5*.25 + 8*.2 + 7*.2 + 8.5*.15 + 7.5*.1 + 8*.1 = 7.95
    expect(review.overall_score).toBe(7.95);
    expect(review.verdict).toBe('good');
    expect(review.errors).toEqual([
      { severity: 'HIGH', time_range: '4.5s-6s', description: 'Camera drift: slow unwanted zoom toward the lantern' },
      { severity: 'MINOR', time_range: '2s-3s', description: 'Prop count changes: two rope coils become three' },
    ]);
    // The unreadable segment is dropped; the string score is accepted.
    expect(review.usable_segments).toEqual([
      { time_range: '0s-4.5s', score: 8.2 },
      { time_range: '6s-8s', score: 7.4 },
    ]);
    expect(review.fix_guide).toBe('Regenerate video (motion artifacts are random, retry may fix)');
    expect(review).toMatchObject({ frames_analyzed: 32, fps_used: 4, has_critical_errors: false, provider: 'claude' });
  });

  it('caps a review with a CRITICAL error from an agy envelope', () => {
    const answer = parseAgyEnvelope(fixture('agy-envelope.json'));
    const review = scoreReviewAnswer('s2', extractJsonObject(answer), 16, 4, 'agy');
    expect(review.has_critical_errors).toBe(true);
    expect(review.dimensions.character_consistency).toBe(2.5);
    expect(review.overall_score).toBeLessThanOrEqual(5.9);
    expect(review.verdict).toBe('poor');
    expect(review.fix_guide).toBe("REGENERATE_IMAGE then GENERATE_VIDEO: simplify prompt, add 'steady camera, minimal movement'");
  });

  it('refuses an agy answer written after a tool was denied', () => {
    expect(() => parseAgyEnvelope(fixture('agy-denied.json'))).toThrow(/auto-denied.*Run shell command/);
    expect(() => parseAgyEnvelope('Permission denied: run_command')).toThrow(/non-JSON/);
    expect(() => parseAgyEnvelope('{"status":"ERROR","response":""}')).toThrow(/status="ERROR"/);
    expect(() => parseAgyEnvelope('')).toThrow(/no output/);
  });

  it('scores a codex answer and gives a reverse-motion fix', () => {
    const review = scoreReviewAnswer('s3', extractJsonObject(fixture('codex-answer.txt')), 8, 4, 'codex');
    expect(review.overall_score).toBe(5.95);
    expect(review.verdict).toBe('poor');
    expect(review.fix_guide).toContain('reverse motion is random');
  });

  it('rejects answers that would fake a score', () => {
    expect(() => scoreReviewAnswer('s', { errors: [] }, 1, 4, 'claude')).toThrow(/no dimensions/);
    expect(() => scoreReviewAnswer('s', { dimensions: { composition: 5 }, errors: [{ description: 'x' }] }, 1, 4, 'claude')).toThrow(/severity/);
    expect(() => extractJsonObject('no json here')).toThrow(CliProviderError);
  });

  it('maps scores to verdicts at the documented thresholds', () => {
    expect([9, 8.99, 7.5, 6, 5.99, 4, 3.99].map(verdict)).toEqual(['excellent', 'good', 'good', 'acceptable', 'poor', 'poor', 'unusable']);
  });
});

describe('CLI invocations', () => {
  const sheets = ['/tmp/review/sheet_00.jpg', '/tmp/review/sheet_01.jpg'];

  it('claude may only Read, with the sheet directory added', () => {
    const inv = buildCliInvocation(role('claude', 'sonnet', 'high'), { prompt: 'RUBRIC', images: sheets }, '/x');
    expect(inv.command).toBe('claude');
    expect(inv.args).toEqual([
      '-p', 'Read the images at: /tmp/review/sheet_00.jpg, /tmp/review/sheet_01.jpg, in that order. RUBRIC',
      '--allowedTools', 'Read', '--output-format', 'text', '--add-dir', '/tmp/review', '--model', 'sonnet', '--effort', 'high',
    ]);
  });

  it('agy is steered to its file tool and drops effort when the model names one', () => {
    const inv = buildCliInvocation(role('agy', 'gemini-3.8-flash-low', 'low'), { prompt: 'RUBRIC', images: [sheets[0] ?? ''] }, '/x');
    expect(inv.args[1]).toContain('Do NOT run any shell command');
    expect(inv.args).toContain('--output-format');
    expect(inv.args).toContain('--model');
    expect(inv.args).not.toContain('--effort');
  });

  it('codex gets images with -i, a read-only sandbox and effort as a config override', () => {
    const inv = buildCliInvocation(role('codex', 'gpt-5.5', 'medium'), { prompt: 'RUBRIC', images: sheets }, '/tmp/answer.txt');
    expect(inv.args).toEqual([
      'exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-i', sheets[0], '-i', sheets[1], '-o', '/tmp/answer.txt',
      '-m', 'gpt-5.5', '-c', 'model_reasoning_effort="medium"', 'RUBRIC',
    ]);
    expect(inv.outputFile).toBe('/tmp/answer.txt');
  });

  it('text-only roles get no tool permissions', () => {
    expect(buildCliInvocation(role('claude'), { prompt: 'write SEO' }, '/x').args).toEqual(['-p', 'write SEO', '--output-format', 'text']);
  });

  it('refuses to invoke the manual provider', () => {
    expect(() => buildCliInvocation(role('manual'), { prompt: 'x' }, '/x')).toThrow(/manual/);
  });

  it('runs the CLI through the injected runner and reads codex output from its file', async () => {
    const calls: string[][] = [];
    const runner: ProcessRunner = (command, args) => {
      calls.push([command, ...args]);
      const out = args[args.indexOf('-o') + 1];
      if (out) writeFileSync(out, fixture('codex-answer.txt'));
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };
    const answer = await new CliRunner(runner).run(role('codex'), { prompt: 'p', images: ['/tmp/a.jpg'] });
    expect(JSON.parse(answer)).toMatchObject({ dimensions: { composition: 4 } });
    expect(calls[0]?.[0]).toBe('codex');
  });

  it('reports a failed or missing CLI with its output', async () => {
    const failing: ProcessRunner = () => Promise.resolve({ code: 1, stdout: "There's an issue with the selected model", stderr: 'error' });
    await expect(new CliRunner(failing).run(role('claude'), { prompt: 'p' })).rejects.toThrow(/exit 1.*selected model/);
    const missing: ProcessRunner = (command) => Promise.reject(new CommandNotFoundError(command));
    await expect(new CliRunner(missing).run(role('agy'), { prompt: 'p' })).rejects.toThrow(/'agy' CLI not found/);
  });
});

describe('role configuration', () => {
  const env = (installed: string[], models: string[] = []): ProviderEnv => ({
    hasBinary: (binary) => Promise.resolve(installed.includes(binary)),
    listModels: () => Promise.resolve(models.map((id) => ({ id, label: id }))),
  });

  it('validates provider, effort ladder, agy model catalog and installed binaries', async () => {
    await expect(validateRoleEntry('video_review', role('agy', null, 'xhigh'), env(['agy']))).rejects.toThrow(/not supported by agy/);
    await expect(validateRoleEntry('video_review', role('agy', 'm1', 'low'), env(['agy'], ['m1']))).rejects.toThrow(/encodes the effort/);
    await expect(validateRoleEntry('video_review', role('agy', 'nope'), env(['agy'], ['m1']))).rejects.toThrow(/Unknown agy model/);
    await expect(validateRoleEntry('video_review', role('codex'), env([]))).rejects.toThrow(RoleConfigError);
    await expect(validateRoleEntry('video_review', role('manual', 'x'), env([]))).rejects.toThrow(/no model or effort/);
    await expect(validateRoleEntry('seo_writer', role('claude', 'some-new-model', 'max'), env(['claude']))).resolves.toMatchObject({ model: 'some-new-model' });
  });

  it('persists roles per role and falls back to claude', () => {
    const db = openDatabase(':memory:');
    expect(resolveRole(db, 'video_review')).toEqual(role('claude'));
    saveRoles(db, { video_review: role('codex', null, 'high') });
    expect(resolveRole(db, 'video_review')).toEqual(role('codex', null, 'high'));
    expect(resolveRole(db, 'seo_writer')).toEqual(role('claude'));
    db.close();
  });

  it('parses agy and codex model catalogs', () => {
    expect(parseAgyModels('Fetching available models...\ngemini-3.8-flash-low\tGemini Flash (low)\nclaude-sonnet-4-6\tSonnet\n')).toEqual([
      { id: 'gemini-3.8-flash-low', label: 'Gemini Flash (low)' },
      { id: 'claude-sonnet-4-6', label: 'Sonnet' },
    ]);
    const cache = JSON.stringify({
      models: [
        { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] },
        { slug: 'hidden', visibility: 'hide' },
      ],
    });
    expect(parseCodexModelsCache(cache)).toEqual([{ id: 'gpt-5.5', label: 'GPT-5.5', efforts: ['low', 'high'] }]);
  });
});

describe('provider model catalog', () => {
  function fakeRunner() {
    const calls: string[] = [];
    const runner: ProcessRunner = (command, args) => {
      calls.push([command, ...args].join(' '));
      if (command === 'which') return Promise.resolve({ code: 0, stdout: `/usr/bin/${args[0]}\n`, stderr: '' });
      return Promise.resolve({ code: 0, stdout: 'header\nm1\tModel one\n', stderr: '' });
    };
    return { calls, runner };
  }

  it('caches the list, rate-limits forced refreshes and shares a load in flight', async () => {
    const { calls, runner } = fakeRunner();
    let now = 1_000_000;
    const catalog = new ProviderCatalog(runner, '/nonexistent', () => now);

    // Concurrent plain reads share one load.
    const [a, b] = await Promise.all([catalog.listModels('agy'), catalog.listModels('agy')]);
    expect(a).toEqual([{ id: 'm1', label: 'Model one' }]);
    expect(b).toEqual(a);
    expect(calls).toEqual(['which agy', 'agy models']);

    // A burst of refreshes right after a load spawns nothing.
    for (let i = 0; i < 20; i += 1) await catalog.refreshModels('agy');
    await catalog.listModels('agy');
    expect(calls).toHaveLength(2);

    // After the rate-limit window a refresh re-reads (PATH included); a plain read still uses the cache.
    now += 31_000;
    await catalog.listModels('agy');
    expect(calls).toHaveLength(2);
    await catalog.refreshModels('agy');
    expect(calls).toEqual(['which agy', 'agy models', 'which agy', 'agy models']);
  });

  it('runs a forced refresh on its own instead of joining a plain load in flight', async () => {
    const calls: string[] = [];
    const pending: (() => void)[] = [];
    let installed = false;
    // `which` answers only when released, so the plain load is still in flight when the refresh comes.
    const runner: ProcessRunner = (command, args) => {
      calls.push([command, ...args].join(' '));
      if (command === 'which') {
        const found = installed;
        return new Promise((resolve) => pending.push(() => resolve({ code: found ? 0 : 1, stdout: found ? '/usr/bin/agy\n' : '', stderr: '' })));
      }
      return Promise.resolve({ code: 0, stdout: 'header\nm1\tModel one\n', stderr: '' });
    };
    const catalog = new ProviderCatalog(runner, '/nonexistent', () => 0);

    const plain = catalog.listModels('agy');
    installed = true; // the user installs agy, then clicks refresh while the page's first load still runs
    const forced = [catalog.refreshModels('agy'), catalog.refreshModels('agy')];
    await vi.waitFor(() => expect(pending).toHaveLength(2)); // two lookups: the plain one and one shared by both refreshes
    for (const release of pending.splice(0)) release();

    expect(await plain).toEqual([]);
    expect(await forced[0]).toEqual([{ id: 'm1', label: 'Model one' }]);
    expect(await forced[1]).toEqual([{ id: 'm1', label: 'Model one' }]);
    expect(calls).toEqual(['which agy', 'which agy', 'agy models']);
    // The refreshed list is what stays cached, not the older plain result that finished alongside it.
    expect(await catalog.listModels('agy')).toEqual([{ id: 'm1', label: 'Model one' }]);
  });

  it('keeps the newer PATH lookup when an older one finishes after it', async () => {
    const pending: (() => void)[] = [];
    let installed = false;
    const runner: ProcessRunner = (command, args) => {
      if (command !== 'which') throw new Error(`unexpected ${command}`);
      const found = installed;
      return new Promise((resolve) => pending.push(() => resolve({ code: found ? 0 : 1, stdout: found ? `/usr/bin/${args[0]}\n` : '', stderr: '' })));
    };
    const catalog = new ProviderCatalog(runner, '/nonexistent', () => 0);

    const plain = catalog.hasBinary('agy'); // started before the install
    installed = true;
    const forced = catalog.hasBinary('agy', true);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[1]!(); // the forced lookup finishes first
    expect(await forced).toBe(true);
    pending[0]!(); // the older lookup finishes last
    expect(await plain).toBe(false);
    // The cached answer is the newer lookup's, so no further `which` runs.
    expect(await catalog.hasBinary('agy')).toBe(true);
    expect(pending).toHaveLength(2);
  });

  it('caches a missing binary briefly instead of looking it up on every request', async () => {
    const calls: string[] = [];
    let now = 0;
    const runner: ProcessRunner = (command, args) => {
      calls.push([command, ...args].join(' '));
      return Promise.resolve({ code: 1, stdout: '', stderr: '' });
    };
    const catalog = new ProviderCatalog(runner, '/nonexistent', () => now);
    for (let i = 0; i < 10; i += 1) expect(await catalog.listModels('agy')).toEqual([]);
    expect(await catalog.hasBinary('agy')).toBe(false);
    expect(calls).toEqual(['which agy']);
    now += 31_000;
    await catalog.listModels('agy');
    expect(calls).toEqual(['which agy', 'which agy']);
  });

  it('refreshes only through a POST that other sites cannot send', async () => {
    const app = createTestApp();
    try {
      // The old forced GET is gone: a page could fire it blindly with <img>.
      const forcedGet = await app.inject({ method: 'GET', url: '/cli-providers/agy/models?force=true', headers: { origin: 'https://evil.example' } });
      expect(forcedGet.statusCode).toBe(400);
      const crossSite = await app.inject({ method: 'POST', url: '/cli-providers/agy/models/refresh', headers: { origin: 'https://evil.example' } });
      expect(crossSite.statusCode).toBe(403);
      // 'manual' has no binary, so this same-origin refresh spawns nothing.
      expect(json(await app.inject({ method: 'POST', url: '/cli-providers/manual/models/refresh' }), 200)).toEqual({ provider: 'manual', models: [] });
    } finally {
      await app.close();
    }
  });
});

describe('contact sheets and the review flow', () => {
  it('thins frames evenly and fills every grid cell', () => {
    expect(sampleFrames([1, 2, 3, 4, 5, 6, 7, 8], 4)).toEqual([1, 3, 5, 7]);
    expect(gridFor(9, 3)).toEqual({ cols: 3, rows: 3 });
    expect(gridFor(8, 3)).toEqual({ cols: 2, rows: 4 });
    expect(gridFor(7, 3)).toEqual({ cols: 1, rows: 7 });
  });

  it('builds timestamped sheets and reviews a scene through an injected CLI', async () => {
    const dir = tempDir('sw-review-');
    const clip = await makeClip(join(dir, 'clip.mp4'), { duration: 2.5, tone: null });
    const sheets = await createContactSheets(clip, 4, join(dir, 'sheets'), { maxFrames: 64, cols: 3, rows: 3, frameWidth: 160 });
    expect(sheets.frames).toBe(10);
    expect(sheets.sheets).toHaveLength(2);

    let prompt = '';
    const runner: ProcessRunner = (_command, args) => {
      prompt = args[1] ?? '';
      return Promise.resolve({ code: 0, stdout: fixture('claude-answer.txt'), stderr: '' });
    };
    const reviewer = new VideoReviewer(new CliRunner(runner));
    const scene = { id: 'scene-1', prompt: 'Pip looks at the sea', video_prompt: 'slow pan', character_names: ['Pip'] };
    const review = await reviewer.reviewScene(scene as never, clip, 'light', role('claude'));
    expect(prompt).toContain('EXPECTED CHARACTERS: Pip');
    expect(prompt).toMatch(/Read the images at: .*sheet_00\.jpg, .*sheet_01\.jpg/);
    expect(review).toMatchObject({ scene_id: 'scene-1', overall_score: 7.95, frames_analyzed: 10, fps_used: 4 });
  }, 60_000);

  it('hand-scored reviews go through the same rules over HTTP', async () => {
    const app = createTestApp();
    const project = json<{ id: string }>(await app.inject({ method: 'POST', url: '/projects', payload: { name: 'Review' } }), 201);
    const video = json<{ id: string }>(await app.inject({ method: 'POST', url: `/projects/${project.id}/videos`, payload: { title: 'V' } }), 201);
    const scene = json<{ id: string }>(await app.inject({ method: 'POST', url: `/videos/${video.id}/scenes`, payload: { prompt: 'p' } }), 201);
    const dims = { character_consistency: 9, prompt_adherence: 9, motion_quality: 9, visual_fidelity: 9, temporal_coherence: 9, composition: 9 };
    const result = json<{ overall_score: number; verdict: string; scene_reviews: { has_critical_errors: boolean; provider: string }[] }>(
      await app.inject({
        method: 'POST',
        url: `/videos/${video.id}/review-submit`,
        payload: { scores: [{ scene_id: scene.id, dimensions: dims, errors: [{ severity: 'CRITICAL', time_range: '1s-2s', description: 'Brand logo on the hull' }] }] },
      }),
      200,
    );
    expect(result).toMatchObject({ overall_score: 5.9, verdict: 'poor' });
    expect(result.scene_reviews[0]).toMatchObject({ has_critical_errors: true, provider: 'manual' });

    const roles = json<{ roles: Record<string, RoleEntry> }>(
      await app.inject({ method: 'PATCH', url: '/cli-providers/roles', payload: { roles: { video_review: { provider: 'manual' } } } }),
      200,
    );
    expect(roles.roles.video_review).toEqual(role('manual'));
    const blocked = await app.inject({ method: 'POST', url: `/videos/${video.id}/review`, payload: {} });
    expect(blocked.statusCode).toBe(409);
    await app.close();
  });
});
