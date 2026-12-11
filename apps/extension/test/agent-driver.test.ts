// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67"}
import { beforeEach, describe, expect, it } from 'vitest';
import { composeAgentBatchMessage, type AgentBatchSpec } from '@scenewright/shared';
import { downloadBatchItems, reconcileAgentBatch, runAgentBatch } from '../src/content/agent-driver.js';
import { FlowPage } from '../src/flow/flow-page.js';
import { labelsFor } from '../src/flow/labels.js';
import { FakeFlow, PROJECT_URL, TestHost, installLayout, newId, type Media } from './fake-flow.js';

const PIP: Media = { id: newId(), prompt: 'A fox in a yellow raincoat', title: 'Fox wearing yellow raincoat standing', width: 768, height: 1376, ingredients: 0 };

let flow: FakeFlow;
let host: TestHost;
let page: FlowPage;

beforeEach(() => {
  installLayout();
  flow = new FakeFlow(document, [PIP]);
  host = new TestHost(flow);
  page = new FlowPage(document, labelsFor('en'), host.clock);
});

function batch(): AgentBatchSpec {
  const ref = { name: 'Pip', title: PIP.title, media_id: PIP.id };
  const composed = composeAgentBatchMessage({
    aspect: '9:16',
    model_label: 'Nano Banana 2.1',
    items: [
      { job_id: 'j1', prompt: 'Pip waits on the pier', references: [ref] },
      { job_id: 'j2', prompt: 'Pip climbs the stairs', references: [ref] },
      { job_id: 'j3', prompt: 'A lighthouse at night', references: [] },
    ],
  });
  return { batch_id: 'b1', flow_project_url: PROJECT_URL, ui_language: 'en', message: composed.message, aspect: '9:16', items: composed.items, timeout_s: 600 };
}

