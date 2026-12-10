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
 * new-character page, or the project's character cards when it has some
 * ("add New character" starts one); picking a project image ("Add from
 * project", "Add media") creates a draft at /character/<uuid> whose picture
 * appears a few seconds later; name, personality and a voice dialog follow;
 * Done saves; "Move to trash" removes it.
 */
class FakeCharacters {
  readonly saved: { name: string; personality: string; voice: string | null; style: string }[] = [];
  readonly trashed: string[] = [];
  picked: string | null = null;
  /** What was in "Describe your character…" when Start generation was pressed. */
  described: string | null = null;
  voice: string | null = null;
  /** Body views drawn with "Create body", by the prompt they were asked with. */
  readonly views: string[] = [];
  /** Files handed to Upload: "portrait:<name>" on the new-character page, "body:<name>" in the Body slot. */
  readonly uploads: string[] = [];
  private fromUpload = false;
  private listing = false;

  constructor(readonly cards: { id: string; name: string }[] = []) {
    const nav = document.createElement('button');
    nav.setAttribute('aria-label', 'accessibility_new Characters');
    nav.addEventListener('click', () => {
      if (this.cards.length === 0) return this.go('/character');
      this.listing = true;
      this.render();
    });
    document.body.append(nav);
    const page = document.createElement('section');
    page.id = 'charpage';
    page.hidden = true;
    document.body.append(page);
    window.addEventListener('popstate', () => this.render());
  }

  /** What Flow's Upload does: add a file input to the page and click it (no picker opens for a script). */
  private pickFile(take: (name: string) => void): void {
    const input = document.createElement('input');
    input.type = 'file';
    input.hidden = true;
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) take(file.name);
    });
    document.body.append(input);
    input.click();
  }

  private go(path: string): void {
    this.listing = false;
    history.pushState({}, '', `/project/${PROJECT_ID}${path}`);
    this.render();
  }

  private render(): void {
    // A listener left by an earlier test's page: nothing to draw into any more.
    if (!document.getElementById('charpage')) return;
    const path = location.pathname;
    const onPage = path.includes('/character');
    flow.$('#composer').hidden = onPage;
    flow.$('#grid').hidden = onPage || this.listing;
    const root = flow.$('#charpage');
    root.hidden = !onPage && !this.listing;
    if (!onPage && !this.listing) return;
    if (this.listing) {
      root.innerHTML = `<button id="new">add New character</button>${this.cards
        .map((card) => `<flow-grid-tile-container role="group" aria-label="${card.name}" data-id="${card.id}"><img alt="Character thumbnail"></flow-grid-tile-container>`)
        .join('')}`;
      root.querySelector('#new')!.addEventListener('click', () => this.go('/character'));
      for (const card of root.querySelectorAll<HTMLElement>('flow-grid-tile-container')) {
        card.addEventListener('click', () => this.go(`/character/${card.dataset.id}`));
      }
      return;
    }
    const draftId = /\/character\/([0-9a-f-]{36})$/.exec(path)?.[1];
    const draft = draftId !== undefined;
    queueMicrotask(() => {
      root.querySelector('[aria-label="Go back"]')?.addEventListener('click', () => this.go(''));
      root.querySelector('#trash')?.addEventListener('click', () => {
        this.trashed.push(draftId!);
        this.cards.splice(this.cards.findIndex((card) => card.id === draftId), 1);
        this.go('');
      });
    });
    root.innerHTML = draft
      ? `<button aria-label="Go back"></button><button id="trash">delete Move to trash</button><input aria-label="Character name" placeholder="Character name">
         <textarea aria-label="Character personality" placeholder="Describe how your character acts..."></textarea>
         <button id="voice">voice_selection Select a voice</button><button id="done">Done</button>
         <div id="edit" role="textbox" contenteditable="true" aria-label="What do you want to change?"></div><button id="go">Start generation</button><div id="pic"></div>
         <flow-slot-chip-button id="portrait"><button type="button"><div></div><span>Portrait</span></button></flow-slot-chip-button>
         <flow-slot-chip-button id="body"><button type="button"><div><i aria-hidden="true">accessibility_new</i></div><span>Create body</span></button></flow-slot-chip-button>
         <button id="body-upload" hidden>upload Upload</button>
         <div id="voices" role="dialog" hidden><h2>Select a voice</h2><input aria-label="Search voices" placeholder="Search">
           <button>voice_selection Achernar Female, soft, high pitch</button><button>voice_selection Fenrir Male, excitable, younger pitch</button>
           <textarea placeholder="Describe the voice performance style..."></textarea><button id="add-voice">Add to character</button>
           <input id="vname" aria-label="Enter voice name" hidden><button id="save-voice" hidden>save Save new voice</button></div>`
      : `<button aria-label="Go back"></button><div id="describe" role="textbox" contenteditable="true" aria-label="Describe your character…"></div>
         <button id="draw">Start generation</button><button id="upload">upload Upload</button><button id="from">add Add from project</button>
         <div id="media" role="dialog" hidden><h2>Select media</h2><input aria-label="Search assets">
           <button id="opt">${MAI.title}</button><button id="add-media">Add media</button></div>`;
    if (draft) {
      root.querySelector('#voice')!.addEventListener('click', () => (root.querySelector<HTMLElement>('#voices')!.hidden = false));
      // The first pick gives the voice and closes the list; the button then names the voice (seen 04/12).
      for (const option of root.querySelectorAll<HTMLElement>('#voices button:not(#add-voice):not(#save-voice)')) {
        option.addEventListener('click', () => {
          const first = this.voice === null;
          this.voice = /voice_selection (\w+)/.exec(option.textContent ?? '')![1]!;
          root.querySelector('#voice')!.textContent = `voice_selection ${this.voice.toLowerCase()}`;
          if (first) root.querySelector<HTMLElement>('#voices')!.hidden = true;
        });
      }
      root.querySelector('#add-voice')!.addEventListener('click', () => (root.querySelector<HTMLElement>('#voices')!.hidden = true));
      // A performance note turns the voice into a new one with a name and a save button (seen 04/12).
      root.querySelector('#voices textarea')!.addEventListener('input', () => {
        root.querySelector<HTMLElement>('#add-voice')!.hidden = true;
        root.querySelector<HTMLInputElement>('#vname')!.hidden = false;
        root.querySelector<HTMLInputElement>('#vname')!.value = `${this.voice} custom`;
        root.querySelector<HTMLElement>('#save-voice')!.hidden = false;
      });
      root.querySelector('#save-voice')!.addEventListener('click', () => {
        this.voice = root.querySelector<HTMLInputElement>('#vname')!.value;
        root.querySelector('#voice')!.textContent = `voice_selection ${this.voice.toLowerCase()}`;
        root.querySelector<HTMLElement>('#voices')!.hidden = true;
      });
      root.querySelector('#done')!.addEventListener('click', () =>
        this.saved.push({
          name: root.querySelector<HTMLInputElement>('[aria-label="Character name"]')!.value,
          personality: root.querySelector<HTMLTextAreaElement>('[aria-label="Character personality"]')!.value,
          voice: this.voice,
          style: root.querySelector<HTMLTextAreaElement>('#voices textarea')!.value,
        }),
      );
      // The picture fills the Portrait slot; "Create body" fills the body slot a while later (seen 04/12).
      flow.pending.push({
        at: flow.now + 6000,
        make: () => {
          // An uploaded portrait shows under its own alt, not Flow's "Generated character image".
          root.querySelector('#pic')!.innerHTML = this.fromUpload ? '<img alt="portrait.png" src="pic-0">' : '<img alt="Generated character image" src="pic-0">';
          root.querySelector('#portrait div')!.innerHTML = '<img alt="" src="pic-0">';
        },
      });
      // "Create body" turns the prompt box into the body prompt; Start generation draws it into the slot.
      root.querySelector('#body button')!.addEventListener('click', () => {
        root.querySelector('#edit')!.setAttribute('aria-label', 'Describe body and outfit…');
        root.querySelector<HTMLElement>('#body-upload')!.hidden = false;
      });
      // Upload in the empty Body slot (seen 10/12): the picture fills the slot a while later.
      root.querySelector('#body-upload')!.addEventListener('click', () =>
        this.pickFile((name) => {
          this.uploads.push(`body:${name}`);
          flow.pending.push({
            at: flow.now + 5000,
            make: () => {
              root.querySelector('#body div')!.innerHTML = '<img alt="" src="body-up">';
              root.querySelector('#body span')!.textContent = 'Body';
            },
          });
        }),
      );
      root.querySelector('#go')!.addEventListener('click', () => {
        const box = root.querySelector('#edit')!;
        if (box.getAttribute('aria-label') !== 'Describe body and outfit…') return;
        const prompt = box.textContent ?? '';
        box.textContent = '';
        flow.pending.push({
          at: flow.now + 20_000,
          make: () => {
            this.views.push(prompt);
            root.querySelector('#body div')!.innerHTML = '<img alt="" src="body-0">';
            root.querySelector('#body span')!.textContent = 'Body';
          },
        });
      });
      return;
    }
    // Start generation with a description opens the draft a while later.
    root.querySelector('#draw')!.addEventListener('click', () => {
      this.described = root.querySelector('#describe')!.textContent;
      if (this.described) flow.pending.push({ at: flow.now + 10_000, make: () => this.go(`/character/${CHARACTER_ID}`) });
    });
    // Upload: Flow adds a file input and clicks it; a picked picture opens the draft (seen 10/12).
    root.querySelector('#upload')!.addEventListener('click', () =>
      this.pickFile((name) => {
        this.uploads.push(`portrait:${name}`);
        this.fromUpload = true;
        flow.pending.push({ at: flow.now + 8000, make: () => this.go(`/character/${CHARACTER_ID}`) });
      }),
    );
    root.querySelector('#from')!.addEventListener('click', () => (root.querySelector<HTMLElement>('#media')!.hidden = false));
    root.querySelector('#opt')!.addEventListener('click', () => (this.picked = MAI.title));
    root.querySelector('#add-media')!.addEventListener('click', () => {
      if (this.picked) this.go(`/character/${CHARACTER_ID}`);
    });
  }
}

