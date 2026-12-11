import type { QueuePause, ServerMessage } from '@scenewright/shared';
import { describe, expect, it } from 'vitest';
import { summarizeWork, type PopupStatus } from '../src/background/status.js';
import type { RunnableMessage } from '../src/runtime-messages.js';
import { viewFor } from '../src/popup/view-model.js';

const ID = 'a'.repeat(32);

function status(over: Partial<PopupStatus> = {}): PopupStatus {
  return {
    version: '0.1.0+abc',
    port: 8787,
    extension_id: ID,
    connection: 'connected',
    pause: null,
    work: null,
    work_tab_id: null,
    flow_tab_open: false,
    ...over,
  };
}

const pause = (reason: QueuePause['reason'], detail: string | null = null): QueuePause => ({
  paused: true,
  reason,
  detail,
  job_id: null,
  batch_id: null,
  at: '2026-12-08T08:00:00Z',
});

describe('popup view', () => {
  it('shows a ready state and offers to open Flow when connected and idle', () => {
    const view = viewFor(status());
    expect(view).toMatchObject({ tone: 'ok', pill: 'Connected', headline: 'Ready', dashboard: true, command: null });
    expect(view.flow?.label).toBe('Open Flow');
  });

  it('offers to bring an open Flow tab forward', () => {
    expect(viewFor(status({ flow_tab_open: true })).flow?.label).toBe('Show Flow tab');
    expect(viewFor(status({ work_tab_id: 7 })).flow?.hint).toBe('Working in this tab');
  });

  it('gives the pairing command, with this extension id, when the server does not trust it', () => {
    for (const connection of ['unpaired', 'paired_elsewhere'] as const) {
      const view = viewFor(status({ connection }));
      expect(view.tone).toBe('warn');
      expect(view.command?.text).toBe(`scenewright pair-extension ${ID}`);
      expect(view.flow).toBeNull();
    }
  });

  it('asks the user to turn one off when another Scenewright extension holds the server', () => {
    const view = viewFor(status({ connection: 'duplicate' }));
    expect(view).toMatchObject({ tone: 'danger', pill: 'Conflict', command: null, flow: null, dashboard: true });
    expect(view.body).toContain('chrome://extensions');
  });

  it('says how to start the server when nothing answers on the port', () => {
    const view = viewFor(status({ connection: 'unreachable', port: 9000 }));
    expect(view).toMatchObject({ tone: 'off', pill: 'Offline', dashboard: false });
    expect(view.body).toContain('127.0.0.1:9000');
    expect(view.command?.text).toContain('@scenewright/server start');
  });

  it('tells a pause by the user apart from a stop on a Flow warning', () => {
    expect(viewFor(status({ pause: pause('user') }))).toMatchObject({ tone: 'warn', headline: 'Queue paused' });
    const stopped = viewFor(status({ pause: pause('captcha', 'Flow asked for a check') }));
    expect(stopped).toMatchObject({ tone: 'danger', headline: 'Queue stopped', detail: 'Flow asked for a check' });
    expect(stopped.body).toContain('a captcha');
  });

  it('shows the work in hand while running', () => {
    const view = viewFor(status({ work: { title: 'Generating a video', detail: 'a fox at dawn' }, work_tab_id: 3 }));
    expect(view).toMatchObject({ tone: 'busy', pill: 'Working', headline: 'Generating a video', detail: 'a fox at dawn' });
  });
});

describe('work summary', () => {
  it('names a job by its kind and clips a long prompt', () => {
    const message = { type: 'job.assign', job: { kind: 'i2v', prompt: `  ${'word '.repeat(60)}` } } as unknown as RunnableMessage;
    const summary = summarizeWork(message);
    expect(summary.title).toBe('Generating a video');
    expect(summary.detail?.length).toBe(120);
    expect(summary.detail?.endsWith('…')).toBe(true);
  });

  it('counts the items of a batch or a collect pass', () => {
    const batch = { type: 'batch.assign', batch: { items: [{}, {}] } } as unknown as Extract<ServerMessage, { type: 'batch.assign' }>;
    expect(summarizeWork(batch)).toEqual({ title: 'Running an Agent batch', detail: '2 items' });
    const collect = { type: 'jobs.collect', collect: { items: [{}] } } as unknown as RunnableMessage;
    expect(summarizeWork(collect)).toEqual({ title: 'Collecting finished renders', detail: '1 job' });
  });
});
