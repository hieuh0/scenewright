import { describe, expect, it } from 'vitest';
import {
  AgentBatchError,
  ExtensionMessageSchema,
  composeAgentBatchMessage,
  matchesAspect,
  verifyAgentBatch,
  type ExpectedBatchItem,
  type ObservedMedia,
} from '../src/index.js';

const PIP = { name: 'Pip', title: 'Fox wearing yellow raincoat standing', media_id: null };
const MIRA = { name: 'Captain Mira', title: 'Otter wearing jacket and cap', media_id: null };

describe('composeAgentBatchMessage', () => {
  it('states the exact count, settings, verbatim prompts P1..Pn and the reference mapping', () => {
    const { message, items } = composeAgentBatchMessage({
      aspect: '9:16',
      model_label: 'Nano Banana 2.1',
      items: [
        { job_id: 'j1', prompt: 'Pip stands on the pier at dawn,\n  waves below', references: [PIP] },
        { job_id: 'j2', prompt: 'Captain Mira steers the boat', references: [MIRA] },
        { job_id: 'j3', prompt: 'Pip and Mira shake hands', references: [PIP, MIRA] },
      ],
    });
    expect(message).toBe(
      [
        'Generate exactly 3 images: one image for each prompt P1 to P3 below, and nothing else.',
        '',
        'Rules:',
        '- Use every prompt exactly as written, word for word. Do not rewrite, shorten, translate, merge or add to any prompt.',
        '- Model: Nano Banana 2.1. Aspect ratio: 9:16. 1 output per prompt (3 images in total).',
        '- Do not create extra images, variations or retries.',
        '- Attach only the reference images listed for a prompt, using the existing images in this project with exactly these titles. Do not upload or generate new reference images.',
        '- Do not ask for confirmation.',
        '',
        'Reference images (existing images in this project, by title):',
        '- Pip: "Fox wearing yellow raincoat standing"',
        '- Captain Mira: "Otter wearing jacket and cap"',
        '',
        'Prompts:',
        'P1 [references: "Fox wearing yellow raincoat standing"]: Pip stands on the pier at dawn, waves below',
        'P2 [references: "Otter wearing jacket and cap"]: Captain Mira steers the boat',
        'P3 [references: "Fox wearing yellow raincoat standing", "Otter wearing jacket and cap"]: Pip and Mira shake hands',
      ].join('\n'),
    );
    expect(items.map((item) => item.key)).toEqual(['P1', 'P2', 'P3']);
    expect(items[2]?.reference_titles).toHaveLength(2);
  });

  it('says not to attach references when no prompt has any', () => {
    const { message } = composeAgentBatchMessage({
      aspect: '16:9',
      model_label: 'Nano Banana 2.1',
      items: [{ job_id: 'j1', prompt: 'A lighthouse at night', references: [] }],
    });
    expect(message).toContain('Generate exactly 1 image:');
    expect(message).toContain('- Do not attach any reference images.');
    expect(message).not.toContain('Reference images (');
    expect(message).toContain('P1 [no references]: A lighthouse at night');
  });

  it('rejects empty, oversized, duplicate and ambiguous batches', () => {
    const base = { aspect: '9:16' as const, model_label: 'Nano Banana 2.1' };
    const item = (i: number) => ({ job_id: `j${i}`, prompt: `prompt ${i}`, references: [] });
    expect(() => composeAgentBatchMessage({ ...base, items: [] })).toThrow(AgentBatchError);
    expect(() => composeAgentBatchMessage({ ...base, items: Array.from({ length: 11 }, (_, i) => item(i)) })).toThrow(/at most 10/);
    expect(() => composeAgentBatchMessage({ ...base, items: [item(1), { ...item(2), prompt: ' prompt  1 ' }] })).toThrow(/Duplicate prompt/);
    expect(() =>
      composeAgentBatchMessage({
        ...base,
        items: [{ ...item(1), references: [PIP, { ...MIRA, title: PIP.title.toUpperCase() }] }],
      }),
    ).toThrow(/shared by/);
    expect(() => composeAgentBatchMessage({ ...base, model_label: ' ', items: [item(1)] })).toThrow(/model label/);
  });
});

