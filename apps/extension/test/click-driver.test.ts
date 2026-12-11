// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67"}
import { beforeEach, describe, expect, it } from 'vitest';
import type { ClickJobSpec } from '@scenewright/shared';
import { reconcileClickJob, runClickJob } from '../src/content/click-driver.js';
import { FlowPage } from '../src/flow/flow-page.js';
import { labelsFor } from '../src/flow/labels.js';
import { FakeFlow, PROJECT_ID, PROJECT_URL, TestHost, installLayout, newId, type Media } from './fake-flow.js';

const PIP: Media = { id: newId(), prompt: 'A fox in a yellow raincoat', title: 'Fox wearing yellow raincoat standing', width: 768, height: 1376, ingredients: 0 };
const MIRA: Media = { id: newId(), prompt: 'An otter captain', title: 'Otter wearing jacket and cap', width: 768, height: 1376, ingredients: 0 };

let flow: FakeFlow;
let host: TestHost;
let page: FlowPage;

beforeEach(() => {
  installLayout();
  flow = new FakeFlow(document, [PIP, MIRA]);
  host = new TestHost(flow);
  page = new FlowPage(document, labelsFor('en'), host.clock);
});

function spec(over: Partial<ClickJobSpec> = {}): ClickJobSpec {
  return {
    job_id: 'job-1',
    kind: 'image',
    flow_project_url: PROJECT_URL,
    ui_language: 'en',
    prompt: 'Pip and Mira shake hands on the pier',
    aspect: '9:16',
    model_label: 'Nano Banana 2.1',
    ingredients: [
      { name: 'Pip', title: PIP.title, media_id: PIP.id },
      { name: 'Captain Mira', title: MIRA.title, media_id: MIRA.id },
    ],
    source: null,
    video: null,
    upload: null,
    timeout_s: 300,
    ...over,
  };
}

