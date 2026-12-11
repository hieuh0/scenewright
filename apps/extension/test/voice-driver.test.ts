// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClickJobSpec } from '@scenewright/shared';
import { runClickJob } from '../src/content/click-driver.js';
import { readVoiceOption } from '../src/content/voice-driver.js';
import { FlowPage } from '../src/flow/flow-page.js';
import { labelsFor } from '../src/flow/labels.js';
import { FakeFlow, PROJECT_URL, TestHost, installLayout } from './fake-flow.js';

const VOICES = [
  ['Achernar', 'Female, soft, high pitch'],
  ['Fenrir', 'Male, excitable, younger pitch'],
  ['kore', 'Female, firm, mid pitch'],
  ['Fenrir Deep', 'Male, deep, low pitch'],
  ['Deep', 'Ungendered, deep, low pitch'],
];
const AUDIO = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]);

let flow: FakeFlow;
let host: TestHost;
let page: FlowPage;
/** What the fake pane was asked to speak, and whether its player was muted when it played. */
let spoken: { text: string; style: string; voice: string; muted: boolean }[];
/** Set when an option was pressed, which in Flow adds the voice to the prompt. */
let voiceAttached: boolean;

/**
 * The composer picker's Voices tab as seen 10/12: options "voice_selection <Name> <description>",
 * and a pane with Sample dialogue, Customize performance and "Play preview", which plays the
 * spoken line through the pane's <audio> as a blob a while later.
 */
function addVoicesTab(options: { speaks?: boolean } = {}): void {
  const picker = flow.$('#picker');
  picker.querySelector('[role="tab"]')!.parentElement!.insertAdjacentHTML('beforeend', '<button id="tab-voices" role="tab" aria-selected="false">voice_selection Voices</button>');
  picker.insertAdjacentHTML(
    'beforeend',
    `<flow-add-menu-detail-pane id="pane" hidden>
       <flow-voice-preview-pane><button aria-label="Play preview">play_arrow Preview</button><audio src="https://www.gstatic.com/aitestkitchen/voices/samples/Achernar.wav"></audio></flow-voice-preview-pane>
       <textarea placeholder="Hi there! We're introducing a new feature"></textarea>
       <textarea placeholder="Describe the voice performance style..."></textarea>
     </flow-add-menu-detail-pane>`,
  );
  // The pane shows the active option: the first match of the search, moved by ArrowDown in the search box.
  // Pressing an option adds the voice to the prompt and closes the picker (seen 10/12).
  let chosen = '';
  let listed: string[][] = [];
  const render = (query: string, activeIndex = 0) => {
    listed = VOICES.filter(([name]) => name!.toLowerCase().includes(query.toLowerCase()));
    chosen = listed[activeIndex]?.[0] ?? '';
    flow.$('#options').innerHTML = listed
      .map(([name, description], i) => `<button role="option" class="asset-item${i === activeIndex ? ' asset-item-active' : ''}"><span class="icon">voice_selection</span><div><span>${name}</span><span>${description}</span></div></button>`)
      .join('');
    flow.$('#options').querySelectorAll('button').forEach((option) =>
      option.addEventListener('click', () => {
        voiceAttached = true;
        picker.hidden = true;
      }),
    );
    flow.$('#pane').hidden = listed.length === 0;
  };
  let activeIndex = 0;
  flow.$('#tab-voices').addEventListener('click', () => {
    flow.$('#tab-voices').setAttribute('aria-selected', 'true');
    activeIndex = 0;
    render('');
  });
  const search = picker.querySelector<HTMLInputElement>('[aria-label="Search assets"]')!;
  search.addEventListener('input', () => {
    activeIndex = 0;
    if (flow.$('#tab-voices').getAttribute('aria-selected') === 'true') render(search.value);
  });
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' || flow.$('#tab-voices').getAttribute('aria-selected') !== 'true') return;
    activeIndex = Math.min(activeIndex + 1, listed.length - 1);
    render(search.value, activeIndex);
  });
  flow.$('#pane').querySelector('[aria-label="Play preview"]')!.addEventListener('click', () => {
    const [sample, style] = [...flow.$('#pane').querySelectorAll('textarea')];
    const audio = flow.$('#pane').querySelector('audio')!;
    spoken.push({ text: sample!.value, style: style!.value, voice: chosen, muted: audio.muted });
    if (options.speaks === false) return;
    flow.pending.push({ at: flow.now + 8000, make: () => audio.setAttribute('src', 'blob:https://flow.google.com/5f0c2d1e-1a2b-4c3d-8e9f-0a1b2c3d4e5f') });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') picker.hidden = true;
  });
}

function spec(over: Partial<ClickJobSpec> = {}): ClickJobSpec {
  return {
    job_id: 'voice-1',
    kind: 'voice',
    flow_project_url: PROJECT_URL,
    ui_language: 'en',
    prompt: '',
    aspect: '9:16',
    model_label: null,
    ingredients: [],
    source: null,
    video: null,
    upload: null,
    voice: { preview: null },
    timeout_s: 300,
    ...over,
  };
}

