// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67"}
import { beforeEach, describe, expect, it } from 'vitest';
import type { ClickJobSpec, CollectItem, CollectSpec } from '@scenewright/shared';
import { runClickJob } from '../src/content/click-driver.js';
import { collectJobs } from '../src/content/collect-driver.js';
import { Aborted, type DownloadResult } from '../src/content/driver-host.js';
import { FlowPage } from '../src/flow/flow-page.js';
import { labelsFor } from '../src/flow/labels.js';
import { FakeFlow, PROJECT_URL, TestHost, installLayout, newId, type Media } from './fake-flow.js';

const OLD: Media = { id: newId(), prompt: 'An old harbor picture', title: 'Old harbor', width: 768, height: 1376, ingredients: 0 };

let flow: FakeFlow;
let host: TestHost;
let page: FlowPage;

beforeEach(() => {
  installLayout();
  flow = new FakeFlow(document, [OLD]);
  flow.behaviour.renderingTiles = true;
  host = new TestHost(flow);
  page = new FlowPage(document, labelsFor('en'), host.clock);
});

function spec(jobId: string, prompt: string): ClickJobSpec {
  return {
    job_id: jobId,
    kind: 'image',
    flow_project_url: PROJECT_URL,
    ui_language: 'en',
    prompt,
    aspect: '9:16',
    model_label: 'Nano Banana 2.1',
    ingredients: [],
    source: null,
    video: null,
    upload: null,
    handoff: true,
    timeout_s: 300,
  };
}

/** Submit each prompt as a hand-off job; returns what a collect pass needs about each. */
async function handOff(prompts: string[]): Promise<CollectItem[]> {
  const items: CollectItem[] = [];
  for (const [i, prompt] of prompts.entries()) {
    const job = spec(`job-${i + 1}`, prompt);
    await runClickJob(page, host, job);
    const intent = host.of('job.submit_intent').find((m) => m.job_id === job.job_id)!;
    items.push({ job_id: job.job_id, kind: job.kind, prompt, characters: [], known_media_ids: intent.known_media_ids });
  }
  return items;
}

function pass(items: CollectItem[], over: Partial<CollectSpec> = {}): CollectSpec {
  return { collect_id: `c-${newId()}`, flow_project_url: PROJECT_URL, ui_language: 'en', budget_s: 120, items, skip_ids: [], ...over };
}

const byPrompt = (prompt: string) => flow.media.find((m) => m.prompt === prompt)!;

describe('hand-off', () => {
  it('stops once Flow took the submit: no result is opened or downloaded', async () => {
    await runClickJob(page, host, spec('job-1', 'Pip waves from the pier'));
    expect(host.events).toEqual(['submit_intent', 'real-click', 'job.submitted']);
    expect(host.of('job.submitted')[0]).toMatchObject({ accepted: true });
    expect(flow.opened).toEqual([]);
    expect(flow.downloads).toEqual([]);
    expect(location.pathname).not.toContain('/edit/');
  });
});