describe('click driver', () => {
  it('picks the wanted model when Flow offers it, else its fallback, and names the one used', async () => {
    await runClickJob(page, host, spec({ model_label: 'Nano Banana 3', model_fallbacks: ['Nano Banana 2.1'] }));
    expect(host.of('job.submit_intent')[0]).toMatchObject({ model_label: 'Nano Banana 3' });

    // Flow drops the model (as it dropped Nano Banana Pro, 10/12): the fallback runs instead.
    flow = new FakeFlow(document, [PIP, MIRA]);
    host = new TestHost(flow);
    page = new FlowPage(document, labelsFor('en'), host.clock);
    [...flow.$('#models').querySelectorAll('button')].find((b) => b.textContent === 'Nano Banana 3')!.remove();
    await runClickJob(page, host, spec({ model_label: 'Nano Banana 3', model_fallbacks: ['Nano Banana 2.1'] }));
    expect(host.of('job.failed')).toEqual([]);
    expect(host.of('job.submit_intent')[0]).toMatchObject({ model_label: 'Nano Banana 2.1' });
  });

  it('waits for the edit page to draw its prompt box before preparing an image edit', async () => {
    flow.behaviour.detailComposerLateMs = 3000;
    await runClickJob(
      page,
      host,
      spec({ kind: 'edit_image', prompt: 'Move the camera to the side of the dock', ingredients: [], source: { name: 'scene 1', title: PIP.title, media_id: PIP.id } }),
    );
    expect(host.of('job.failed')).toEqual([]);
    expect(host.events).toContain('submit_intent');
    expect(flow.submissions[0]?.prompt).toBe('Move the camera to the side of the dock');
  });

  it('presses Edit on a detail page that shows no prompt box, then edits the image', async () => {
    flow.behaviour.detailEditButton = true;
    await runClickJob(
      page,
      host,
      spec({ kind: 'edit_image', prompt: 'Move the camera to the side of the dock', ingredients: [], source: { name: 'scene 1', title: PIP.title, media_id: PIP.id } }),
    );
    expect(host.of('job.failed')).toEqual([]);
    expect(flow.log).toContain('detail-edit');
    expect(flow.submissions[0]?.prompt).toBe('Move the camera to the side of the dock');
    // Flow closes the edit box instead of clearing it: that is an accepted submit, and the result is taken.
    expect(host.of('job.submitted')[0]).toMatchObject({ accepted: true });
    expect(host.of('job.downloaded')).toHaveLength(1);
  });

  it('closes an asset picker a stopped run left open, whose Characters tab is not the sidebar (seen 11/12)', async () => {
    const all = document.createElement('button');
    all.setAttribute('aria-label', 'dashboard All media');
    let pressed = 0;
    all.addEventListener('click', () => (pressed += 1));
    document.body.prepend(all);
    // The run was cancelled while typing a mention: a draft ending in "@", the picker open on Characters.
    flow.$('#box').textContent = 'Medium two-shot of @';
    flow.$('#box').dispatchEvent(new Event('input'));
    flow.$('#tab-chars').click();
    expect(flow.$('#picker').hidden).toBe(false);

    await runClickJob(page, host, spec());
    expect(host.of('job.failed')).toEqual([]);
    expect(pressed).toBe(0);
    expect(flow.submissions[0]?.prompt).toBe('Pip and Mira shake hands on the pier');
  });

  it('fails before any submit when neither the model nor a fallback is offered', async () => {
    await runClickJob(page, host, spec({ model_label: 'Nano Banana Pro' }));
    expect(host.of('job.failed')[0]).toMatchObject({ code: 'PREPARE_FAILED', message: 'Model "Nano Banana Pro" not offered' });
    expect(host.events).not.toContain('submit_intent');
  });

  it('turns Flow Agent off, prepares the composer, records the intent, clicks once and downloads the new top card', async () => {
    flow.$('#agent-toggle').click(); // the agent panel was left open
    flow.log.length = 0;
    await runClickJob(page, host, spec());

    expect(flow.log.indexOf('agent-close')).toBe(0); // before touching settings
    expect(flow.submissions).toHaveLength(1);
    expect(flow.submissions[0]).toMatchObject({
      prompt: 'Pip and Mira shake hands on the pier',
      settings: { mode: 'image Image', aspect: 'crop_9_16 9:16', n: 'x1' },
      attached: [`ingredient:${PIP.title}`, `ingredient:${MIRA.title}`],
    });
    expect(host.events.filter((e) => e !== 'job.status')).toEqual(['submit_intent', 'real-click', 'job.submitted', 'job.downloaded']);
    expect(host.of('job.submit_intent')[0]).toMatchObject({ known_media_ids: [PIP.id, MIRA.id], visible_cost: null, model_label: 'Nano Banana 2.1' });
    expect(host.of('job.submitted')[0]?.accepted).toBe(true);
    const done = host.of('job.downloaded')[0]!;
    const created = flow.media[0]!;
    expect(done.media).toEqual({
      media_id: created.id,
      title: created.title,
      prompt: 'Pip and Mira shake hands on the pier',
      ingredient_count: 2,
      width: 768,
      height: 1376,
      status: 'ready',
      failure_text: null,
    });
    expect(done.file_path).toBe(`/Users/me/Downloads/${created.id}.png`);
    expect(flow.downloads).toEqual([created.id]);
    expect(host.downloadKinds).toEqual(['image']);
  });

  it('looks for an image under the All tab when the picker reopens on Characters after a mention', async () => {
    flow.characters = ['Mai'];
    await page.attachIngredient('Mai', true); // leaves the picker on its Characters tab
    await page.attachIngredient(PIP.title);
    expect(flow.attached).toEqual(['ingredient:Mai Character', `ingredient:${PIP.title}`]);
  });

  it('picks the image when a video result carries the same title (seen 10/12)', async () => {
    flow.behaviour.pickerKinds = true;
    flow.add({ prompt: 'a chained clip', title: PIP.title, width: 720, height: 1280, ingredients: 0, video: true });
    await page.attachIngredient(PIP.title);
    expect(flow.attached).toEqual([`ingredient:${PIP.title} Image`]);
  });

  it('still refuses two images with one title, and names them', async () => {
    flow.behaviour.pickerKinds = true;
    flow.add({ prompt: 'another still', title: PIP.title, width: 768, height: 1376, ingredients: 0 });
    await expect(page.attachIngredient(PIP.title)).rejects.toThrow(`expected 1 match, found 2 ("${PIP.title} Image", "${PIP.title} Image")`);
  });

  it('closes the Agent side panel a new project opens with, then turns the Agent off before generating', async () => {
    flow.openAgentSidePanel();
    flow.log.length = 0;
    await runClickJob(page, host, spec());

    expect(flow.log.slice(0, 2)).toEqual(['agent-side-close', 'agent-close']);
    expect(flow.submissions).toHaveLength(1);
    expect(host.of('job.downloaded')).toHaveLength(1);
  });

  it('never clicks when the server refuses the submit intent', async () => {
    host.decision = { allowed: false, reason: 'queue is paused' };
    await runClickJob(page, host, spec());
    expect(host.events).toEqual(['submit_intent']);
    expect(flow.submissions).toHaveLength(0);
  });

  it('fails without retrying when the user cancels the debugger bar', async () => {
    host.clickResult = { ok: false, code: 'DEBUGGER_CANCELED', message: 'Cancelled' };
    await runClickJob(page, host, spec());
    expect(host.events).toEqual(['submit_intent', 'real-click', 'job.failed']);
    expect(host.of('job.failed')[0]?.code).toBe('DEBUGGER_CANCELED');
  });

  it('reports a warning and stops when Flow shows unusual activity after the click', async () => {
    flow.behaviour.restrictAfterSubmit = 'We noticed unusual activity from your account';
    await runClickJob(page, host, spec());
    expect(host.of('warning')[0]).toMatchObject({ kind: 'unusual_activity', job_id: 'job-1' });
    expect(host.of('job.downloaded')).toHaveLength(0);
    expect(host.of('job.failed')).toHaveLength(0);
  });

  it('re-checks for a Flow warning after the server approved and never clicks while one shows', async () => {
    host.duringDecision = () => {
      flow.$('#notice').textContent = 'We noticed unusual activity from your account';
    };
    await runClickJob(page, host, spec());
    expect(host.events).toEqual(['submit_intent', 'warning']);
    expect(host.of('warning')[0]).toMatchObject({ kind: 'unusual_activity', job_id: 'job-1' });
  });

  it('reports an upload that fails after its intent as not accepted, never as a preparation failure', async () => {
    const upload = { file_url: 'http://127.0.0.1:8787/jobs/job-1/upload-file', file_name: 'owl.png', mime: 'image/png' };
    await runClickJob(page, host, spec({ kind: 'upload', prompt: '', model_label: null, ingredients: [], upload }));
    expect(host.events).toEqual(['submit_intent', 'job.failed']);
    expect(host.of('job.failed')[0]).toMatchObject({ code: 'NOT_ACCEPTED' });
    expect(host.of('job.failed')[0]?.message).toMatch(/after its intent was recorded/);
  });

  it('refuses to start before submitting when a warning is already visible', async () => {
    flow.$('#notice').textContent = 'Complete the captcha to continue';
    await runClickJob(page, host, spec());
    expect(host.events).toEqual(['warning']);
    expect(host.of('warning')[0]?.kind).toBe('captcha');
  });

  it('reports a failed result card with its text', async () => {
    flow.behaviour.fail = 'This generation might violate our policies';
    await runClickJob(page, host, spec());
    expect(host.of('job.failed')[0]).toMatchObject({ code: 'FLOW_REJECTED', failure_text: 'This generation might violate our policies' });
  });

  it('fails the job when a reference title is missing from the project', async () => {
    await runClickJob(page, host, spec({ ingredients: [{ name: 'Ghost', title: 'Nobody here', media_id: null }] }));
    expect(host.of('job.failed')[0]).toMatchObject({ code: 'ASSET_NOT_FOUND' });
    expect(host.events).not.toContain('submit_intent');
  });

  it('sets up an Omni first+last frame video', async () => {
    await runClickJob(
      page,
      host,
      spec({
        kind: 'i2v',
        model_label: 'Omni 1.2 Flash',
        ingredients: [],
        video: {
          mode: 'first_last',
          duration_s: 8,
          resolution: '720p',
          start: { name: 'scene 1', title: PIP.title, media_id: PIP.id },
          end: { name: 'scene 2', title: MIRA.title, media_id: MIRA.id },
        },
      }),
    );
    expect(flow.submissions[0]).toMatchObject({
      settings: { mode: 'videocam Video', sub: 'crop_free Frames', aspect: 'crop_9_16 9:16', res: '720p', n: 'x1' },
      attached: [`start:${PIP.title}`, `end:${MIRA.title}`],
      length: '8',
      model: 'Omni 1.2 Flash',
    });
    expect(host.of('job.downloaded')).toHaveLength(1);
  });

  const firstFrame = (start: { title: string; media_id: string }) =>
    spec({
      kind: 'i2v',
      prompt: 'Hoa points at the lake',
      model_label: 'Omni 1.2 Flash',
      ingredients: [],
      video: { mode: 'first_frame', duration_s: 8, resolution: '720p', start: { name: 'scene 1', ...start }, end: null },
    });

  /** Scene 2's image is an edit of scene 1's: Flow shows them as one stack, under the source's title, as the edit. */
  function editStack(): { source: Media; edit: Media } {
    flow = new FakeFlow(document, [{ ...PIP, title: 'Hoa and Hung sitting together' }, MIRA]);
    host = new TestHost(flow);
    page = new FlowPage(document, labelsFor('en'), host.clock);
    flow.behaviour.tileLayout = true;
    flow.behaviour.stacks = true;
    const source = flow.media[0]!;
    const edit = flow.add({ prompt: 'Transform this image', title: source.title, width: 768, height: 1376, ingredients: 0 });
    source.under = edit.id;
    flow.redrawGrid();
    return { source, edit };
  }

  it('selects an edited-away start frame in its stack\'s History, then picks it by title', async () => {
    const { source, edit } = editStack();
    expect(document.querySelector(`[data-media-id="${source.id}"]`)).toBeNull();
    await runClickJob(page, host, firstFrame({ title: source.title, media_id: source.id }));
    expect(host.of('job.failed')).toEqual([]);
    expect(flow.opened).toContain(edit.id);
    expect(flow.log).toContain(`version:${source.id}`);
    expect(flow.framed).toEqual([source.id]); // not the edit, which carries the same title
    expect(flow.submissions[0]?.attached).toEqual([`start:${source.title}`]);
  });

  it('edits a source image again after its first edit hid it in the stack', async () => {
    const { source, edit } = editStack();
    expect(document.querySelector(`[data-media-id="${source.id}"]`)).toBeNull();
    await runClickJob(
      page,
      host,
      spec({ kind: 'edit_image', prompt: 'Keep their positions', ingredients: [], source: { name: 'scene 1', title: source.title, media_id: source.id } }),
    );
    expect(host.of('job.failed')).toEqual([]);
    expect(flow.opened).toContain(edit.id);
    expect(flow.log).toContain(`version:${source.id}`);
    // The edit page is the source's (opened after its version was selected), not the earlier edit's.
    expect(flow.opened.slice(flow.opened.indexOf(edit.id) + 1)).toContain(source.id);
    expect(flow.submissions[0]?.prompt).toBe('Keep their positions');
  });

  /** A redone image keeps its prompt's title: two separate results, one title (seen 11/12). */
  function sameTitles(): { wrong: Media; right: Media } {
    flow = new FakeFlow(document, [{ ...PIP, title: 'Lam Thuy Lake diorama view' }, { ...MIRA, title: 'Lam Thuy Lake diorama view' }]);
    host = new TestHost(flow);
    page = new FlowPage(document, labelsFor('en'), host.clock);
    flow.behaviour.tileLayout = true;
    flow.redrawGrid();
    return { wrong: flow.media[0]!, right: flow.media[1]! };
  }

  it('runs a scene into its CONTINUATION: start and end are two versions of one stack', async () => {
    const { source, edit } = editStack();
    await runClickJob(
      page,
      host,
      spec({
        kind: 'i2v',
        prompt: 'Hoa points at the lake, then they turn to each other',
        model_label: 'Omni 1.2 Flash', // the frames work the same on Veo 3.1 - Lite (seen 11/12)
        ingredients: [],
        video: {
          mode: 'first_last',
          duration_s: 8,
          resolution: '720p',
          start: { name: 'scene 1', title: source.title, media_id: source.id },
          end: { name: 'scene 2', title: edit.title, media_id: edit.id },
        },
      }),
    );
    expect(host.of('job.failed')).toEqual([]);
    // The picker only ever lists the version the stack shows: start first, then the end's version.
    expect(flow.framed).toEqual([source.id, edit.id]);
    expect(flow.log.filter((entry) => entry.startsWith('version:'))).toEqual([`version:${source.id}`, `version:${edit.id}`]);
    expect(flow.submissions[0]?.attached).toEqual([`start:${source.title}`, `end:${edit.title}`]);
  });

  it('attaches a stack-hidden scene image as an ingredient of a reference video', async () => {
    const { source, edit } = editStack();
    await runClickJob(
      page,
      host,
      spec({
        kind: 'r2v',
        prompt: 'Hoa points at the lake',
        model_label: 'Omni 1.2 Flash',
        ingredients: [{ name: 'scene 1', title: source.title, media_id: source.id }],
        video: { mode: 'reference', duration_s: 8, resolution: '720p', start: null, end: null },
      }),
    );
    expect(host.of('job.failed')).toEqual([]);
    expect(flow.log).toContain(`version:${source.id}`);
    expect(flow.ingredientIds).toEqual([source.id]); // not the edit, which the stack showed before
    expect(flow.ingredientIds).not.toContain(edit.id);
  });

  it('picks the frame by its picture when two images share its title', async () => {
    const { right } = sameTitles();
    await runClickJob(page, host, firstFrame({ title: right.title, media_id: right.id }));
    expect(host.of('job.failed')).toEqual([]);
    expect(flow.framed).toEqual([right.id]);
  });

  it('closes the frame picker when a frame cannot be attached, so the next job can start', async () => {
    await runClickJob(page, host, firstFrame({ title: 'Nobody here', media_id: PIP.id })); // on the grid, but no such title
    expect(host.of('job.failed')[0]).toMatchObject({ code: 'ASSET_NOT_FOUND' });
    expect(flow.$('#picker').hidden).toBe(true);
  });

  it('closes a frame picker left open by an earlier run, which ignores an Escape sent to the page', async () => {
    flow.$('[aria-label="crop_free Frames"]').click();
    flow.$('#slot-start').click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(flow.$('#picker').hidden).toBe(false); // as seen live
    await runClickJob(page, host, spec());
    expect(host.of('job.failed')).toEqual([]);
  });

  it('picks a start frame the grid already shows without opening anything', async () => {
    const { edit } = editStack();
    await runClickJob(page, host, firstFrame({ title: edit.title, media_id: edit.id }));
    expect(host.of('job.failed')).toEqual([]);
    expect(flow.opened).not.toContain(edit.id);
    expect(flow.framed).toEqual([edit.id]);
  });

  it('sets up a Veo 3.1 - Lite video, which has no resolution or length control and makes 8 s', async () => {
    const veo = document.createElement('button');
    veo.setAttribute('role', 'menuitem');
    veo.textContent = 'Veo 3.1 - Lite';
    veo.addEventListener('click', () => {
      flow.model = 'Veo 3.1 - Lite';
      flow.$('#family').textContent = 'Veo 3.1 - Lite';
      for (const el of document.querySelectorAll<HTMLElement>('[data-group="res"], [aria-label="Length"]')) el.hidden = true;
      flow.$('#models').hidden = true;
      flow.$('#trigger').textContent = 'Video · 8s crop_9_16 x1';
    });
    flow.$('#models').append(veo);
    const veoSpec = (duration: number) =>
      spec({
        kind: 'i2v',
        model_label: 'Veo 3.1 - Lite',
        ingredients: [],
        video: { mode: 'first_frame', duration_s: duration, resolution: '720p', start: { name: 'scene 1', title: PIP.title, media_id: PIP.id }, end: null },
      });
    await runClickJob(page, host, veoSpec(6));
    expect(host.of('job.failed')[0]!.message).toMatch(/no length control and does not make 6s videos/);
    expect(host.events).not.toContain('submit_intent');
    await runClickJob(page, host, veoSpec(8));
    expect(flow.submissions[0]).toMatchObject({ model: 'Veo 3.1 - Lite', attached: [`start:${PIP.title}`] });
  });

  it('stops a paid job before submitting when Flow says the account is out of credits', async () => {
    flow.$('#settings').insertAdjacentHTML('beforeend', '<span>Generating will use 24 credits</span>');
    flow.$('#notice').textContent = "You're out of Google Flow credits. You can wait until they refresh.";
    await runClickJob(page, host, spec({ kind: 't2v', ingredients: [], video: { mode: 'text', duration_s: 8, resolution: '720p', start: null, end: null }, model_label: 'Omni 1.2 Flash' }));
    expect(host.of('job.failed')[0]).toMatchObject({ code: 'OUT_OF_CREDITS' });
    expect(host.events).not.toContain('submit_intent');
    expect(flow.submissions).toHaveLength(0);
  });

  it('types an @name with no Flow character as a plain word, so no picker opens', async () => {
    await runClickJob(page, host, spec({ prompt: '@Pip waves at @Captain Mira, mail pip@harbor.test' }));
    expect(host.of('job.failed')).toEqual([]);
    expect(flow.submissions[0]?.prompt).toBe('Pip waves at Captain Mira, mail pip@harbor.test');
    expect(flow.attached.filter((a) => a.startsWith('mention:'))).toEqual([]);
  });

  it('wrong project tab: fails before doing anything', async () => {
    await runClickJob(page, host, spec({ flow_project_url: 'https://flow.google.com/project/00000000-0000-4000-8000-000000000000' }));
    expect(host.events).toEqual(['job.failed']);
    expect(host.of('job.failed')[0]?.code).toBe('WRONG_PROJECT');
  });
});

