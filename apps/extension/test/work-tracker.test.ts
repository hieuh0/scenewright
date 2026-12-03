import { describe, expect, it, vi } from 'vitest';
import type { ExtensionMessage } from '@scenewright/shared';
import type { BackgroundRequest, RunnableMessage } from '../src/runtime-messages.js';
import { WorkTracker, type TrackedTab } from '../src/background/work-tracker.js';

const PROJECT = 'https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67';
const TAB = 7;

const assign: RunnableMessage = {
  type: 'job.assign',
  job: {
    job_id: 'job-1',
    kind: 'image',
    flow_project_url: PROJECT,
    ui_language: 'en',
    prompt: 'A fox in a raincoat',
    aspect: '9:16',
    model_label: 'Nano Banana Pro',
    ingredients: [],
    source: null,
    video: null,
    upload: null,
    timeout_s: 600,
  },
};

/** Chrome and the server link in memory: one Flow tab whose content script answers with a document id. */
function harness(options: { tab?: TrackedTab | undefined; failSends?: number; holdAnswers?: boolean } = {}) {
  const server: ExtensionMessage[] = [];
  const delivered: { tabId: number; request: BackgroundRequest }[] = [];
  const badges: string[] = [];
  let tab: TrackedTab | undefined = 'tab' in options ? options.tab : { id: TAB, status: 'complete', url: `${PROJECT}/` };
  let failSends = options.failSends ?? 0;
  let doc = 'doc-1';
  /** With `holdAnswers`, the content script's answers wait here until `answer()`. */
  const held: (() => void)[] = [];
  const tracker = new WorkTracker({
    findTab: () => Promise.resolve(tab),
    sendToTab: (tabId, request) => {
      if (failSends > 0) {
        failSends -= 1;
        return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
      }
      delivered.push({ tabId, request });
      const answer = { ok: true, doc };
      if (!options.holdAnswers) return Promise.resolve(answer);
      return new Promise((resolve) => held.push(() => resolve(answer)));
    },
    sendToServer: (message) => {
      server.push(message);
      return true;
    },
    setBadge: (text, _color, title) => {
      badges.push(`${text}: ${title}`);
      return Promise.resolve();
    },
  });
  return {
    tracker,
    server,
    delivered,
    badges,
    setTab: (next: TrackedTab | undefined) => (tab = next),
    newDocument: (next: string) => (doc = next),
    answer: () => held.shift()?.(),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the work held by the background', () => {
  it('hands the work to the Flow project tab and heartbeats for it', async () => {
    const h = harness();
    await h.tracker.assign(assign);
    expect(h.delivered).toEqual([{ tabId: TAB, request: { kind: 'run', message: assign } }]);
    expect(h.tracker.tabId).toBe(TAB);
    expect(h.tracker.heartbeat()).toEqual({ type: 'heartbeat', job_id: 'job-1', batch_id: null });
    expect(h.badges.at(-1)).toMatch(/^RUN/);
  });

  it('reports the work lost when its tab is closed, and stops heartbeating for it', async () => {
    const h = harness();
    await h.tracker.assign(assign);
    h.tracker.onTabRemoved(99); // another tab: nothing happens
    expect(h.server).toEqual([]);
    h.tracker.onTabRemoved(TAB);
    expect(h.server).toEqual([{ type: 'work.lost', job_id: 'job-1', batch_id: null, reason: 'tab_closed' }]);
    expect(h.tracker.heartbeat()).toBeNull();
    // The server decides what comes next (queue again or reconcile); nothing is re-run here.
    expect(h.delivered).toHaveLength(1);
  });

  it('reports the work lost when its tab reloads (a new document starts there)', async () => {
    const h = harness();
    await h.tracker.assign(assign);
    h.tracker.onContentReady(TAB, 'doc-1'); // the same document announcing itself late: still running
    expect(h.server).toEqual([]);
    h.tracker.onContentReady(TAB, 'doc-2');
    expect(h.server).toEqual([{ type: 'work.lost', job_id: 'job-1', batch_id: null, reason: 'tab_reloaded' }]);
    expect(h.tracker.heartbeat()).toBeNull();
  });

  it('reports the work lost when the tab reloads while the work is being handed over', async () => {
    const h = harness({ holdAnswers: true });
    const assigned = h.tracker.assign(assign);
    await vi.waitFor(() => expect(h.delivered).toHaveLength(1)); // doc-1 took the work; its answer is still on the way
    h.tracker.onContentReady(TAB, 'doc-2'); // the tab reloaded before the answer was processed
    h.answer();
    await assigned;
    expect(h.server).toEqual([{ type: 'work.lost', job_id: 'job-1', batch_id: null, reason: 'tab_reloaded' }]);
    expect(h.tracker.heartbeat()).toBeNull();
  });

  it('keeps the work when the document announced during the hand-over is the one that took it', async () => {
    const h = harness({ holdAnswers: true });
    const assigned = h.tracker.assign(assign);
    await vi.waitFor(() => expect(h.delivered).toHaveLength(1));
    h.tracker.onContentReady(TAB, 'doc-1'); // the page that took the work announcing itself late
    h.answer();
    await assigned;
    expect(h.server).toEqual([]);
    expect(h.tracker.heartbeat()).not.toBeNull();
    expect(h.badges.at(-1)).toMatch(/^RUN/);
  });

  it('reports the work lost when Chrome replaces or discards its tab', async () => {
    const replaced = harness();
    await replaced.tracker.assign(assign);
    replaced.tracker.onTabReplaced(TAB, 99); // another tab swapped: nothing happens
    expect(replaced.server).toEqual([]);
    replaced.tracker.onTabReplaced(42, TAB);
    expect(replaced.server).toEqual([{ type: 'work.lost', job_id: 'job-1', batch_id: null, reason: 'tab_replaced' }]);
    expect(replaced.tracker.heartbeat()).toBeNull();

    const discarded = harness();
    await discarded.tracker.assign(assign);
    discarded.tracker.onTabUpdated(99, { discarded: true }, { id: 99, url: PROJECT });
    discarded.tracker.onTabUpdated(TAB, { discarded: false }, { id: TAB, url: PROJECT });
    expect(discarded.server).toEqual([]);
    discarded.tracker.onTabUpdated(TAB, { discarded: true }, { id: TAB, url: PROJECT });
    expect(discarded.server).toEqual([{ type: 'work.lost', job_id: 'job-1', batch_id: null, reason: 'tab_discarded' }]);
    expect(discarded.tracker.heartbeat()).toBeNull();
  });

  it('reports the work lost when its tab leaves Flow, but not on a page change inside Flow', async () => {
    const h = harness();
    await h.tracker.assign(assign);
    h.tracker.onTabUpdated(TAB, { url: `${PROJECT}/edit/00000000-0000-4000-8000-000000000001` }, { id: TAB, url: PROJECT });
    h.tracker.onTabUpdated(TAB, { status: 'loading' }, { id: TAB, url: PROJECT });
    expect(h.server).toEqual([]);
    h.tracker.onTabUpdated(TAB, { url: 'https://example.com/' }, { id: TAB, url: 'https://example.com/' });
    expect(h.server).toEqual([{ type: 'work.lost', job_id: 'job-1', batch_id: null, reason: 'tab_navigated_away' }]);
  });

  it('re-delivers after the "Reload the Flow tab" badge once the tab is reloaded', async () => {
    // The tab was open before the extension loaded: it has no content script yet.
    const h = harness({ failSends: 1 });
    await h.tracker.assign(assign);
    expect(h.delivered).toEqual([]);
    expect(h.badges.at(-1)).toBe('OPEN: Reload the Flow tab so Scenewright can reach it');
    expect(h.tracker.tabId).toBeNull();
    // The heartbeat keeps the unit while the user reloads.
    expect(h.tracker.heartbeat()).not.toBeNull();

    // The reload finishes: the work is handed over, and nothing is reported lost.
    h.tracker.onTabUpdated(TAB, { status: 'complete' }, { id: TAB, url: PROJECT });
    await settle();
    expect(h.delivered).toEqual([{ tabId: TAB, request: { kind: 'run', message: assign } }]);
    expect(h.server).toEqual([]);
    expect(h.badges.at(-1)).toMatch(/^RUN/);
  });

  it('also re-delivers when the reloaded tab announces its content script', async () => {
    const h = harness({ failSends: 1 });
    await h.tracker.assign(assign);
    h.tracker.onContentReady(TAB, 'doc-1');
    await settle();
    expect(h.delivered).toHaveLength(1);
    expect(h.server).toEqual([]);
  });

  it('delivers waiting work when a Flow tab finishes loading, once even if both signals arrive', async () => {
    const h = harness({ tab: undefined });
    await h.tracker.assign(assign);
    expect(h.badges.at(-1)).toBe('OPEN: Open the Flow project tab to continue');
    h.setTab({ id: TAB, status: 'complete', url: PROJECT });
    h.tracker.onTabUpdated(TAB, { status: 'complete' }, { id: TAB, url: PROJECT });
    h.tracker.onContentReady(TAB, 'doc-1');
    await settle();
    expect(h.delivered).toHaveLength(1);
    expect(h.server).toEqual([]);
  });

  it('forgets only the named unit', async () => {
    const h = harness();
    await h.tracker.assign(assign);
    expect(h.tracker.clearIf({ job_id: 'other', batch_id: null })).toBe(false);
    expect(h.tracker.clearIf({ job_id: 'job-1', batch_id: null })).toBe(true);
    expect(h.tracker.heartbeat()).toBeNull();
    h.tracker.onTabRemoved(TAB);
    expect(h.server).toEqual([]);
  });
});