describe('collect pass', () => {
  it('gives each job its own result when they finish 3-1-2, never opening a tile still rendering', async () => {
    flow.behaviour.delays = [60_000, 120_000, 10_000];
    const prompts = ['Pip waves from the pier', 'Mira steers through the storm', 'Gulls circle the lighthouse'];
    let waiting = await handOff(prompts);
    expect(flow.media.filter((m) => m.rendering !== undefined)).toHaveLength(3);

    const collectNow = async () => {
      host.sent.length = 0;
      await collectJobs(page, host, pass(waiting));
      const found = host.of('job.downloaded').map((m) => m.job_id);
      waiting = waiting.filter((item) => !found.includes(item.job_id));
      return host;
    };

    flow.tick(15_000); // only the third is done
    await collectNow();
    expect(host.of('job.downloaded').map((m) => [m.job_id, m.media.prompt])).toEqual([['job-3', prompts[2]]]);
    expect(flow.opened).toEqual([byPrompt(prompts[2]!).id]);
    expect(host.of('collect.done')[0]).toMatchObject({ matched_ids: [byPrompt(prompts[2]!).id], unmatched_ids: [], complete: true });
    // Every message of the pass names it, so a stale pass cannot speak for a newer one.
    expect([...host.of('job.downloaded'), ...host.of('job.status')].every((m) => m.collect_id === host.of('collect.done')[0]!.collect_id)).toBe(true);
    // The pass shows it is alive for the jobs still rendering.
    expect(host.of('job.status').map((m) => m.job_id).sort()).toEqual(['job-1', 'job-2']);

    flow.tick(60_000); // the first is done too
    await collectNow();
    expect(host.of('job.downloaded').map((m) => [m.job_id, m.media.prompt])).toEqual([['job-1', prompts[0]]]);

    flow.tick(60_000);
    await collectNow();
    expect(host.of('job.downloaded').map((m) => [m.job_id, m.media.prompt])).toEqual([['job-2', prompts[1]]]);
    for (const prompt of prompts) expect(flow.downloads).toContain(byPrompt(prompt).id);
    expect(flow.downloads).toHaveLength(3);
    expect(flow.opened).not.toContain(OLD.id);
  });

  it('reports a result that belongs to no job as unmatched, and a later pass skips it', async () => {
    const waiting = await handOff(['Pip waves from the pier']);
    const stranger = flow.add({ prompt: 'Somebody else made this', title: 'Stranger', width: 768, height: 1376, ingredients: 0 });
    await collectJobs(page, host, pass(waiting));
    expect(host.of('collect.done')[0]).toMatchObject({ matched_ids: [], unmatched_ids: [stranger.id] });
    expect(host.of('job.downloaded')).toHaveLength(0);

    flow.opened.length = 0;
    host.sent.length = 0;
    flow.tick(60_000);
    await collectJobs(page, host, pass(waiting, { skip_ids: [stranger.id] }));
    expect(flow.opened).not.toContain(stranger.id);
    expect(host.of('job.downloaded').map((m) => m.job_id)).toEqual(['job-1']);
  });

  it('never takes an older result with the same prompt, from before the submit', async () => {
    const waiting = await handOff([OLD.prompt]);
    flow.tick(60_000);
    await collectJobs(page, host, pass(waiting));
    expect(host.of('job.downloaded')[0]!.media.media_id).not.toBe(OLD.id);
    expect(flow.opened).not.toContain(OLD.id);
  });

  it('gives a failure to the job whose result tile shows it, and none to a failed result of no job', async () => {
    flow.behaviour.failPrompts = { 'Mira steers through the storm': 'This generation might violate our policies' };
    const waiting = await handOff(['Pip waves from the pier', 'Mira steers through the storm']);
    flow.tick(60_000);
    const foreign = flow.add({ prompt: 'A stranger', title: 'X', width: 768, height: 1376, ingredients: 0, failed: 'Failed to generate' });
    await collectJobs(page, host, pass(waiting));
    expect(host.of('job.failed')).toEqual([
      expect.objectContaining({ job_id: 'job-2', code: 'FLOW_REJECTED', failure_text: 'This generation might violate our policies' }),
    ]);
    expect(host.of('job.downloaded').map((m) => m.job_id)).toEqual(['job-1']);
    expect(host.of('collect.done')[0]!.unmatched_ids).toEqual([foreign.id]);
  });

  it('ends with collect.done when its time budget runs out', async () => {
    const waiting = await handOff(['Pip waves from the pier', 'Mira steers through the storm']);
    flow.tick(60_000);
    await collectJobs(page, host, pass(waiting, { budget_s: 1 }));
    expect(host.of('job.downloaded')).toHaveLength(1);
    expect(host.of('collect.done')).toEqual([expect.objectContaining({ complete: false })]);
  });

  it('reports an incomplete pass with its error when it cannot look', async () => {
    const waiting = await handOff(['Pip waves from the pier']);
    history.replaceState({}, '', '/project/00000000-0000-4000-8000-000000000000');
    await collectJobs(page, host, pass(waiting));
    expect(host.of('collect.done')).toEqual([expect.objectContaining({ complete: false })]);
    expect(host.of('collect.done')[0]!.error).toContain('Open');
  });

  it('stops at an abort: no further download, and no collect.done', async () => {
    const waiting = await handOff(['Pip waves from the pier', 'Mira steers through the storm']);
    flow.tick(60_000);
    host.download = (): Promise<DownloadResult> => {
      host.aborted = true;
      return Promise.reject(new Aborted('aborted by the server'));
    };
    await collectJobs(page, host, pass(waiting));
    expect(flow.downloads).toHaveLength(0);
    expect(host.of('job.downloaded')).toHaveLength(0);
    expect(host.of('collect.done')).toHaveLength(0);
  });

  it('stops and reports a Flow warning, without collect.done', async () => {
    const waiting = await handOff(['Pip waves from the pier']);
    flow.tick(60_000);
    flow.$('#notice').textContent = 'We noticed unusual activity';
    await collectJobs(page, host, pass(waiting));
    expect(host.of('warning')).toHaveLength(1);
    expect(host.of('collect.done')).toHaveLength(0);
    expect(flow.opened).toEqual([]);
  });
});