describe('reconcile after a reconnect', () => {
  it('finds the result among new cards by prompt and downloads it without submitting', async () => {
    const known = flow.media.map((m) => m.id);
    flow.add({ prompt: 'Somebody else made this', title: 'Other', width: 768, height: 1376, ingredients: 0 });
    const ours = flow.add({ prompt: 'Pip and Mira shake hands on the pier', title: 'Shake', width: 768, height: 1376, ingredients: 2 });
    await reconcileClickJob(page, host, spec(), known);
    expect(host.events).toEqual(['job.downloaded']);
    expect(host.of('job.downloaded')[0]?.media.media_id).toBe(ours.id);
    expect(flow.submissions).toHaveLength(0);
  });

  it('reports RECONCILE_NOT_FOUND and never submits when nothing matches', async () => {
    await reconcileClickJob(page, host, spec({ timeout_s: 30 }), flow.media.map((m) => m.id));
    expect(host.events.filter((e) => e !== 'job.status')).toEqual(['job.failed']);
    expect(host.of('job.failed')[0]?.code).toBe('RECONCILE_NOT_FOUND');
    expect(flow.submissions).toHaveLength(0);
  });
});

describe('FlowPage', () => {
  it('only treats /edit/<uuid> links as results (never counts images)', () => {
    expect(document.querySelectorAll('img').length).toBe(3); // two results plus a stale video thumbnail
    expect(page.resultIds()).toEqual([PIP.id, MIRA.id]);
  });

  it('reads results from grid tiles that carry the media id on their image (grid seen 04/12)', () => {
    const tileId = '8a9ad19e-7e29-45b1-b6df-ae81f8e15f70';
    document.body.insertAdjacentHTML(
      'afterbegin',
      `<flow-grid-tile-container role="group" aria-label="Girl in yellow raincoat"><div><img alt="Tile displaying a user's image" data-media-id="${tileId}"></div></flow-grid-tile-container>` +
        '<img data-media-id="not-a-uuid">',
    );
    // Tiles carry media ids, so the older /edit/ links are not read as results.
    expect(page.resultIds()).toEqual([tileId]);
    expect(page.tileTitle(tileId)).toBe('Girl in yellow raincoat');
    expect(page.cardFor(tileId)?.tagName.toLowerCase()).toBe('flow-grid-tile-container');
    expect(page.tileTitle(PIP.id)).toBeNull();
  });

  it('picks the aspect from the image-mode aspect menu when there is no aspect radio (Flow build 07/12)', async () => {
    document.querySelectorAll('[data-group="aspect"]').forEach((el) => el.remove());
    document.body.insertAdjacentHTML(
      'beforeend',
      `<button id="aspect-menu" aria-label="Aspect ratio: 16:9" aria-haspopup="menu">16:9</button>
       <div role="menu" id="aspect-items" hidden><button role="menuitemradio">16:9 Widescreen</button><button role="menuitemradio">9:16 Stories</button></div>`,
    );
    flow.$('#aspect-menu').addEventListener('click', () => (flow.$('#aspect-items').hidden = false));
    flow.$('#aspect-items').querySelectorAll('button').forEach((item) =>
      item.addEventListener('click', () => {
        const ratio = (item.textContent ?? '').split(' ')[0] ?? '';
        flow.$('#aspect-menu').setAttribute('aria-label', `Aspect ratio: ${ratio}`);
        flow.$('#aspect-items').hidden = true;
      }),
    );
    await page.chooseAspect('9:16');
    expect(flow.$('#aspect-menu').getAttribute('aria-label')).toBe('Aspect ratio: 9:16');
    await page.chooseAspect('9:16'); // already set: nothing is pressed
    expect(flow.$('#aspect-items').hidden).toBe(true);
  });

  it('opens a tile whose detail URL carries a different edit id and keeps the tile media id', async () => {
    const tileId = '8a9ad19e-7e29-45b1-b6df-ae81f8e15f70';
    const editId = '8b444756-603c-4261-b3ac-1896b61cc6ea';
    document.body.insertAdjacentHTML(
      'afterbegin',
      `<flow-grid-tile-container role="group" aria-label="Girl in yellow raincoat"><img id="tile" alt="Tile" data-media-id="${tileId}" data-rect="0,0,150,270"></flow-grid-tile-container>`,
    );
    flow.$('#tile').addEventListener('click', () => window.history.pushState({}, '', `/project/${PROJECT_ID}/edit/${editId}`));
    await page.openDetail(tileId);
    expect(page.onDetailPage()).toBe(editId);
    expect(page.detailMediaId()).toBe(tileId);
    expect(page.readDetail([]).media_id).toBe(tileId);
  });

  it.each([
    [['1K Original size (1K)', '2K Upscaled', '4K Upscaled'], '1K Original size (1K)'],
    [['2K Original size', '4K Upscaled'], '2K Original size'],
    [['2K Upscaled', '4K Upscaled'], '2K Upscaled'],
  ])('picks the original size from the download menu %j, else the first size offered', async (sizes, picked) => {
    const card = flow.add({ prompt: 'A lighthouse at dusk', title: 'Lighthouse', width: 768, height: 1376, ingredients: 0 });
    flow.downloadSizes = sizes;
    await page.startDownload(card.id, 'image');
    expect(flow.downloads).toEqual([card.id]);
    expect(flow.pickedSizes).toEqual([picked]);
  });

  it('downloads a grid tile without a menu button from its detail page', async () => {
    const tileId = '8a9ad19e-7e29-45b1-b6df-ae81f8e15f70';
    document.body.insertAdjacentHTML(
      'afterbegin',
      `<flow-grid-tile-container role="group" aria-label="Girl in yellow raincoat"><img id="tile" alt="Tile" data-media-id="${tileId}" data-rect="0,0,150,270"></flow-grid-tile-container>` +
        '<button id="dl" aria-label="Download media" data-rect="900,10,30,30"></button>',
    );
    flow.$('#tile').addEventListener('click', () => window.history.pushState({}, '', `/project/${PROJECT_ID}/edit/8b444756-603c-4261-b3ac-1896b61cc6ea`));
    let pressed = 0;
    flow.$('#dl').addEventListener('click', () => (pressed += 1));
    await page.startDownload(tileId, 'image');
    expect(page.detailMediaId()).toBe(tileId);
    // No size menu answered the first press, so it is pressed once more.
    expect(pressed).toBe(2);
  });

  it('attaches an ingredient through the picker seen 04/12 (asset list, search box, "<title> Image" entries)', async () => {
    document.body.insertAdjacentHTML('beforeend', '<button id="np-opener" aria-label="Open the picker" data-rect="10,10,30,30"></button><div id="np-picker"></div>');
    flow.$('#np-opener').addEventListener('click', () => {
      flow.$('#np-picker').innerHTML =
        '<input id="np-search" aria-label="Search assets" data-rect="10,60,200,30"><div role="listbox" aria-label="Asset list" data-rect="10,100,300,300">' +
        '<div role="option" data-rect="10,100,100,100">Other asset Image</div></div>';
      flow.$('#np-search').addEventListener('input', () => {
        flow.$('#np-picker [role="listbox"]').insertAdjacentHTML('beforeend', '<div role="option" id="np-hit" data-rect="120,100,100,100">Small red fox standing Image</div>');
        flow.$('#np-hit').addEventListener('click', () => (flow.$('#np-picker').innerHTML = ''));
      });
    });
    await page.attachAsset(flow.$('#np-opener'), 'Small red fox standing');
    expect(flow.$('#np-picker').innerHTML).toBe('');
  });

  it('sets a length slider whose positions are not seconds from the settings summary', async () => {
    flow.$('#trigger').textContent = 'Video · 720p · 9s crop_9_16 x1';
    document.body.insertAdjacentHTML('beforeend', '<input id="np-length" type="range" min="0" max="12" step="1" value="6" aria-label="Length" data-rect="10,10,200,20">');
    const slider = flow.$<HTMLInputElement>('#np-length');
    slider.addEventListener('input', () => (flow.$('#trigger').textContent = `Video · 720p · ${3 + Number(slider.value)}s crop_9_16 x1`));
    await page.setLength(6);
    expect(slider.value).toBe('3');
    await page.setLength(15);
    expect(slider.value).toBe('12');
    await expect(page.setLength(20)).rejects.toThrow(/Length shows 15s, not 20s/);
  });

  it('finds video tiles that show no media id and knows them by their edit id once opened', async () => {
    const editId = '956e3380-eeb8-4b05-8115-7bec23ff02f0';
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<flow-grid-tile-container role="group" aria-label="Mai lifts Bim"><flow-video-tile><img id="np-video" alt="Generated video thumbnail" src="https://flow.google.com/asb/abc" data-rect="0,0,150,270"></flow-video-tile></flow-grid-tile-container>' +
        '<flow-grid-tile-container role="group" aria-label="Girl"><img alt="Tile" data-media-id="8a9ad19e-7e29-45b1-b6df-ae81f8e15f70" src="https://flow.google.com/asb/def" data-rect="0,300,150,270"></flow-grid-tile-container>',
    );
    flow.$('#np-video').addEventListener('click', () => window.history.pushState({}, '', `/project/${PROJECT_ID}/edit/${editId}`));
    const ids = page.resultIds();
    expect(ids).toHaveLength(2);
    expect(ids).toContain('8a9ad19e-7e29-45b1-b6df-ae81f8e15f70');
    const videoKey = ids.find((id) => id !== '8a9ad19e-7e29-45b1-b6df-ae81f8e15f70');
    expect(videoKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(page.resultIds()).toEqual(ids); // stable while the page shows the same tiles
    flow.$('#np-video').setAttribute('src', 'https://flow.google.com/asb/re-signed');
    expect(page.resultIds()).toEqual(ids); // and when Flow re-signs the tile's image URL
    await page.openDetail(videoKey!);
    expect(page.detailMediaId()).toBe(editId);
    expect(page.readDetail([]).media_id).toBe(editId);
  });

  it("ignores Flow's footer protection notice but still stops on any other captcha text", () => {
    document.body.insertAdjacentHTML('beforeend', '<footer>This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.</footer>');
    expect(page.restriction()).toBeNull();
    document.body.insertAdjacentHTML('beforeend', '<p>Complete the captcha to continue</p>');
    expect(page.restriction()?.kind).toBe('captcha');
  });

  it('refuses to locate Generate while covered or disabled', () => {
    flow.$('#box').textContent = 'x';
    flow.$('#box').dispatchEvent(new Event('input'));
    expect(page.submitRect()).toEqual({ x: 710, y: 705, width: 32, height: 32 });
    document.elementFromPoint = () => flow.$('#trigger');
    expect(() => page.submitRect()).toThrow(/covered/);
  });

  it('classifies warnings', () => {
    flow.$('#notice').textContent = 'Some extensions that modify this page may stop Flow from working';
    expect(page.restriction()?.kind).toBe('extension_warning');
  });
});

