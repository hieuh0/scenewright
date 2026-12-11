import { describe, expect, it, vi } from 'vitest';
import type { ExtensionMessage, ObservedMedia } from '@scenewright/shared';
import type { BackgroundRequest, RunnableMessage } from '../src/runtime-messages.js';
import { STUCK_MS, WorkTracker, type TrackedTab } from '../src/background/work-tracker.js';

const PROJECT = 'https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67';
const TAB = 7;
const HOME_TAB = 9;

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
  let clock = 0;
  const server: ExtensionMessage[] = [];
  const delivered: { tabId: number; request: BackgroundRequest }[] = [];
  const badges: string[] = [];
  const reloads: number[] = [];
  const opened: string[] = [];
  let tab: TrackedTab | undefined = 'tab' in options ? options.tab : { id: TAB, status: 'complete', url: `${PROJECT}/` };
  let failSends = options.failSends ?? 0;
  let doc = 'doc-1';
  /** With `holdAnswers`, the content script's answers wait here until `answer()`. */
  const held: (() => void)[] = [];
  /** Runs while a badge is being set, i.e. inside the tracker's await on it. */
  let onBadge: (text: string) => void = () => undefined;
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
    reloadTab: (tabId) => {
      reloads.push(tabId);
      return Promise.resolve();
    },
    openTab: (url) => {
      opened.push(url);
      return Promise.resolve(HOME_TAB);
    },
    sendToServer: (message) => {
      server.push(message);
      return true;
    },
    setBadge: (text, _color, title) => {
      badges.push(`${text}: ${title}`);
      onBadge(text);
      return Promise.resolve();
    },
    now: () => clock,
  });
  return {
    tracker,
    server,
    delivered,
    badges,
    reloads,
    opened,
    setTab: (next: TrackedTab | undefined) => (tab = next),
    newDocument: (next: string) => (doc = next),
    answer: () => held.shift()?.(),
    whileSettingBadge: (hook: (text: string) => void) => (onBadge = hook),
    advance: (ms: number) => (clock += ms),
    failNextSends: (n: number) => (failSends = n),
  };
}

const home: RunnableMessage = { type: 'job.assign', job: { ...assign.job, job_id: 'job-2', kind: 'flow_project', flow_project_url: 'https://flow.google.com/', flow_project: { title: 'T' } } };

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Messages that report work lost; `work.waiting` diagnostics are left out. */
const lost = (messages: ExtensionMessage[]) => messages.filter((m) => m.type !== 'work.waiting');
/** The reasons the tracker gave the server for work no tab has taken yet. */
const waits = (messages: ExtensionMessage[]) => messages.flatMap((m) => (m.type === 'work.waiting' ? [m.reason] : []));

/** What the server sends once a Flow Agent batch is verified: download its results in the project tab. */
const download: RunnableMessage = { type: 'batch.download', batch_id: 'batch-1', flow_project_url: PROJECT, items: [] };