describe('collect pass with the tile kept at submit (Flow grid tiles)', () => {
  beforeEach(() => {
    flow.behaviour.tileLayout = true;
    flow.redrawGrid();
  });

  it('takes each result from the tile its submit made, even when one prompt contains another and they finish 3-1-2', async () => {
    flow.behaviour.delays = [60_000, 120_000, 10_000];
    // A detail-page match by containment could take "a cat on a mat" for "a cat"; the kept tile cannot.
    const prompts = ['a cat', 'a cat on a mat', 'a dog barks at the cat'];
    let waiting = await handOff(prompts);
    const collectNow = async () => {
      host.sent.length = 0;
      flow.opened.length = 0;
      await collectJobs(page, host, pass(waiting));
      const found = host.of('job.downloaded').map((m) => m.job_id);
      waiting = waiting.filter((item) => !found.includes(item.job_id));
    };

    flow.tick(15_000);
    await collectNow();
    expect(host.of('job.downloaded').map((m) => [m.job_id, m.media.media_id])).toEqual([['job-3', byPrompt(prompts[2]!).id]]);
    expect(flow.opened).toEqual([byPrompt(prompts[2]!).id]);
    // The tiles still rendering report their progress.
    expect(host.of('job.status').map((m) => [m.job_id, m.percent])).toEqual([
      ['job-1', 37],
      ['job-2', 37],
    ]);

    flow.tick(60_000);
    await collectNow();
    expect(host.of('job.downloaded').map((m) => [m.job_id, m.media.media_id])).toEqual([['job-1', byPrompt(prompts[0]!).id]]);
    expect(flow.opened).toEqual([byPrompt(prompts[0]!).id]);

    flow.tick(60_000);
    await collectNow();
    expect(host.of('job.downloaded').map((m) => [m.job_id, m.media.media_id])).toEqual([['job-2', byPrompt(prompts[1]!).id]]);
    expect(host.of('collect.done')[0]).toMatchObject({ unmatched_ids: [], complete: true });
  });

  it('finds a kept tile again by its prompt label after the grid was drawn anew', async () => {
    const waiting = await handOff(['Pip waves from the pier', 'Mira steers through the storm']);
    flow.redrawGrid(); // new elements: the ones kept at submit are gone
    await collectJobs(page, host, pass(waiting));
    expect(host.of('job.downloaded')).toHaveLength(0);
    flow.tick(60_000);
    await collectJobs(page, host, pass(waiting));
    expect(host.of('job.downloaded').map((m) => [m.job_id, m.media.prompt])).toEqual([
      ['job-1', 'Pip waves from the pier'],
      ['job-2', 'Mira steers through the storm'],
    ]);
    expect(flow.opened.sort()).toEqual(['Pip waves from the pier', 'Mira steers through the storm'].map((p) => byPrompt(p).id).sort());
  });

  it('reports a failure shown on the kept tile for its own job, without opening it', async () => {
    flow.behaviour.failPrompts = { 'Mira steers through the storm': 'This generation might violate our policies' };
    const waiting = await handOff(['Pip waves from the pier', 'Mira steers through the storm']);
    flow.tick(60_000);
    await collectJobs(page, host, pass(waiting));
    expect(host.of('job.failed')).toEqual([expect.objectContaining({ job_id: 'job-2', failure_text: expect.stringContaining('This generation might violate our policies') as unknown })]);
    expect(host.of('job.downloaded').map((m) => m.job_id)).toEqual(['job-1']);
    expect(flow.opened).toEqual([byPrompt('Pip waves from the pier').id]);
  });

  it("reports Flow's error tile as its job's failure even when its text names no failure word", async () => {
    flow.behaviour.failPrompts = { 'Mira steers through the storm': 'Something went wrong. Try again' };
    flow.behaviour.errorTilePrompts = ['Mira steers through the storm'];
    const waiting = await handOff(['Pip waves from the pier', 'Mira steers through the storm']);
    flow.tick(60_000);
    await collectJobs(page, host, pass(waiting));
    expect(host.of('job.failed')).toEqual([expect.objectContaining({ job_id: 'job-2', failure_text: expect.stringContaining('Something went wrong') as unknown })]);
    expect(host.of('job.downloaded').map((m) => m.job_id)).toEqual(['job-1']);
  });
});

