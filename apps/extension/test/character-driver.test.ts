// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67"}
import { beforeEach, describe, expect, it } from 'vitest';
import type { ClickJobSpec } from '@scenewright/shared';
import { runClickJob } from '../src/content/click-driver.js';
import { FlowPage } from '../src/flow/flow-page.js';
import { labelsFor } from '../src/flow/labels.js';
import { FakeFlow, PROJECT_ID, PROJECT_URL, TestHost, installLayout, newId, type Media } from './fake-flow.js';

const MAI: Media = { id: newId(), prompt: 'A girl in a yellow raincoat', title: 'Girl in yellow raincoat', width: 768, height: 1376, ingredients: 0 };
const CHARACTER_ID = 'f6b5a7c1-2245-4804-8382-381633fbe404';

let flow: FakeFlow;
let host: TestHost;
let page: FlowPage;

/**
 * The character page as seen 04/12: the sidebar entry opens an empty
 * new-character page; picking a project image ("Add from project", "Add
 * media") creates a draft at /character/<uuid> whose picture appears a few
 * seconds later; name, personality and a voice dialog follow; Done saves.
 */
class FakeCharacters {
  readonly saved: { name: string; personality: string; voice: string | null; style: string }[] = [];
  picked: string | null = null;
  voice: string | null = null;

  constructor(private readonly options: { existing?: boolean } = {}) {
    const nav = document.createElement('button');
    nav.setAttribute('aria-label', 'accessibility_new Characters');
    nav.addEventListener('click', () => this.go('/character'));
    document.body.append(nav);
    const page = document.createElement('section');
    page.id = 'charpage';
    page.hidden = true;
    document.body.append(page);
    window.addEventListener('popstate', () => this.render());
  }

  private go(path: string): void {
    history.pushState({}, '', `/project/${PROJECT_ID}${path}`);
    this.render();
  }

  private render(): void {
    // A listener left by an earlier test's page: nothing to draw into any more.
    if (!document.getElementById('charpage')) return;
    const path = location.pathname;
    const onPage = path.includes('/character');
    flow.$('#composer').hidden = onPage;
    flow.$('#grid').hidden = onPage;
    const root = flow.$('#charpage');
    root.hidden = !onPage;
    if (!onPage) return;
    queueMicrotask(() => root.querySelector('[aria-label="Go back"]')?.addEventListener('click', () => this.go('')));
    const draft = /\/character\/[0-9a-f-]{36}$/.test(path);
    if (!draft && this.options.existing && !path.endsWith('/new')) {
      root.innerHTML = `<button aria-label="Go back"></button><button id="new">add New character</button><div>Bim</div>`;
      root.querySelector('#new')!.addEventListener('click', () => this.go('/character/new'));
      return;
    }
    root.innerHTML = draft
      ? `<button aria-label="Go back"></button><input aria-label="Character name" placeholder="Character name">
         <textarea aria-label="Character personality" placeholder="Describe how your character acts..."></textarea>
         <button id="voice">voice_selection Select a voice</button><button id="done">Done</button>
         <div role="textbox" contenteditable="true" aria-label="What do you want to change?"></div><div id="pic"></div>
         <div id="voices" role="dialog" hidden><h2>Select a voice</h2><input aria-label="Search voices" placeholder="Search">
           <button>voice_selection Achernar Female, soft, high pitch</button><button>voice_selection Fenrir Male, excitable, younger pitch</button>
           <textarea placeholder="Describe the voice performance style..."></textarea><button id="add-voice">Add to character</button></div>`
      : `<button aria-label="Go back"></button><div role="textbox" contenteditable="true" aria-label="Describe your character…"></div>
         <button id="from">add Add from project</button>
         <div id="media" role="dialog" hidden><h2>Select media</h2><input aria-label="Search assets">
           <button id="opt">${MAI.title}</button><button id="add-media">Add media</button></div>`;
    if (draft) {
      root.querySelector('#voice')!.addEventListener('click', () => (root.querySelector<HTMLElement>('#voices')!.hidden = false));
      for (const option of root.querySelectorAll<HTMLElement>('#voices button:not(#add-voice)')) {
        option.addEventListener('click', () => (this.voice = /voice_selection (\w+)/.exec(option.textContent ?? '')![1]!));
      }
      root.querySelector('#add-voice')!.addEventListener('click', () => (root.querySelector<HTMLElement>('#voices')!.hidden = true));
      root.querySelector('#done')!.addEventListener('click', () =>
        this.saved.push({
          name: root.querySelector<HTMLInputElement>('[aria-label="Character name"]')!.value,
          personality: root.querySelector<HTMLTextAreaElement>('[aria-label="Character personality"]')!.value,
          voice: this.voice,
          style: root.querySelector<HTMLTextAreaElement>('#voices textarea')!.value,
        }),
      );
      flow.pending.push({ at: flow.now + 6000, make: () => (root.querySelector('#pic')!.innerHTML = '<img alt="Generated character image">') });
      return;
    }
    root.querySelector('#from')!.addEventListener('click', () => (root.querySelector<HTMLElement>('#media')!.hidden = false));
    root.querySelector('#opt')!.addEventListener('click', () => (this.picked = MAI.title));
    root.querySelector('#add-media')!.addEventListener('click', () => {
      if (this.picked) this.go(`/character/${CHARACTER_ID}`);
    });
  }
}

