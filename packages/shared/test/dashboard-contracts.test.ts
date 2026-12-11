import { describe, expect, it } from 'vitest';
import {
  QueueConfigSchema,
  QueueStatusSchema,
  ReviewFeedbackSchema,
  SelfCheckReportSchema,
  SelfCheckResultBodySchema,
  type SelfCheckReport,
} from '../src/index.js';

const report: SelfCheckReport = {
  checked_at: '2026-12-04T00:00:00.000Z',
  url: 'https://flow.google.com/project/x',
  on_project: true,
  expected_project_url: null,
  on_detail_page: false,
  settings_open: false,
  agent_panel_open: false,
  model_label: null,
  result_count: 0,
  restriction: null,
  controls: [{ key: 'prompt', group: 'composer', need: 'required', status: 'found', count: 1, pattern: '/prompt/i', note: null }],
  ok: true,
  summary: 'All required controls found',
};

describe('queue status', () => {
  const config = QueueConfigSchema.parse({
    min_delay_s: 20,
    max_delay_s: 45,
    max_credits_per_job: 50,
    max_credits_per_batch: 500,
    credit_cost_estimates: {},
    batch_size: 10,
    verification: 'text',
    agent_timeout_s: 900,
    job_timeout_s: 300,
    max_in_flight: 4,
    lease_ttl_s: 120,
    ui_language: 'en',
    download_roots: ['/tmp'],
  });
  const status = {
    pause: { paused: false, reason: null, detail: null, job_id: null, batch_id: null, at: null },
    config,
    extension_connected: true,
    extension_conflict: null,
    active: { kind: 'job', id: 'j1', reconcile: false },
    next_dispatch_at: null,
    in_flight: [{ job_id: 'j2', submitted_at: '2026-12-07T00:00:00.000Z', percent: 40 }],
    counts: { QUEUED: 2 },
  };

  it('accepts what GET /queue answers', () => {
    expect(QueueStatusSchema.parse(status)).toEqual(status);
  });

  it('rejects an unknown kind of active work', () => {
    expect(QueueStatusSchema.safeParse({ ...status, active: { kind: 'other', id: 'x', reconcile: false } }).success).toBe(false);
  });
});

describe('self-check report', () => {
  it('accepts a report and drops unknown fields', () => {
    expect(SelfCheckReportSchema.parse({ ...report, extra: 1 })).toEqual(report);
  });

  it('caps the size of the controls list', () => {
    const controls = Array.from({ length: 101 }, () => report.controls[0]);
    expect(SelfCheckReportSchema.safeParse({ ...report, controls }).success).toBe(false);
  });

  it('needs exactly one of report and error in a result body', () => {
    expect(SelfCheckResultBodySchema.safeParse({ report, error: null }).success).toBe(true);
    expect(SelfCheckResultBodySchema.safeParse({ report: null, error: 'no Flow tab' }).success).toBe(true);
    expect(SelfCheckResultBodySchema.safeParse({ report, error: 'both' }).success).toBe(false);
    expect(SelfCheckResultBodySchema.safeParse({ report: null, error: null }).success).toBe(false);
  });
});

describe('review feedback', () => {
  it('accepts ratings, notes and resolved history per scene', () => {
    const feedback = {
      s1: { rating: 'redo', text: 'Face drifts', history: [{ rating: 'redo', text: 'Too dark', resolved_at: '2026-12-04T00:00:00.000Z' }] },
      s2: {},
    };
    expect(ReviewFeedbackSchema.parse(feedback)).toEqual(feedback);
  });

  it('rejects unknown ratings and unknown fields', () => {
    expect(ReviewFeedbackSchema.safeParse({ s1: { rating: 'meh' } }).success).toBe(false);
    expect(ReviewFeedbackSchema.safeParse({ s1: { score: 3 } }).success).toBe(false);
  });
});