describe('video tiles that share a title (seen 09/12)', () => {
  const PROMPT = 'Pip and Mira float a paper boat';
  const video = (n: number) => ({ prompt: PROMPT, title: 'Pip and Mira float…', width: 720, height: 1280, ingredients: 0, n });

  beforeEach(() => {
    flow.behaviour.tileLayout = true;
    flow.behaviour.videoTiles = true;
    flow.redrawGrid();
  });

  it('gives a regenerated scene its own video, never the older one of the same prompt that another job has', async () => {
    const older = flow.add(video(1)); // an earlier job's result
    const known = page.resultIds(); // what the new job saw at its submit
    const newer = flow.add(video(2)); // its own result: same prompt, same title, on top
    const item: CollectItem = { job_id: 'job-9', kind: 'image', prompt: PROMPT, characters: [], known_media_ids: known };
    await collectJobs(page, host, pass([item], { skip_ids: [older.id] }));
    expect(host.of('job.downloaded').map((m) => [m.job_id, m.media.media_id])).toEqual([['job-9', newer.id]]);
  });

  it('leaves a failed tile of the same title alone and still finds the job its video', async () => {
    const failed = flow.add({ ...video(1), failed: 'Something went wrong', errorTile: true });
    const known = page.resultIds();
    const newer = flow.add(video(2));
    const item: CollectItem = { job_id: 'job-9', kind: 'image', prompt: PROMPT, characters: [], known_media_ids: known };
    await collectJobs(page, host, pass([item]));
    expect(host.of('job.downloaded').map((m) => m.media.media_id)).toEqual([newer.id]);
    expect(host.of('collect.done')[0]).toMatchObject({ complete: true, error: null });
    expect(flow.opened).not.toContain(failed.id);
  });
});

describe('"unusual activity" on a result tile (seen 08/12)', () => {
  const NOTICE = 'We noticed some unusual activity. Note that browser extensions that modify the page may cause issues.';

  it('is the failure of that tile\'s job, not a warning for the page; the pass goes on', async () => {
    flow.behaviour.tileLayout = true;
    flow.redrawGrid();
    flow.behaviour.failPrompts = { 'Mira steers through the storm': NOTICE };
    const waiting = await handOff(['Pip waves from the pier', 'Mira steers through the storm']);
    flow.tick(60_000);
    expect(page.restriction()).toBeNull();
    await collectJobs(page, host, pass(waiting));
    expect(host.of('warning')).toHaveLength(0);
    expect(host.of('job.failed')).toEqual([expect.objectContaining({ job_id: 'job-2', failure_text: expect.stringContaining(NOTICE) as unknown })]);
    expect(host.of('job.downloaded').map((m) => m.job_id)).toEqual(['job-1']);
  });

  it('is still a warning for the page when shown outside the tiles', () => {
    flow.behaviour.tileLayout = true;
    flow.redrawGrid();
    flow.$('#notice').textContent = NOTICE;
    expect(page.restriction()).toMatchObject({ kind: 'unusual_activity' });
  });
});