function spec(over: Partial<ClickJobSpec> = {}): ClickJobSpec {
  return {
    job_id: 'char-1',
    kind: 'character',
    flow_project_url: PROJECT_URL,
    ui_language: 'en',
    prompt: '',
    aspect: '9:16',
    model_label: null,
    ingredients: [],
    source: { name: 'Mai', title: MAI.title, media_id: MAI.id },
    video: null,
    upload: null,
    character: { name: 'Mai', personality: 'Brave and kind', voice: 'Achernar', voice_style: 'Soft and curious' },
    timeout_s: 300,
    ...over,
  };
}

beforeEach(() => {
  installLayout();
  flow = new FakeFlow(document, [MAI]);
  host = new TestHost(flow);
  page = new FlowPage(document, labelsFor('en'), host.clock);
});

describe('character driver', () => {
  it('makes a Flow character from the reference image with its name, personality and voice', async () => {
    const characters = new FakeCharacters();
    await runClickJob(page, host, spec());

    expect(host.of('job.failed')).toEqual([]);
    expect(host.events).toEqual(['submit_intent', 'job.submitted', 'job.character_saved']);
    expect(characters.saved).toEqual([{ name: 'Mai', personality: 'Brave and kind', voice: 'Achernar', style: 'Soft and curious' }]);
    expect(host.of('job.character_saved')[0]).toMatchObject({ flow_character_id: CHARACTER_ID, name: 'Mai', voice: 'Achernar' });
    // Back on the project grid for the next job; no real click was needed.
    expect(location.pathname).toBe(`/project/${PROJECT_ID}`);
    expect(host.events).not.toContain('real-click');
  });

  it('starts a new character when the project already lists some', async () => {
    const characters = new FakeCharacters({ existing: true });
    await runClickJob(page, host, spec({ character: { name: 'Mai', personality: null, voice: null, voice_style: null } }));
    expect(host.of('job.failed')).toEqual([]);
    expect(characters.saved).toEqual([{ name: 'Mai', personality: '', voice: null, style: '' }]);
  });

  it('names the started character instead of retrying when a step fails after the pick', async () => {
    new FakeCharacters();
    await runClickJob(page, host, spec({ character: { name: 'Mai', personality: null, voice: 'Zephyr', voice_style: null } }));
    const [failed] = host.of('job.failed');
    expect(failed).toMatchObject({ code: 'NOT_ACCEPTED' });
    expect(failed!.message).toMatch(/Voice "Zephyr": expected 1 match, found 0/);
    expect(failed!.message).toContain(`The character was started in Flow (${CHARACTER_ID})`);
    expect(host.of('job.character_saved')).toEqual([]);
  });

  it('records nothing and picks nothing when the server refuses the intent', async () => {
    const characters = new FakeCharacters();
    host.decision = { allowed: false, reason: 'paused' };
    await runClickJob(page, host, spec());
    expect(characters.picked).toBeNull();
    expect(host.events).toEqual(['submit_intent']);
  });

  it('attaches a Flow character from the picker Characters tab and an image by its title', async () => {
    flow.characters = ['Mai'];
    await runClickJob(
      page,
      host,
      spec({
        job_id: 'scene-1',
        kind: 'image',
        prompt: 'Mai waves from the lighthouse',
        model_label: 'Nano Banana 2.1',
        source: null,
        character: null,
        ingredients: [
          { name: 'Mai', title: 'Mai', media_id: null, character: true },
          { name: 'Lighthouse', title: MAI.title, media_id: MAI.id },
        ],
      }),
    );
    expect(host.of('job.failed')).toEqual([]);
    expect(flow.submissions[0]?.attached).toEqual(['ingredient:Mai Character', `ingredient:${MAI.title}`]);
  });
});

