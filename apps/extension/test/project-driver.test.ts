// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67"}
import { beforeEach, describe, expect, it } from 'vitest';
import type { ClickJobSpec } from '@scenewright/shared';
import { runClickJob } from '../src/content/click-driver.js';
import { FlowPage } from '../src/flow/flow-page.js';
import { labelsFor } from '../src/flow/labels.js';
import { FakeFlow, TestHost, installLayout } from './fake-flow.js';

const NEW_ID = '0b1c2d3e-4f50-4617-8899-aabbccddeeff';

let flow: FakeFlow;
let host: TestHost;
let page: FlowPage;

/** A new project page: the name loads a while after the page opens; a saved name shows in the tab title. */
type Saves = 'blur' | 'real-enter' | 'never';

function openNewProject(root: HTMLElement, keepsTitle: boolean | Saves): void {
  const saves: Saves = keepsTitle === true ? 'blur' : keepsTitle === false ? 'never' : keepsTitle;
  history.pushState({}, '', `/project/${NEW_ID}`);
  document.title = 'Google Flow';
  root.innerHTML = `<input aria-label="Editable text" value="">`;
  const box = root.querySelector('input')!;
  // Flow fills in its default name late and overwrites whatever was typed before (seen 04/12).
  flow.pending.push({ at: flow.now + 2000, make: () => {
    box.value = 'Dec 04 - 16:35';
    document.title = 'Google Flow - Dec 04 - 16:35';
  } });
  box.addEventListener('blur', () => {
    if (saves === 'blur') document.title = `Google Flow - ${box.value}`;
    else if (saves === 'never') box.value = 'Dec 04 - 16:35';
    // 'real-enter': synthetic events leave the typed name in the box, unsaved (seen 10/12).
  });
  box.addEventListener('real-enter', () => {
    if (saves === 'real-enter') document.title = `Google Flow - ${box.value}`;
  });
}

/**
 * Flow's home page as seen 04/12: the project page's "Home" leads to a list of
 * projects with "add New project", which opens /project/<uuid> titled by an
 * "Editable text" box. `keepsTitle: false` makes the box drop what was typed.
 */
class FakeHome {
  made = 0;
  constructor(keepsTitle: boolean | Saves = true) {
    const root = document.createElement('section');
    root.id = 'home';
    root.innerHTML = `<button aria-label="Home"></button>`;
    document.body.prepend(root);
    root.querySelector('[aria-label="Home"]')!.addEventListener('click', () => {
      history.pushState({}, '', '/');
      root.innerHTML = `<button aria-label="Open project"></button><button>add New project</button>`;
      root.querySelector('button:last-child')!.addEventListener('click', () => {
        this.made += 1;
        openNewProject(root, keepsTitle);
      });
    });
  }
}

function spec(over: Partial<ClickJobSpec> = {}): ClickJobSpec {
  return {
    job_id: 'proj-1',
    kind: 'flow_project',
    flow_project_url: 'https://flow.google.com/',
    ui_language: 'en',
    prompt: '',
    aspect: '9:16',
    model_label: null,
    ingredients: [],
    source: null,
    video: null,
    upload: null,
    flow_project: { title: 'Harbor Tales' },
    timeout_s: 300,
    ...over,
  };
}

beforeEach(() => {
  installLayout();
  flow = new FakeFlow(document, []);
  host = new TestHost(flow);
  page = new FlowPage(document, labelsFor('en'), host.clock);
});

describe('Flow project driver', () => {
  it('goes home, makes a new project, titles it and reports its id', async () => {
    const home = new FakeHome();
    await runClickJob(page, host, spec());
    expect(host.of('job.failed')).toEqual([]);
    expect(home.made).toBe(1);
    expect(host.events).toEqual(['submit_intent', 'job.submitted', 'job.flow_project_created']);
    expect(host.of('job.flow_project_created')[0]).toMatchObject({ flow_project_id: NEW_ID, title: 'Harbor Tales' });
    expect(document.querySelector<HTMLInputElement>('[aria-label="Editable text"]')!.value).toBe('Harbor Tales');
    expect(document.title).toBe('Google Flow - Harbor Tales');
    expect(host.events).not.toContain('real-click');
  });

  it('does not take the project it started on for the new one', async () => {
    // "New project" is already shown on the project page, and Flow is slow to open the new one.
    const root = document.createElement('section');
    root.innerHTML = '<button>add New project</button>';
    document.body.prepend(root);
    root.querySelector('button')!.addEventListener('click', () =>
      flow.pending.push({ at: flow.now + 3000, make: () => openNewProject(root, true) }),
    );
    await runClickJob(page, host, spec());
    expect(host.of('job.failed')).toEqual([]);
    expect(host.of('job.flow_project_created')[0]).toMatchObject({ flow_project_id: NEW_ID });
  });

  it('makes nothing when the server refuses the intent', async () => {
    const home = new FakeHome();
    host.decision = { allowed: false, reason: 'paused' };
    await runClickJob(page, host, spec());
    expect(home.made).toBe(0);
    expect(host.events).toEqual(['submit_intent']);
  });

  it('saves the title with a real Enter when Flow ignores the synthetic events', async () => {
    new FakeHome('real-enter');
    await runClickJob(page, host, spec());
    expect(host.of('job.failed')).toEqual([]);
    expect(host.of('job.flow_project_created')[0]).toMatchObject({ flow_project_id: NEW_ID, title: 'Harbor Tales' });
    expect(document.title).toBe('Google Flow - Harbor Tales');
    expect(host.events.filter((e) => e === 'real-key')).toHaveLength(1);
  });

  it('names the project it made when the title does not stick', async () => {
    new FakeHome(false);
    await runClickJob(page, host, spec());
    expect(host.of('job.flow_project_created')).toEqual([]);
    const failed = host.of('job.failed')[0]!;
    expect(failed.code).toBe('NOT_ACCEPTED');
    expect(failed.message).toContain(`did not take the title "Harbor Tales"`);
    expect(failed.message).toContain(`The Flow project ${NEW_ID} was made`);
  });
});