describe('the work held by the background', () => {
  it('opens a tab of its own for work that starts on Flow home and hands it over once its page is ready', async () => {
    const h = harness();
    await h.tracker.assign(home);
    expect(h.opened).toEqual(['https://flow.google.com/']);
    expect(h.delivered).toEqual([]);
    // Another Flow tab finishing a load is not the tab opened for it.
    h.tracker.onTabUpdated(TAB, { status: 'complete' }, { id: TAB, url: PROJECT });
    h.tracker.onContentReady(TAB, 'doc-x');
    await settle();
    expect(h.delivered).toEqual([]);
    // The opened tab's content script announces itself: the work goes there, and only there.
    h.tracker.onContentReady(HOME_TAB, 'doc-1');
    await settle();
    expect(h.delivered).toEqual([{ tabId: HOME_TAB, request: { kind: 'run', message: home } }]);
    expect(h.opened).toHaveLength(1);
    expect(h.tracker.tabId).toBe(HOME_TAB);
    const made: ExtensionMessage = { type: 'job.flow_project_created', job_id: 'job-2', flow_project_id: '0b1c2d3e-4f50-4617-8899-aabbccddeeff', title: 'T' };
    expect(h.tracker.endIf(HOME_TAB, 'doc-1', made)).toBe(true);
    expect(h.tracker.message).toBeNull();
  });

  it('reports the work lost when the tab opened for it is closed before it loads', async () => {
    const h = harness();
    await h.tracker.assign(home);
    h.tracker.onTabRemoved(HOME_TAB);
    expect(h.server).toEqual([{ type: 'work.lost', job_id: 'job-2', batch_id: null, reason: 'tab_closed' }]);
  });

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
    expect(lost(h.server)).toEqual([]);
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
    expect(lost(h.server)).toEqual([]);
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

  it('reports the work lost when the tab reloads while the RUN badge is being set after the hand-over', async () => {
    const h = harness();
    h.whileSettingBadge((text) => {
      if (text === 'RUN') h.tracker.onContentReady(TAB, 'doc-2');
    });
    await h.tracker.assign(assign);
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
    expect(lost(h.server)).toEqual([]);
    expect(h.tracker.runs(TAB, 'doc-1', { job_id: 'job-1', batch_id: null })).toBe(true);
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

  it('accepts intents and real input only for the held unit, from the tab and document that took it', async () => {
    const h = harness();
    const job = { job_id: 'job-1', batch_id: null };
    expect(h.tracker.runs(TAB, 'doc-1', job)).toBe(false); // nothing held yet
    await h.tracker.assign(assign);
    expect(h.tracker.runs(TAB, 'doc-1', job)).toBe(true);
    expect(h.tracker.runs(TAB, 'doc-2', job)).toBe(false); // another document in the same tab
    expect(h.tracker.runs(8, 'doc-1', job)).toBe(false); // another tab
    expect(h.tracker.runs(TAB, 'doc-1', { job_id: 'job-2', batch_id: null })).toBe(false); // another unit
    expect(h.tracker.runs(TAB, 'doc-1', { job_id: null, batch_id: null })).toBe(false);
    expect(h.tracker.clearIf(job)).toBe(true);
    expect(h.tracker.runs(TAB, 'doc-1', job)).toBe(false);
  });

  it('reports the work lost when its tab leaves Flow, but not on a page change inside Flow', async () => {
    const h = harness();
    await h.tracker.assign(assign);
    h.tracker.onTabUpdated(TAB, { url: `${PROJECT}/edit/00000000-0000-4000-8000-000000000001` }, { id: TAB, url: PROJECT });
    h.tracker.onTabUpdated(TAB, { status: 'loading' }, { id: TAB, url: PROJECT });
    expect(lost(h.server)).toEqual([]);
    h.tracker.onTabUpdated(TAB, { url: 'https://example.com/' }, { id: TAB, url: 'https://example.com/' });
    expect(h.server).toEqual([{ type: 'work.lost', job_id: 'job-1', batch_id: null, reason: 'tab_navigated_away' }]);
  });

  it('reloads a Flow tab without a content script and re-delivers once it has loaded', async () => {
    // The tab was open before the extension loaded: it has no content script yet.
    const h = harness({ failSends: 1 });
    await h.tracker.assign(assign);
    expect(h.delivered).toEqual([]);
    expect(h.reloads).toEqual([TAB]);
    expect(h.badges.at(-1)).toBe('OPEN: Reloading the Flow tab so Scenewright can reach it');
    expect(h.tracker.tabId).toBeNull();
    // The heartbeat keeps the unit while the tab reloads.
    expect(h.tracker.heartbeat()).not.toBeNull();

    // The reload finishes: the work is handed over, and nothing is reported lost.
    h.tracker.onTabUpdated(TAB, { status: 'complete' }, { id: TAB, url: PROJECT });
    await settle();
    expect(h.delivered).toEqual([{ tabId: TAB, request: { kind: 'run', message: assign } }]);
    expect(lost(h.server)).toEqual([]);
    expect(h.badges.at(-1)).toMatch(/^RUN/);
  });

  it('reloads a tab only once right away for the same work; the watchdog takes it from there', async () => {
    const h = harness({ failSends: 2 });
    await h.tracker.assign(assign);
    h.tracker.onTabUpdated(TAB, { status: 'complete' }, { id: TAB, url: PROJECT });
    await settle();
    expect(h.reloads).toEqual([TAB]);
    expect(h.delivered).toEqual([]);
    expect(h.badges.at(-1)).toBe('OPEN: Reload the Flow tab so Scenewright can reach it');
    expect(h.tracker.heartbeat()).not.toBeNull();
  });

  it('recovers work no tab takes without anyone: reloads the tab twice more, then opens a fresh project tab', async () => {
    // The stale tab never gets a content script: both hand-overs to it fail.
    const h = harness({ failSends: 2 });
    await h.tracker.assign(assign);
    h.tracker.onTabUpdated(TAB, { status: 'complete' }, { id: TAB, url: PROJECT });
    await settle();
    expect(h.reloads).toEqual([TAB]); // the first reload, as before

    h.advance(STUCK_MS - 1);
    await h.tracker.tick();
    expect(h.reloads).toEqual([TAB]); // not stuck long enough yet

    h.advance(1);
    await h.tracker.tick();
    h.advance(STUCK_MS);
    await h.tracker.tick();
    expect(h.reloads).toEqual([TAB, TAB, TAB]);
    expect(h.opened).toEqual([]);

    h.advance(STUCK_MS);
    await h.tracker.tick();
    expect(h.opened).toEqual([PROJECT]);
    expect(h.badges.at(-1)).toBe('OPEN: Opening a fresh Flow tab for the project');
    // Nothing goes to the stale tab while the fresh one loads; once its script is up, it takes the work.
    h.tracker.onTabUpdated(TAB, { status: 'complete' }, { id: TAB, url: PROJECT });
    await settle();
    expect(h.delivered).toEqual([]);
    h.tracker.onContentReady(HOME_TAB, 'doc-1');
    await settle();
    expect(h.delivered).toEqual([{ tabId: HOME_TAB, request: { kind: 'run', message: assign } }]);
    expect(h.badges.at(-1)).toMatch(/^RUN/);
    expect(lost(h.server)).toEqual([]);
    // Each step told the server why, so a stall is never silent.
    expect(waits(h.server)).toEqual([
      'tab 7 has no Scenewright content script; reloading it once',
      'tab 7 still has no Scenewright content script after a reload; the watchdog takes over',
      'no tab took the work for 45 s; reloading tab 7 (recovery 1)',
      'no tab took the work for 45 s; reloading tab 7 (recovery 2)',
      `no tab took the work after 2 reloads; opening a fresh tab for ${PROJECT}`,
    ]);
  });

  it('hands the work over when the tab finishes loading during an attempt that saw it still loading', async () => {
    // Flow is a single-page app: leaving a detail page makes Chrome report the tab loading, then complete.
    const h = harness({ tab: { id: TAB, status: 'loading', url: `${PROJECT}/` } });
    const attempt = h.tracker.assign(download);
    // The complete event lands while that attempt is still running.
    h.setTab({ id: TAB, status: 'complete', url: `${PROJECT}/` });
    h.tracker.onTabUpdated(TAB, { status: 'complete' }, { id: TAB, url: PROJECT });
    await attempt;
    await settle();
    expect(h.delivered).toEqual([{ tabId: TAB, request: { kind: 'run', message: download } }]);
    expect(h.badges.at(-1)).toMatch(/^RUN/);
  });

  it('recovers a batch download no tab took, like any other work', async () => {
    const h = harness({ tab: { id: TAB, status: 'loading', url: `${PROJECT}/` } });
    await h.tracker.assign(download);
    expect(h.delivered).toEqual([]);
    expect(waits(h.server)).toEqual(['tab 7 is loading, not complete; waiting for it to finish loading']);
    h.advance(STUCK_MS);
    await h.tracker.tick();
    expect(h.reloads).toEqual([TAB]);
    h.setTab({ id: TAB, status: 'complete', url: `${PROJECT}/` });
    h.tracker.onContentReady(TAB, 'doc-1');
    await settle();
    expect(h.delivered).toEqual([{ tabId: TAB, request: { kind: 'run', message: download } }]);
  });

  it('recovers a hand-over that never answers by reloading the tab', async () => {
    const h = harness({ holdAnswers: true });
    void h.tracker.assign(assign);
    await settle();
    expect(h.delivered).toHaveLength(1);
    h.advance(STUCK_MS);
    await h.tracker.tick();
    expect(h.reloads).toEqual([TAB]);
    expect(h.tracker.tabId).toBeNull();
    // The old document's late answer changes nothing; the reloaded page takes the work.
    h.answer();
    await settle();
    h.tracker.onContentReady(TAB, 'doc-2');
    await settle();
    expect(h.delivered).toHaveLength(2);
  });

  it('leaves work a tab has taken alone', async () => {
    const h = harness();
    await h.tracker.assign(assign);
    h.advance(10 * STUCK_MS);
    await h.tracker.tick();
    expect(h.reloads).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  it('also re-delivers when the reloaded tab announces its content script', async () => {
    const h = harness({ failSends: 1 });
    await h.tracker.assign(assign);
    h.tracker.onContentReady(TAB, 'doc-1');
    await settle();
    expect(h.delivered).toHaveLength(1);
    expect(lost(h.server)).toEqual([]);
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
    expect(lost(h.server)).toEqual([]);
  });

  it('ends the work only on an ending message for it, from the document running it', async () => {
    const h = harness();
    await h.tracker.assign(assign);
    const failed = (jobId: string): ExtensionMessage => ({ type: 'job.failed', job_id: jobId, code: 'TIMEOUT', message: 'x', failure_text: null });
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'job.status', job_id: 'job-1', percent: 10 })).toBe(false); // not an ending message
    expect(h.tracker.endIf(TAB, 'doc-1', failed('job-0'))).toBe(false); // a late result of another unit
    expect(h.tracker.endIf(TAB, 'doc-0', failed('job-1'))).toBe(false); // the same unit, from an older page
    expect(h.tracker.endIf(8, 'doc-1', failed('job-1'))).toBe(false); // from another tab
    expect(h.tracker.heartbeat()).not.toBeNull();
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'job.submitted', job_id: 'job-1', accepted: true })).toBe(false);
    expect(h.tracker.endIf(TAB, 'doc-1', failed('job-1'))).toBe(true);
    expect(h.tracker.heartbeat()).toBeNull();
  });

  it('keeps a batch running through its per-job downloads until batch.done', async () => {
    const h = harness();
    await h.tracker.assign(download);
    const media: ObservedMedia = {
      media_id: '00000000-0000-4000-8000-000000000001',
      title: null,
      prompt: null,
      ingredient_count: null,
      width: 768,
      height: 1376,
      status: 'ready',
      failure_text: null,
    };
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'job.downloaded', job_id: 'job-1', media, file_path: '/tmp/x.png' })).toBe(false);
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'batch.done', batch_id: 'other' })).toBe(false);
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'batch.done', batch_id: 'batch-1' })).toBe(true);
  });

  it('runs a collect pass through its per-job downloads until its own collect.done, and heartbeats for it', async () => {
    const h = harness();
    const collect = (id: string): RunnableMessage => ({
      type: 'jobs.collect',
      collect: { collect_id: id, flow_project_url: PROJECT, ui_language: 'en', budget_s: 120, items: [{ job_id: 'job-1', kind: 'image', prompt: 'A fox', characters: [], known_media_ids: [] }], skip_ids: [] },
    });
    await h.tracker.assign(collect('c-1'));
    expect(h.delivered[0]).toMatchObject({ tabId: TAB, request: { kind: 'run', message: { type: 'jobs.collect' } } });
    expect(h.tracker.heartbeat()).toEqual({ type: 'heartbeat', job_id: null, batch_id: null, collect_id: 'c-1' });
    expect(h.tracker.runs(TAB, 'doc-1', { job_id: null, batch_id: null, collect_id: 'c-1' })).toBe(true);
    const media: ObservedMedia = { media_id: '00000000-0000-4000-8000-000000000001', title: null, prompt: 'A fox', ingredient_count: 0, width: 768, height: 1376, status: 'ready', failure_text: null };
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'job.downloaded', job_id: 'job-1', media, file_path: '/tmp/x.png' })).toBe(false);
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'job.failed', job_id: 'job-1', code: 'FLOW_REJECTED', message: 'x', failure_text: null })).toBe(false);

    // A later pass replaces it: a late collect.done of the earlier one does not end the new one.
    await h.tracker.assign(collect('c-2'));
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'collect.done', collect_id: 'c-1', matched_ids: [], unmatched_ids: [] })).toBe(false);
    expect(h.tracker.endIf(TAB, 'doc-2', { type: 'collect.done', collect_id: 'c-2', matched_ids: [], unmatched_ids: [] })).toBe(false);
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'collect.done', collect_id: 'c-2', matched_ids: [], unmatched_ids: [] })).toBe(true);
    expect(h.tracker.heartbeat()).toBeNull();
  });

  it('reports a lost collect pass by its collect id, and an abort for it forgets it', async () => {
    const h = harness();
    await h.tracker.assign({
      type: 'jobs.collect',
      collect: { collect_id: 'c-1', flow_project_url: PROJECT, ui_language: 'en', budget_s: 120, items: [{ job_id: 'job-1', kind: 'image', prompt: 'A fox', characters: [], known_media_ids: [] }], skip_ids: [] },
    });
    h.tracker.onTabRemoved(TAB);
    expect(h.server).toEqual([{ type: 'work.lost', job_id: null, batch_id: null, collect_id: 'c-1', reason: 'tab_closed' }]);
    await h.tracker.assign({
      type: 'jobs.collect',
      collect: { collect_id: 'c-2', flow_project_url: PROJECT, ui_language: 'en', budget_s: 120, items: [{ job_id: 'job-1', kind: 'image', prompt: 'A fox', characters: [], known_media_ids: [] }], skip_ids: [] },
    });
    expect(h.tracker.clearIf({ job_id: null, batch_id: null, collect_id: 'c-1' })).toBe(false);
    expect(h.tracker.clearIf({ job_id: null, batch_id: null, collect_id: 'c-2' })).toBe(true);
  });

  it('ends a hand-off job once Flow took its submit, and a normal job only at its result', async () => {
    const h = harness();
    await h.tracker.assign({ type: 'job.assign', job: { ...assign.job, handoff: true } });
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'job.submitted', job_id: 'job-1', accepted: true })).toBe(true);
    await h.tracker.assign(assign);
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'job.submitted', job_id: 'job-1', accepted: true })).toBe(false);
    expect(h.tracker.endIf(TAB, 'doc-1', { type: 'job.submitted', job_id: 'job-1', accepted: false })).toBe(true);
  });

  it('forgets only the named unit', async () => {
    const h = harness();
    await h.tracker.assign(assign);
    expect(h.tracker.clearIf({ job_id: 'other', batch_id: null })).toBe(false);
    expect(h.tracker.clearIf({ job_id: 'job-1', batch_id: null })).toBe(true);
    expect(h.tracker.heartbeat()).toBeNull();
    h.tracker.onTabRemoved(TAB);
    expect(lost(h.server)).toEqual([]);
  });
});