describe('upload rights dialog', () => {
  function showRightsDialog(buttons: string[], marked = true): HTMLElement {
    const box = document.createElement('div');
    if (marked) box.setAttribute('role', 'dialog');
    box.innerHTML = '<h2>Rights to use this image</h2><p>Make sure you have the necessary rights to any content or files that you upload.</p>';
    for (const label of buttons) {
      const button = document.createElement('button');
      button.textContent = label;
      button.addEventListener('click', () => box.remove());
      box.append(button);
    }
    document.body.append(box);
    return box;
  }

  it('presses the confirm button and waits for the dialog to close', async () => {
    const box = showRightsDialog(['Cancel', 'I agree']);
    expect(await page.confirmUploadRights(1000)).toBe(true);
    expect(box.isConnected).toBe(false);
  });

  it('takes the only button besides Cancel when its wording is new, even outside a dialog role', async () => {
    const box = showRightsDialog(['Cancel', 'Sounds good'], false);
    expect(await page.confirmUploadRights(1000)).toBe(true);
    expect(box.isConnected).toBe(false);
  });

  it('carries on when no dialog shows, and names the buttons when none confirms', async () => {
    expect(await page.confirmUploadRights(300)).toBe(false);
    showRightsDialog(['Cancel', 'Learn more', 'Read policy']);
    await expect(page.confirmUploadRights(1000)).rejects.toThrow(/no confirm button \(buttons: "Cancel", "Learn more", "Read policy"\)/);
  });
});

describe('uploads', () => {
  const upload = { file_url: 'http://127.0.0.1:8787/jobs/job-1/upload-file', file_name: 'lan.png', mime: 'image/png' };

  it('confirms the rights dialog, skips the tile still uploading and reports the finished file', async () => {
    flow.behaviour.tileLayout = true;
    flow.behaviour.rightsDialog = true;
    flow.behaviour.delayMs = 20_000;
    flow.acceptUploads();
    await runClickJob(page, host, spec({ kind: 'upload', prompt: '', model_label: null, ingredients: [], upload }));

    expect(document.querySelector('#rights')).toBeNull();
    expect(host.of('job.failed')).toEqual([]);
    const uploaded = host.of('job.uploaded');
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]?.media.media_id).toBe(flow.media[0]?.id); // the finished tile, not the temporary one
    expect(flow.opened).toEqual([flow.media[0]?.id]);
  });
});