beforeEach(() => {
  installLayout();
  flow = new FakeFlow(document, []);
  host = new TestHost(flow);
  page = new FlowPage(document, labelsFor('en'), host.clock);
  spoken = [];
  voiceAttached = false;
  vi.stubGlobal('fetch', vi.fn((url: string) =>
    url.startsWith('blob:') ? Promise.resolve(new Response(new Blob([AUDIO], { type: 'audio/wav' }))) : Promise.reject(new Error(`unexpected fetch ${url}`)),
  ));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('voice driver', () => {
  it('reads name and description off an option and keeps lower-case names', () => {
    const option = document.createElement('button');
    option.innerHTML = '<span>voice_selection</span><div><span>kore</span><span>Female, firm, mid pitch</span></div>';
    expect(readVoiceOption(option)).toEqual({ name: 'kore', description: 'Female, firm, mid pitch' });
  });

  it('reads every voice from the Voices tab and closes the picker', async () => {
    addVoicesTab();
    await runClickJob(page, host, spec());
    expect(host.of('job.failed')).toEqual([]);
    expect(host.events).toEqual(['job.voice_result']);
    expect(host.of('job.voice_result')[0]).toEqual({
      type: 'job.voice_result',
      job_id: 'voice-1',
      voices: VOICES.map(([name, description]) => ({ name, description })),
      preview: null,
    });
    expect(spoken).toEqual([]);
    expect(flow.$('#picker').hidden).toBe(true);
  });

  it('switches a composer left in Video → Frames mode to Image mode, which has the ingredient picker', async () => {
    addVoicesTab();
    // The last session ended on Frames videos: Flow shows Start/End and no "Add ingredients" (seen 11/12).
    flow.$('[aria-label="crop_free Frames"]').click();
    expect(flow.$('[aria-label="Add ingredients to the prompt box"]').hidden).toBe(true);
    await runClickJob(page, host, spec());
    expect(host.of('job.failed')).toEqual([]);
    expect(host.of('job.voice_result')[0]!.voices).toHaveLength(VOICES.length);
    expect(flow.checked('mode')).toBe('image Image');
    expect(flow.$('#settings').hidden).toBe(true);
  });

  it('opens the picker of a project with no assets, which shows no list until the Voices tab', async () => {
    addVoicesTab();
    // "All" in an empty project: "No assets found." and no asset list (seen 10/12).
    const list = flow.$('#options');
    list.hidden = true;
    list.insertAdjacentHTML('beforebegin', '<p id="empty">No assets found.</p>');
    flow.$('#tab-voices').addEventListener('click', () => {
      list.hidden = false;
      flow.$('#empty').remove();
    });
    await runClickJob(page, host, spec());
    expect(host.of('job.failed')).toEqual([]);
    expect(host.of('job.voice_result')[0]!.voices).toHaveLength(VOICES.length);
  });

  it('has Flow speak the line in the voice, muted, and sends the audio it played', async () => {
    addVoicesTab();
    await runClickJob(page, host, spec({ voice: { preview: { name: 'Fenrir', text: 'Xin chào, tôi là Lan.', style: 'Nói chậm' } } }));
    expect(host.of('job.failed')).toEqual([]);
    expect(spoken).toEqual([{ text: 'Xin chào, tôi là Lan.', style: 'Nói chậm', voice: 'Fenrir', muted: true }]);
    expect(voiceAttached).toBe(false);
    const result = host.of('job.voice_result')[0]!;
    expect(result.voices).toHaveLength(5);
    expect(result.preview).toEqual({ mime: 'audio/wav', audio_base64: Buffer.from(AUDIO).toString('base64') });
    // The pane is left empty for the next job.
    expect([...flow.$('#pane').querySelectorAll('textarea')].map((box) => box.value)).toEqual(['', '']);
    expect(host.events).not.toContain('submit_intent');
  });

  it('steps down to the voice when the search lists another one first', async () => {
    addVoicesTab();
    await runClickJob(page, host, spec({ voice: { preview: { name: 'Deep', text: 'Hi', style: null } } }));
    expect(host.of('job.failed')).toEqual([]);
    expect(spoken).toEqual([{ text: 'Hi', style: '', voice: 'Deep', muted: true }]);
    expect(voiceAttached).toBe(false);
    expect(flow.$<HTMLInputElement>('[aria-label="Search assets"]').value).toBe('');
  });

  it('fails when Flow lists no such voice or plays nothing', async () => {
    addVoicesTab();
    await runClickJob(page, host, spec({ voice: { preview: { name: 'Nobody', text: 'Hi', style: null } } }));
    expect(host.of('job.failed')[0]).toMatchObject({ code: 'PREPARE_FAILED', message: 'Flow lists no voice "Nobody"' });

    flow = new FakeFlow(document, []);
    host = new TestHost(flow);
    page = new FlowPage(document, labelsFor('en'), host.clock);
    addVoicesTab({ speaks: false });
    await runClickJob(page, host, spec({ voice: { preview: { name: 'Achernar', text: 'Hi', style: null } } }));
    expect(host.of('job.failed')[0]).toMatchObject({ code: 'PREPARE_FAILED' });
    expect(host.of('job.failed')[0]!.message).toContain('Flow played no preview of "Achernar"');
    expect(host.of('job.voice_result')).toEqual([]);
  });
});