describe('agent driver', () => {
  it('sends one message with a real Enter after the send intent, then reports every new result for verification', async () => {
    flow.behaviour.agentSkip = [1];
    flow.behaviour.agentExtra = 'A seagull nobody asked for';
    const spec = batch();
    await runAgentBatch(page, host, spec);

    expect(host.events.filter((e) => e !== 'heartbeat')).toEqual(['send_intent', 'real-key', 'batch.sent', 'batch.observed']);
    expect(flow.agentMessages).toHaveLength(1);
    expect(flow.agentMessages[0]?.replace(/\s+/g, ' ')).toBe(spec.message.replace(/\s+/g, ' '));
    expect(flow.submissions).toHaveLength(0); // the composer's Generate was never used
    expect(flow.log.filter((e) => e.startsWith('agent'))).toEqual(['agent-open', 'agent-close']);

    const observed = host.of('batch.observed')[0]!;
    expect(observed.timed_out).toBe(false);
    expect(observed.agent_reply).toContain("I've generated all 3 images.");
    // Only the agent's words: not the sidebar, not the message it was sent (its prompts could read as a reply).
    expect(observed.agent_reply).not.toContain('All media');
    expect(observed.agent_reply).not.toContain('Generate exactly');
    const byPrompt = Object.fromEntries(observed.items.map((m) => [m.prompt ?? 'none', m]));
    expect(Object.keys(byPrompt).sort()).toEqual(['A lighthouse at night', 'Pip waits on the pier', 'none']);
    expect(byPrompt['Pip waits on the pier']).toMatchObject({ ingredient_count: 1, width: 768, height: 1376 });
    expect(byPrompt['A lighthouse at night']?.ingredient_count).toBe(0);
    expect(host.of('batch.send_intent')[0]?.known_media_ids).toEqual([PIP.id]);
  });

  it('types the Flow characters a message mentions as mentions and finds results shown without the @', async () => {
    flow.characters = ['Mai'];
    const composed = composeAgentBatchMessage({
      aspect: '9:16',
      model_label: 'Nano Banana 2.1',
      items: [{ job_id: 'j1', prompt: '@Mai waits on the pier', references: [] }],
    });
    const spec: AgentBatchSpec = { ...batch(), message: composed.message, items: composed.items, characters: ['Mai'] };
    await runAgentBatch(page, host, spec);
    expect(flow.attached).toEqual(['mention:Mai Character']);
    expect(flow.agentMessages[0]).toContain('P1 [no references]: Mai waits on the pier');
    // Reported as Flow shows it; the server matches it to '@Mai waits on the pier'.
    expect(host.of('batch.observed')[0]!.items.map((m) => m.prompt)).toContain('Mai waits on the pier');
  });

  it('never sends when the server refuses the intent', async () => {
    host.decision = { allowed: false, reason: 'send intent already recorded' };
    await runAgentBatch(page, host, batch());
    expect(host.events).toEqual(['send_intent']);
    expect(flow.agentMessages).toHaveLength(0);
  });

  it('re-checks for a Flow warning after the server approved and never presses Enter while one shows', async () => {
    host.duringDecision = () => {
      flow.$('#notice').textContent = 'Complete the captcha to continue';
    };
    await runAgentBatch(page, host, batch());
    expect(host.events).toEqual(['send_intent', 'warning']);
    expect(flow.agentMessages).toHaveLength(0);
  });

  it('pauses the queue when Flow Agent reports an error', async () => {
    flow.behaviour.agentReply = 'Something went wrong. Please try again later.';
    flow.behaviour.agentSkip = [0, 1, 2];
    await runAgentBatch(page, host, batch());
    expect(host.of('warning')[0]).toMatchObject({ kind: 'agent_error', batch_id: 'b1' });
    expect(host.of('batch.observed')).toHaveLength(0);
  });

  it('reports a timeout with whatever Flow made', async () => {
    flow.behaviour.agentSkip = [2];
    flow.behaviour.agentReply = 'Working on it';
    await runAgentBatch(page, host, { ...batch(), timeout_s: 120 });
    const observed = host.of('batch.observed')[0]!;
    expect(observed.timed_out).toBe(true);
    expect(observed.items).toHaveLength(2);
  });

  it('ends the wait on Flow Agent saying "Generated the … image" even when a result is missing', async () => {
    flow.behaviour.agentSkip = [2];
    flow.behaviour.agentReply = 'spark Generated the 16:9 image of the calm mountain lake at golden hour with Nano Banana 3.';
    await runAgentBatch(page, host, batch());
    const observed = host.of('batch.observed')[0]!;
    expect(observed.timed_out).toBe(false);
    expect(observed.items).toHaveLength(2);
  });

  it('leaves the Characters list for All media before sending, so the new results are seen', async () => {
    // After a character is saved Flow stays on its Characters list, which replaces the results grid.
    const grid = flow.$('#grid');
    const holder = grid.parentElement!;
    grid.remove();
    const list = document.createElement('button');
    list.textContent = 'add New character';
    const characters = document.createElement('button');
    characters.setAttribute('aria-label', 'accessibility_new Characters');
    characters.setAttribute('aria-current', 'page');
    const all = document.createElement('button');
    all.setAttribute('aria-label', 'dashboard All media');
    let pressed = 0;
    all.addEventListener('click', () => {
      pressed += 1;
      list.remove();
      characters.removeAttribute('aria-current');
      all.setAttribute('aria-current', 'page');
      holder.append(grid);
    });
    document.body.prepend(all, characters, list);

    await runAgentBatch(page, host, batch());
    expect(pressed).toBe(1);
    const observed = host.of('batch.observed')[0]!;
    expect(observed.timed_out).toBe(false);
    expect(observed.items).toHaveLength(3);
  });

  it('does not press All media when it is already showing', async () => {
    const all = document.createElement('button');
    all.setAttribute('aria-label', 'dashboard All media');
    all.setAttribute('aria-current', 'page');
    const characters = document.createElement('button');
    characters.setAttribute('aria-label', 'accessibility_new Characters');
    let pressed = 0;
    all.addEventListener('click', () => (pressed += 1));
    document.body.prepend(all, characters);
    await runAgentBatch(page, host, batch());
    expect(pressed).toBe(0);
    expect(host.of('batch.observed')[0]?.timed_out).toBe(false);
  });

  it('reads the agent in the composer from its reply line only (seen 11/12)', () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<flow-creative-agent-prompt-box><div class="compact-layout agent-card">
        <div aria-live="polite" class="reply"><p>Generated the 9:16 image of Suong Mai Lake with Nano Banana 3.</p></div>
        <button>right_panel_open Use side panel</button>
        <div role="textbox" contenteditable="true" aria-label="What’s next?"></div>
      </div></flow-creative-agent-prompt-box>`,
    );
    expect(page.agentPanelText()).toBe('Generated the 9:16 image of Suong Mai Lake with Nano Banana 3.');
  });

  it('reconciles by observing without sending again', async () => {
    const spec = batch();
    const known = flow.media.map((m) => m.id);
    for (const item of spec.items) flow.add({ prompt: item.prompt, title: item.key, width: 768, height: 1376, ingredients: item.reference_titles.length });
    await reconcileAgentBatch(page, host, spec, known);
    expect(host.events.filter((e) => e !== 'heartbeat')).toEqual(['batch.observed']);
    expect(host.of('batch.observed')[0]?.items.map((m) => m.prompt)).toEqual(['A lighthouse at night', 'Pip climbs the stairs', 'Pip waits on the pier']);
    expect(flow.agentMessages).toHaveLength(0);
  });

  it('downloads verified results through the Flow menu and closes the batch', async () => {
    const a = flow.add({ prompt: 'x', title: 'A', width: 768, height: 1376, ingredients: 1 });
    const b = flow.add({ prompt: 'y', title: 'B', width: 768, height: 1376, ingredients: 0 });
    await downloadBatchItems(page, host, { batch_id: 'b1', flow_project_url: PROJECT_URL }, [
      { job_id: 'j1', media_id: a.id, kind: 'image' },
      { job_id: 'j2', media_id: b.id, kind: 'image' },
    ]);
    expect(host.events).toEqual(['job.downloaded', 'job.downloaded', 'batch.done']);
    expect(flow.downloads).toEqual([a.id, b.id]);
    expect(host.of('job.downloaded').map((m) => m.media.title)).toEqual(['A', 'B']);
  });
});