/** The real click on Start generation lands on the character page's button. */
function bodyClicks(): void {
  host.realClick = () => {
    host.events.push('real-click');
    document.querySelector<HTMLElement>('#go')!.click();
    return Promise.resolve({ ok: true });
  };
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
    expect(characters.saved).toEqual([{ name: 'Mai', personality: 'Brave and kind', voice: 'Mai voice', style: 'Soft and curious' }]);
    expect(host.of('job.character_saved')[0]).toMatchObject({ flow_character_id: CHARACTER_ID, name: 'Mai', voice: 'Achernar' });
    // Back on the project grid for the next job; no real click was needed.
    expect(location.pathname).toBe(`/project/${PROJECT_ID}`);
    expect(host.events).not.toContain('real-click');
  });

  it('checks the portrait and draws the body view before saving', async () => {
    const characters = new FakeCharacters();
    bodyClicks();
    await runClickJob(
      page,
      host,
      spec({ character: { name: 'Mai', personality: null, voice: 'Achernar', voice_style: null, views: ['portrait', 'body'], body_prompt: 'Full body, yellow raincoat' } }),
    );
    expect(host.of('job.failed')).toEqual([]);
    expect(characters.views).toEqual(['Full body, yellow raincoat']);
    expect(host.events.filter((e) => e === 'real-click')).toHaveLength(1);
    expect(characters.saved).toHaveLength(1);
    expect(host.of('job.character_saved')[0]).toMatchObject({ flow_character_id: CHARACTER_ID, views: ['portrait', 'body'] });
  });

  it('waits for the body slot itself, not the Portrait one filling in', async () => {
    const characters = new FakeCharacters();
    bodyClicks();
    await runClickJob(page, host, spec({ character: { name: 'Mai', personality: null, voice: null, voice_style: null, views: ['body'], body_prompt: 'Full body' } }));
    expect(host.of('job.failed')).toEqual([]);
    expect(characters.views).toEqual(['Full body']);
  });

  it('draws the character from its look when there is no reference image', async () => {
    const characters = new FakeCharacters();
    host.realClick = () => {
      host.events.push('real-click');
      document.querySelector<HTMLElement>('#draw')!.click();
      return Promise.resolve({ ok: true });
    };
    await runClickJob(page, host, spec({ source: null, character: { name: 'Mai', personality: null, voice: null, voice_style: null, describe: 'A girl in a yellow raincoat, 3D animated' } }));
    expect(host.of('job.failed')).toEqual([]);
    expect(characters.picked).toBeNull();
    expect(characters.described).toBe('A girl in a yellow raincoat, 3D animated');
    expect(host.events).toEqual(['submit_intent', 'real-click', 'job.submitted', 'job.character_saved']);
    expect(host.of('job.character_saved')[0]).toMatchObject({ flow_character_id: CHARACTER_ID, name: 'Mai' });
  });

  it('uploads the portrait on the new-character page and the body into the Body slot, with no prompt', async () => {
    const characters = new FakeCharacters();
    const served = (slot: string, file_name: string) => ({ file_url: `http://127.0.0.1:8787/jobs/char-1/upload-file?slot=${slot}`, file_name, mime: 'image/png' });
    await runClickJob(
      page,
      host,
      spec({
        source: null,
        character: { name: 'Mai', personality: null, voice: null, voice_style: null, portrait_file: served('portrait', 'mai-face.png'), body_file: served('body', 'mai-body.png') },
      }),
    );
    expect(host.of('job.failed')).toEqual([]);
    expect(characters.uploads).toEqual(['portrait:mai-face.png', 'body:mai-body.png']);
    // Nothing was described, picked or drawn: no real click at all.
    expect(characters.described).toBeNull();
    expect(characters.picked).toBeNull();
    expect(characters.views).toEqual([]);
    expect(host.events).toEqual(['submit_intent', 'job.submitted', 'job.status', 'job.character_saved']);
    expect(characters.saved).toHaveLength(1);
    expect(host.of('job.character_saved')[0]).toMatchObject({ flow_character_id: CHARACTER_ID, name: 'Mai', views: ['body'] });
  });

  it('uploads a portrait alone and still draws an asked body view', async () => {
    const characters = new FakeCharacters();
    bodyClicks();
    const portrait_file = { file_url: 'http://127.0.0.1:8787/jobs/char-1/upload-file?slot=portrait', file_name: 'mai-face.png', mime: 'image/png' };
    await runClickJob(page, host, spec({ source: null, character: { name: 'Mai', personality: null, voice: null, voice_style: null, portrait_file, views: ['body'], body_prompt: 'Full body' } }));
    expect(host.of('job.failed')).toEqual([]);
    expect(characters.uploads).toEqual(['portrait:mai-face.png']);
    expect(characters.views).toEqual(['Full body']);
    expect(host.of('job.character_saved')[0]).toMatchObject({ views: ['body'] });
  });

  it('draws no extra view unless asked', async () => {
    const characters = new FakeCharacters();
    await runClickJob(page, host, spec());
    expect(characters.views).toEqual([]);
    expect(host.of('job.character_saved')[0]).toMatchObject({ views: [] });
  });

  it('trashes its draft when Flow never draws a view', async () => {
    const characters = new FakeCharacters();
    // Flow takes the press but never adds the picture.
    bodyClicks();
    document.addEventListener('click', (event) => (event.target as HTMLElement).id === 'go' && event.stopImmediatePropagation(), true);
    await runClickJob(page, host, spec({ character: { name: 'Mai', personality: null, voice: null, voice_style: null, views: ['body'], body_prompt: 'Full body' } }));
    expect(host.of('job.failed')[0]!.message).toMatch(/did not draw the body picture/);
    expect(characters.trashed).toEqual([CHARACTER_ID]);
  });

  it('starts a new character when the project already lists some', async () => {
    const characters = new FakeCharacters([{ id: newId(), name: 'Bim' }]);
    await runClickJob(page, host, spec({ character: { name: 'Mai', personality: null, voice: null, voice_style: null } }));
    expect(host.of('job.failed')).toEqual([]);
    expect(characters.saved).toEqual([{ name: 'Mai', personality: '', voice: null, style: '' }]);
  });

  it('records nothing and picks nothing when the server refuses the intent', async () => {
    const characters = new FakeCharacters();
    host.decision = { allowed: false, reason: 'paused' };
    await runClickJob(page, host, spec());
    expect(characters.picked).toBeNull();
    expect(host.events).toEqual(['submit_intent']);
  });

  it('attaches a Flow character from the picker Characters tab and an image by its title', async () => {
    // The sidebar's Characters entry has the tab's name and comes first: it must not be pressed.
    new FakeCharacters([{ id: CHARACTER_ID, name: 'Mai' }]);
    document.body.prepend(document.querySelector('[aria-label="accessibility_new Characters"]')!);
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
    expect(location.pathname).toBe(`/project/${PROJECT_ID}`);
    expect(flow.submissions[0]?.attached).toEqual(['ingredient:Mai Character', `ingredient:${MAI.title}`]);
  });

  it('moves the named character with the given id to the trash, skipping a namesake', async () => {
    const keep = '11111111-2222-4333-8444-555555555555';
    const stray = '66666666-7777-4888-8999-aaaaaaaaaaaa';
    const characters = new FakeCharacters([
      { id: keep, name: 'Mai' },
      { id: stray, name: 'Mai' },
    ]);
    await runClickJob(page, host, spec({ source: null, character: { name: 'Mai', personality: null, voice: null, voice_style: null, discard_id: stray } }));
    expect(host.of('job.failed')).toEqual([]);
    expect(characters.trashed).toEqual([stray]);
    expect(characters.cards).toEqual([{ id: keep, name: 'Mai' }]);
    expect(host.of('job.character_discarded')).toEqual([{ type: 'job.character_discarded', job_id: 'char-1', flow_character_id: stray }]);
    // The intent is recorded once, right before the trash (never for the namesake).
    expect(host.events.filter((e) => e === 'submit_intent')).toHaveLength(1);
  });

  it('moves its own draft to the trash when a step fails after the pick', async () => {
    const characters = new FakeCharacters();
    await runClickJob(page, host, spec({ character: { name: 'Mai', personality: null, voice: 'Zephyr', voice_style: null } }));
    expect(characters.trashed).toEqual([CHARACTER_ID]);
    expect(host.of('job.failed')[0]!.message).toContain(`The draft character (${CHARACTER_ID}) was moved to Flow's trash`);
  });

  it('does not report a character whose name Flow lost when Done was pressed', async () => {
    new FakeCharacters();
    // Flow clears the name on Done and stays on the page.
    document.addEventListener(
      'click',
      (event) => {
        if ((event.target as HTMLElement).id === 'done') document.querySelector<HTMLInputElement>('[aria-label="Character name"]')!.value = '';
      },
      true,
    );
    await runClickJob(page, host, spec());
    expect(host.of('job.character_saved')).toEqual([]);
    expect(host.of('job.failed')[0]!.message).toMatch(/After Done the character does not carry the name "Mai"/);
  });

  it('types @mentions of Flow characters as mention chips and attaches only the rest as ingredients', async () => {
    flow.characters = ['Mai', 'Bim'];
    await runClickJob(
      page,
      host,
      spec({
        job_id: 'scene-2',
        kind: 'image',
        prompt: '@Mai waves to @Bim from the balcony, email me@example.com later',
        model_label: 'Nano Banana 2.1',
        source: null,
        character: null,
        ingredients: [
          { name: 'Mai', title: 'Mai', media_id: null, character: true },
          { name: 'Bim', title: 'Bim', media_id: null, character: true },
          { name: 'Lighthouse', title: MAI.title, media_id: MAI.id },
        ],
      }),
    );
    expect(host.of('job.failed')).toEqual([]);
    expect(flow.submissions[0]?.attached).toEqual([`ingredient:${MAI.title}`, 'mention:Mai Character', 'mention:Bim Character']);
    expect(flow.submissions[0]?.prompt).toBe('Mai waves to Bim from the balcony, email me@example.com later');
    expect(host.of('job.downloaded')).toHaveLength(1);
  });

  it("accepts the space Flow puts after a mention chip, also before \"'s\" and a full stop", async () => {
    flow.characters = ['Mai', 'Bim'];
    flow.behaviour.mentionSpace = true;
    await runClickJob(
      page,
      host,
      spec({
        job_id: 'scene-3',
        kind: 'image',
        prompt: "Close shot of @Mai's and @Bim's hands folding paper, then a wave to @Mai.",
        model_label: 'Nano Banana 2.1',
        source: null,
        character: null,
        ingredients: [
          { name: 'Mai', title: 'Mai', media_id: null, character: true },
          { name: 'Bim', title: 'Bim', media_id: null, character: true },
        ],
      }),
    );
    expect(host.of('job.failed')).toEqual([]);
    expect(flow.submissions[0]?.attached).toEqual(['mention:Mai Character', 'mention:Bim Character', 'mention:Mai Character']);
    expect(host.of('job.downloaded')).toHaveLength(1);
  });
});

