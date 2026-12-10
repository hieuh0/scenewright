import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import JobTable from '../src/components/queue/job-table';
import QueueBanner from '../src/components/queue/queue-banner';
import QueueSummary from '../src/components/queue/queue-summary';
import { mockApi } from './fetch-mock';
import { job, queueStatus } from './fixtures';
import { renderApp } from './render';

const PAUSED = queueStatus({
  pause: { paused: true, reason: 'unusual_activity', detail: 'We noticed unusual activity', job_id: 'abcdef1234', batch_id: null, at: '2026-12-04T01:00:00.000Z' },
  counts: { QUEUED: 3, FAILED: 1 },
});

describe('paused queue banner', () => {
  it('shows the warning reason prominently and resumes only when the user clicks', async () => {
    let paused = true;
    const { calls } = mockApi({
      'GET /queue': () => (paused ? PAUSED : queueStatus()),
      'GET /jobs': () => [],
      'POST /queue/resume': (call) => {
        expect(call.body).toEqual({ confirm: true });
        paused = false;
        return { pause: queueStatus().pause };
      },
    });
    renderApp(<><QueueBanner /><QueueSummary /></>);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('QUEUE PAUSED');
    expect(screen.getByTestId('queue-pause-reason').textContent).toBe('Flow reported unusual activity · We noticed unusual activity');
    expect(alert.textContent).toContain('job abcdef12');
    expect(calls.some((c) => c.path === '/queue/resume')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Resume queue' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/queue/resume']);
    expect(await screen.findByText('queue running')).toBeTruthy();
  });

  it('keeps the banner and shows the error when resume fails', async () => {
    mockApi({
      'GET /queue': () => PAUSED,
      'GET /jobs': () => [],
      'POST /queue/resume': () => ({ status: 400, body: { error: 'Invalid request' } }),
    });
    renderApp(<QueueBanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume queue' }));
    expect(await screen.findByText('Resume failed: Invalid request')).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('renders nothing while the queue runs', async () => {
    mockApi({ 'GET /queue': () => queueStatus({ counts: { RUNNING: 1 } }), 'GET /jobs': () => [] });
    renderApp(<><QueueBanner /><QueueSummary /></>);
    expect(await screen.findByText('queue running')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/rendering in Flow/)).toBeNull();
  });
});

describe('jobs rendering in Flow', () => {
  it('lists each one with its progress, and nothing when none renders', async () => {
    mockApi({
      'GET /queue': () =>
        queueStatus({
          in_flight: [
            { job_id: 'aaaaaaaa-1111', submitted_at: '2026-12-07T01:00:00.000Z', percent: 40 },
            { job_id: 'bbbbbbbb-2222', submitted_at: '2026-12-07T01:00:20.000Z', percent: null },
          ],
        }),
      'GET /jobs': () => [],
    });
    renderApp(<QueueSummary />);
    expect(await screen.findByText('rendering in Flow (2/4):')).toBeTruthy();
    expect(screen.getByText('aaaaaaaa 40%')).toBeTruthy();
    expect(screen.getByText('bbbbbbbb …')).toBeTruthy();
  });
});

describe('job list', () => {
  it('lists jobs newest first with their target, and lets the user retry a failed one', async () => {
    const { calls } = mockApi({
      'GET /queue': () => queueStatus(),
      'GET /jobs': () => [
        job('old-job-1', { updated_at: '2026-12-03T00:00:00.000Z', extra: { target: { type: 'entity', entity_id: 'ent12345x' } } }),
        job('failed-job', { status: 'FAILED', error_code: 'TIMEOUT', error_message: 'No result card', updated_at: '2026-12-04T02:00:00.000Z', extra: { target: { type: 'scene', scene_id: 'scene123x', slot: 'image' } } }),
      ],
      'POST /jobs/failed-job/retry': () => ({ status: 201, body: job('new-job', { retry_of: 'failed-job' }) }),
    });
    renderApp(<JobTable />);
    const rows = await screen.findAllByTestId('job-row');
    expect(rows[0]?.textContent).toContain('scene scene123 · image');
    expect(rows[0]?.textContent).toContain('TIMEOUT: No result card');
    expect(rows[1]?.textContent).toContain('entity ent12345');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/jobs/failed-job/retry')).toBe(true));
  });
});
