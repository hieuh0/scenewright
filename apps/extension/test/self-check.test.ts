// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SelfCheckReport } from '@scenewright/shared';
import { FlowPage, type Clock } from '../src/flow/flow-page.js';
import { labelsFor } from '../src/flow/labels.js';
import { inspectFlowPage, runSelfCheck } from '../src/flow/self-check.js';
import { FakeFlow, PROJECT_URL, TestHost, installLayout, newId, type Media } from './fake-flow.js';

const PIP: Media = { id: newId(), prompt: 'A fox in a yellow raincoat', title: 'Fox wearing yellow raincoat', width: 768, height: 1376, ingredients: 0 };
const MIRA: Media = { id: newId(), prompt: 'An otter captain', title: 'Otter wearing jacket', width: 768, height: 1376, ingredients: 0 };
const NOW = new Date('2026-12-04T00:00:00Z');

let flow: FakeFlow;
let host: TestHost;
let page: FlowPage;

const control = (report: SelfCheckReport, key: string) => {
  const found = report.controls.find((c) => c.key === key);
  if (!found) throw new Error(`no check for ${key}`);
  return found;
};

beforeEach(() => {
  installLayout();
  flow = new FakeFlow(document, [PIP, MIRA]);
  host = new TestHost(flow);
  page = new FlowPage(document, labelsFor('en'), host.clock);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('selector self-check', () => {
  it('finds every control the drivers need on the project grid without acting on the page', () => {
    const click = vi.spyOn(HTMLElement.prototype, 'click');
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const dispatch = vi.spyOn(EventTarget.prototype, 'dispatchEvent');

    const report = inspectFlowPage(page, PROJECT_URL, NOW);

    expect(report.ok).toBe(true);
    expect(report.on_project).toBe(true);
    expect(report.on_detail_page).toBe(false);
    expect(report.restriction).toBeNull();
    expect(report.result_count).toBe(2);
    expect(report.model_label).toBe('Nano Banana 2.1 crop_9_16 x1');
    for (const key of ['composerTextbox', 'submitButton', 'settingsTrigger', 'agentToggle', 'addIngredients', 'moreOptions']) {
      expect(control(report, key).status, key).toBe('found');
    }
    // The settings panel, Flow Agent panel and menus are closed: reported, never opened.
    expect(report.settings_open).toBe(false);
    expect(control(report, 'mode.image').status).toBe('not_shown');
    expect(control(report, 'agentPanelMarker').status).toBe('not_shown');
    expect(control(report, 'download').status).toBe('not_shown');
    expect(control(report, 'assetPickerHeading').status).toBe('not_shown');
    // The fixture has no upload menu button: an optional control, so a warning only.
    expect(control(report, 'addMedia')).toMatchObject({ need: 'optional', status: 'missing' });
    expect(report.summary).toBe('All required controls found; optional missing: addMedia');

    expect(click).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(flow.log).toEqual([]);
    expect(flow.submissions).toEqual([]);
    expect(flow.$('#settings').hidden).toBe(true);
    expect(flow.$('#agent').hidden).toBe(true);
  });

  it('checks the settings radios when the user has the settings panel open', () => {
    flow.$('#trigger').click();
    const report = inspectFlowPage(page, PROJECT_URL, NOW);
    expect(report.settings_open).toBe(true);
    for (const key of ['mode.image', 'mode.video', 'videoMode.frames', 'videoMode.ingredients', 'aspect.9:16', 'aspect.16:9', 'singleOutput', 'resolution.360p', 'resolution.720p', 'lengthInput', 'modelFamily']) {
      expect(control(report, key).status, key).toBe('found');
    }
    expect(report.ok).toBe(true);
  });

  it('checks the Flow Agent panel marker when the panel is open', () => {
    flow.$('#agent-toggle').click();
    const report = inspectFlowPage(page, PROJECT_URL, NOW);
    expect(report.agent_panel_open).toBe(true);
    expect(control(report, 'agentPanelMarker').status).toBe('found');
    // The agent chat box takes the prompt label; still exactly one.
    expect(control(report, 'composerTextbox')).toMatchObject({ status: 'found', count: 1 });
    expect(report.ok).toBe(true);
  });

  it('reports a renamed Generate button as a broken selector', () => {
    flow.$('#submit').setAttribute('aria-label', 'Create');
    const report = inspectFlowPage(page, PROJECT_URL, NOW);
    expect(report.ok).toBe(false);
    expect(control(report, 'submitButton')).toMatchObject({ status: 'missing', count: 0, pattern: '^Start generation$' });
    expect(report.summary).toBe('1 required control(s) not found: submitButton (missing)');
  });

  it('reports a second prompt box as ambiguous, because the driver needs exactly one', () => {
    flow.$('#composer').insertAdjacentHTML('beforeend', '<textarea aria-label="What do you want to create?"></textarea>');
    const report = inspectFlowPage(page, PROJECT_URL, NOW);
    expect(control(report, 'composerTextbox')).toMatchObject({ status: 'ambiguous', count: 2 });
    expect(report.ok).toBe(false);
  });

  it('flags a missing settings radio once the panel is open', () => {
    flow.$('#trigger').click();
    document.querySelector('[aria-label="x1"]')?.setAttribute('aria-label', 'One output');
    const report = inspectFlowPage(page, PROJECT_URL, NOW);
    expect(control(report, 'singleOutput').status).toBe('missing');
    expect(report.ok).toBe(false);
  });

  it('reports a Flow warning so the queue can be paused', () => {
    flow.$('#notice').textContent = 'We noticed unusual activity from your account. Try again later.';
    const report = inspectFlowPage(page, PROJECT_URL, NOW);
    expect(report.ok).toBe(false);
    expect(report.restriction?.kind).toBe('unusual_activity');
    expect(report.summary).toMatch(/Flow shows a warning \(unusual_activity\)/);
  });

  it('says which project tab to open when the tab shows another project', () => {
    const other = 'https://flow.google.com/project/11111111-2222-4333-8444-555555555555';
    const report = inspectFlowPage(page, other, NOW);
    expect(report.on_project).toBe(false);
    expect(report.ok).toBe(false);
    expect(report.summary).toBe(`The Flow tab is not on a project page; open ${other}`);
  });

  it('waits by looking until a freshly loaded tab shows its prompt box', async () => {
    flow.$('#composer').hidden = true;
    let sleeps = 0;
    const clock: Clock = {
      now: () => 1_000 * sleeps,
      sleep: (ms) => {
        sleeps += 1;
        if (sleeps === 3) flow.$('#composer').hidden = false;
        return host.clock.sleep(ms);
      },
    };
    const report = await runSelfCheck(new FlowPage(document, labelsFor('en'), clock), clock, PROJECT_URL);
    expect(sleeps).toBe(3);
    expect(report.ok).toBe(true);
  });

  it('gives up waiting and reports the missing prompt box', async () => {
    flow.$('#composer').hidden = true;
    const report = await runSelfCheck(page, host.clock, PROJECT_URL, 2_000);
    expect(control(report, 'composerTextbox').status).toBe('missing');
    expect(control(report, 'submitButton').status).toBe('missing');
    expect(report.ok).toBe(false);
  });

  it('opens the named panel for a survey, then reads its headings and dialog text', async () => {
    const tab = document.createElement('button');
    tab.textContent = 'Characters';
    tab.addEventListener('click', () => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.innerHTML = '<h2>Your characters</h2><p>Made by someone@example.com</p>';
      document.body.append(dialog);
    });
    document.body.append(tab);

    const report = await runSelfCheck(page, host.clock, PROJECT_URL, 1_000, ['Characters']);

    expect(report.inventory?.opened).toEqual(['Characters']);
    expect(report.inventory?.headings).toContain('Your characters');
    expect(report.inventory?.dialogs?.[0]).toBe('Your characters Made by [email]');
  });

  it('refuses to press anything that could make content, and names what it saw when a panel is missing', async () => {
    await expect(runSelfCheck(page, host.clock, PROJECT_URL, 1_000, ['Start generation'])).rejects.toThrow(/does not press/);
    await expect(runSelfCheck(page, host.clock, PROJECT_URL, 1_000, ['Characters'])).rejects.toThrow(/expected one control named "Characters", found 0; visible: .*Start generation/);
  });
});