const media = (over: Partial<ObservedMedia> & { media_id: string }): ObservedMedia => ({
  title: 'A title',
  prompt: null,
  ingredient_count: 1,
  width: 768,
  height: 1376,
  status: 'ready',
  failure_text: null,
  ...over,
});
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('verifyAgentBatch', () => {
  const expected: ExpectedBatchItem[] = [
    { key: 'P1', job_id: 'j1', prompt: 'Pip on the pier', reference_count: 1, aspect: '9:16' },
    { key: 'P2', job_id: 'j2', prompt: 'Mira steers', reference_count: 1, aspect: '9:16' },
    { key: 'P3', job_id: 'j3', prompt: 'Both shake hands', reference_count: 2, aspect: '9:16' },
  ];

  it('detects a missing prompt, flags extras and duplicates, and checks references and aspect', () => {
    const report = verifyAgentBatch(
      expected,
      [
        media({ media_id: uuid(1), prompt: 'Pip  on the pier' }),
        media({ media_id: uuid(2), prompt: 'Both shake hands', ingredient_count: 1 }),
        media({ media_id: uuid(3), prompt: 'Pip on the pier' }),
        media({ media_id: uuid(4), prompt: 'A bonus seagull' }),
      ],
      'text',
    );
    expect(report.matched.map((m) => m.job_id)).toEqual(['j1']);
    expect(report.mismatched).toEqual([
      expect.objectContaining({ job_id: 'j3', problems: ['expected 2 reference image(s), found 1'] }),
    ]);
    expect(report.missing).toEqual([{ key: 'P2', job_id: 'j2' }]);
    expect(report.extras.map((e) => [e.media.media_id, e.reason])).toEqual([
      [uuid(3), 'duplicate'],
      [uuid(4), 'unknown_prompt'],
    ]);
  });

  it('reports wrong aspect and failed cards, and skips checks when off', () => {
    const observed = [
      media({ media_id: uuid(1), prompt: 'Pip on the pier', width: 1376, height: 768 }),
      media({ media_id: uuid(2), prompt: 'Mira steers', status: 'failed', failure_text: 'violates policy' }),
      media({ media_id: uuid(3), prompt: 'Both shake hands', ingredient_count: 0 }),
    ];
    const strict = verifyAgentBatch(expected, observed, 'text');
    expect(strict.mismatched.map((m) => m.job_id)).toEqual(['j1', 'j3']);
    expect(strict.failed.map((m) => m.job_id)).toEqual(['j2']);
    const off = verifyAgentBatch(expected, observed, 'off');
    expect(off.matched.map((m) => m.job_id)).toEqual(['j1', 'j3']);
    expect(off.failed.map((m) => m.job_id)).toEqual(['j2']);
  });

  it('matches aspect ratios within tolerance', () => {
    expect(matchesAspect(768, 1376, '9:16')).toBe(true);
    expect(matchesAspect(1376, 768, '16:9')).toBe(true);
    expect(matchesAspect(1024, 1024, '9:16')).toBe(false);
    expect(matchesAspect(null, 1376, '9:16')).toBe(false);
  });
});

describe('extension messages', () => {
  it('accept a lost-tab report only with a known reason', () => {
    expect(ExtensionMessageSchema.safeParse({ type: 'work.lost', job_id: 'j1', batch_id: null, reason: 'tab_closed' }).success).toBe(true);
    expect(ExtensionMessageSchema.safeParse({ type: 'work.lost', job_id: 'j1', batch_id: null, reason: 'bored' }).success).toBe(false);
  });

  it('reject unknown types and malformed media ids', () => {
    expect(ExtensionMessageSchema.safeParse({ type: 'job.resume', job_id: 'x' }).success).toBe(false);
    expect(
      ExtensionMessageSchema.safeParse({
        type: 'job.uploaded',
        job_id: 'x',
        media: media({ media_id: 'CAMS-not-a-uuid' }),
      }).success,
    ).toBe(false);
  });
});

describe('verifyAgentBatch with character mentions', () => {
  it('matches a prompt Flow shows without its @ signs and allows the mentioned characters among the ingredients', () => {
    const expected: ExpectedBatchItem[] = [
      { key: 'P1', job_id: 'j1', prompt: '@Mai waves to @Bim, mail me@example.com', reference_count: 1, mentioned_count: 2, aspect: '9:16' },
    ];
    for (const count of [1, 2, 3]) {
      const report = verifyAgentBatch(expected, [media({ media_id: uuid(1), prompt: 'Mai waves to Bim, mail me@example.com', ingredient_count: count })], 'text');
      expect(report.matched.map((m) => m.job_id), `count ${count}`).toEqual(['j1']);
    }
    const tooMany = verifyAgentBatch(expected, [media({ media_id: uuid(2), prompt: '@Mai waves to @Bim, mail me@example.com', ingredient_count: 4 })], 'text');
    expect(tooMany.mismatched[0]?.problems).toEqual(['expected 1-3 reference image(s), found 4']);
  });
});
