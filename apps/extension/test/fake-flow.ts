// Test-only stand-in for the Flow project page, built from the controls the
// 03/12 spike observed (aria-labels, radios, /edit/<uuid> links, "Ingredient
// image" thumbnails). It reacts to scripted presses like the real UI does for
// settings and menus, and only generates when the test host performs a "real"
// click or key press, mirroring Flow ignoring scripted Generate events.
import type { ExtensionMessage } from '@scenewright/shared';
import type { Clock } from '../src/flow/flow-page.js';
import type { Decision, DownloadResult, DriverHost, RealInputResult } from '../src/content/driver-host.js';

export const PROJECT_ID = '72da1ed2-b6c8-4b31-aae9-fecaf509cf67';
export const PROJECT_URL = `https://flow.google.com/project/${PROJECT_ID}`;

export interface Media {
  id: string;
  prompt: string;
  title: string;
  width: number;
  height: number;
  ingredients: number;
  failed?: string;
}

let counter = 0;
export const newId = (): string => `${(++counter).toString(16).padStart(8, '0')}-aaaa-4bbb-8ccc-${'d'.repeat(12)}`;

/** Make layout visible to the drivers: hidden subtrees get an empty box, the rest a fixed one. */
export function installLayout(): void {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const hidden = this.closest('[hidden]') !== null;
    const [x, y, w, h] = hidden ? [0, 0, 0, 0] : (this.getAttribute('data-rect') ?? '10,10,100,30').split(',').map(Number);
    return { x, y, width: w, height: h, left: x, top: y, right: x! + w!, bottom: y! + h!, toJSON: () => ({}) } as DOMRect;
  };
}

const radio = (group: string, name: string, checked = false) =>
  `<button role="radio" data-group="${group}" aria-label="${name}" aria-checked="${checked}"></button>`;

export class FakeFlow {
  private static current: FakeFlow | null = null;
  /** Listeners on window/document live until the next fake replaces this one. */
  private readonly listeners = new AbortController();
  media: Media[];
  readonly log: string[] = [];
  readonly downloads: string[] = [];
  submissions: { prompt: string; settings: Record<string, string>; attached: string[]; length: string; model: string }[] = [];
  agentMessages: string[] = [];
  /** Flow characters of the project, listed under the picker's Characters tab. */
  characters: string[] = [];
  attached: string[] = [];
  model = 'Nano Banana 2.1';
  pending: { at: number; make: () => void }[] = [];
  now = 0;
  /** What the next generation produces. */
  behaviour: { delayMs: number; fail?: string; restrictAfterSubmit?: string; agentSkip?: number[]; agentExtra?: string; agentReply?: string } = {
    delayMs: 30_000,
  };

  constructor(
    private readonly doc: Document,
    existing: Media[] = [],
  ) {
    FakeFlow.current?.listeners.abort();
    FakeFlow.current = this;
    this.media = [...existing];
    history.replaceState({}, '', `/project/${PROJECT_ID}`);
    this.render();
    const signal = this.listeners.signal;
    window.addEventListener('popstate', () => this.renderView(), { signal });
    doc.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') this.$('#settings').hidden = true;
      },
      { signal },
    );
  }

  $<T extends HTMLElement = HTMLElement>(selector: string): T {
    const el = this.doc.querySelector<T>(selector);
    if (!el) throw new Error(`fake flow: ${selector} missing`);
    return el;
  }

  private render(): void {
    this.doc.body.innerHTML = `
      <header><button aria-label="Home"></button><input aria-label="Editable text" value="Harbor Tales"></header>
      <main id="grid"></main>
      <section id="detail" hidden></section>
      <section id="composer">
        <div id="chips"></div>
        <button aria-label="Add ingredients to the prompt box"></button>
        <button id="slot-start" aria-label="Start" hidden></button>
        <button id="slot-end" aria-label="End" hidden></button>
        <div id="box" role="textbox" contenteditable="true" aria-label="What do you want to create?" data-rect="100,700,600,40"></div>
        <button id="trigger" aria-label="Settings trigger">Nano Banana 2.1 crop_9_16 x1</button>
        <button id="agent-toggle" aria-label="Flow Agent" aria-pressed="false"></button>
        <button id="submit" aria-label="Start generation" type="submit" disabled data-rect="710,705,32,32"></button>
      </section>
      <div id="settings" hidden>
        ${radio('mode', 'image Image')}${radio('mode', 'videocam Video', true)}
        ${radio('sub', 'crop_free Frames')}${radio('sub', 'chrome_extension Ingredients', true)}
        ${radio('aspect', 'crop_16_9 16:9', true)}${radio('aspect', 'crop_9_16 9:16')}
        ${radio('res', '360p info')}${radio('res', '720p', true)}
        <input aria-label="Length" value="4">
        ${radio('n', 'x1', true)}${radio('n', 'x2')}${radio('n', 'x3')}${radio('n', 'x4')}
        <button id="family" aria-label="Select model family">Nano Banana 2.1</button>
        <div id="models" role="menu" hidden>
          <button role="menuitem">Nano Banana 2.1</button><button role="menuitem">Nano Banana Pro</button><button role="menuitem">Omni 1.2 Flash</button>
        </div>
      </div>
      <aside id="agent" hidden>
        <button aria-label="Open session history"></button>
        <div id="agent-log" role="log"></div>
        <div id="agent-box" role="textbox" contenteditable="true" aria-label="Describe your goal"></div>
      </aside>
      <div id="picker" hidden><div><button role="tab">image Images</button><button id="tab-chars" role="tab">accessibility_new Characters</button></div><input aria-label="Search assets"><div id="options" role="listbox" aria-label="Asset list"></div><button id="add" aria-label="Add to prompt" hidden></button></div>
      <div id="menu" role="menu" hidden></div>
      <div id="notice"></div>`;
    this.renderGrid();
    this.wire();
  }

  private renderGrid(): void {
    this.$('#grid').innerHTML = this.media
      .map(
        (m) => `<div class="tile">
          <a href="/project/${PROJECT_ID}/edit/${m.id}"><img alt="Tile displaying a user's image" width="${m.width}" height="${m.height}"></a>
          ${m.failed ? `<span>${m.failed}</span>` : ''}
          <button aria-label="More options" data-media="${m.id}"></button></div>`,
      )
      .join('');
    // A stale video thumbnail like the one the spike mistook for a result.
    this.$('#grid').insertAdjacentHTML('beforeend', '<div class="tile"><img alt="Generated video thumbnail" width="512" height="288"></div>');
  }

  private renderView(): void {
    const id = /\/edit\/([0-9a-f-]{36})/.exec(location.pathname)?.[1];
    const media = this.media.find((m) => m.id === id);
    this.$('#grid').hidden = !!media;
    this.$('#detail').hidden = !media;
    if (media) {
      this.$('#detail').innerHTML = `<h1>${media.title}</h1><p>${media.prompt}</p>
        <img alt="${media.title}" width="${media.width}" height="${media.height}">
        ${'<img alt="Ingredient image" width="64" height="64">'.repeat(media.ingredients)}
        ${media.failed ? `<span>${media.failed}</span>` : ''}`;
    }
  }

  private wire(): void {
    const doc = this.doc;
    this.$('#trigger').addEventListener('click', () => {
      this.log.push('settings');
      this.$('#settings').hidden = !this.$('#settings').hidden;
    });
    doc.querySelectorAll<HTMLElement>('[role="radio"]').forEach((el) =>
      el.addEventListener('click', () => {
        doc.querySelectorAll(`[data-group="${el.dataset.group}"]`).forEach((r) => r.setAttribute('aria-checked', 'false'));
        el.setAttribute('aria-checked', 'true');
        this.$('#slot-start').hidden = this.$('#slot-end').hidden = !(this.checked('mode') === 'videocam Video' && this.checked('sub') === 'crop_free Frames');
      }),
    );
    this.$('#family').addEventListener('click', () => (this.$('#models').hidden = false));
    this.$('#models').querySelectorAll('button').forEach((b) =>
      b.addEventListener('click', () => {
        this.model = b.textContent ?? '';
        this.$('#family').textContent = this.model;
        this.$('#trigger').textContent = `${this.model} x1`;
        this.$('#models').hidden = true;
      }),
    );
    this.$('#agent-toggle').addEventListener('click', () => {
      const open = this.$('#agent').hidden;
      this.log.push(open ? 'agent-open' : 'agent-close');
      this.$('#agent').hidden = !open;
      this.$('#agent-toggle').setAttribute('aria-pressed', String(open));
      this.$('#box').hidden = open; // the agent chat takes over the prompt label
    });
    this.$('#box').addEventListener('input', () => {
      this.$<HTMLButtonElement>('#submit').disabled = !this.$('#box').textContent?.trim();
      // Typing "@" opens the asset picker to make a mention (seen 04/12).
      if (this.$('#box').textContent?.endsWith('@')) openPicker('mention');
    });
    this.$('#agent-box').addEventListener('input', () => {
      if (this.$('#agent-box').textContent?.endsWith('@')) openPicker('mention');
    });
    const showOptions = (names: string[]) => {
      this.$('#options').innerHTML = names.map((name) => `<button role="option" aria-label="${name}"></button>`).join('');
      this.$('#options').querySelectorAll('button').forEach((o) =>
        o.addEventListener('click', () => {
          this.$('#picker').dataset.choice = o.getAttribute('aria-label') ?? '';
          this.$('#add').hidden = false;
        }),
      );
    };
    const openPicker = (slot: string) => {
      this.$('#picker').hidden = false;
      this.$('#picker').dataset.slot = slot;
      showOptions(this.media.map((m) => m.title));
    };
    this.$('#tab-chars').addEventListener('click', () => showOptions(this.characters.map((name) => `${name} Character`)));
    doc.querySelector('[aria-label="Add ingredients to the prompt box"]')?.addEventListener('click', () => openPicker('ingredient'));
    this.$('#slot-start').addEventListener('click', () => openPicker('start'));
    this.$('#slot-end').addEventListener('click', () => openPicker('end'));
    this.$('#add').addEventListener('click', () => {
      const slot = this.$('#picker').dataset.slot ?? '';
      const choice = this.$('#picker').dataset.choice ?? '';
      this.attached.push(`${slot}:${choice}`);
      if (slot === 'mention') {
        // The "@" becomes a mention chip in place, and the character an ingredient.
        const box = ['#box', '#agent-box'].map((id) => this.$(id)).find((el) => el.textContent?.endsWith('@')) ?? this.$('#box');
        const last = [...box.childNodes].reverse().find((node) => node.nodeType === 3 && node.textContent?.endsWith('@'));
        if (last) last.textContent = (last.textContent ?? '').slice(0, -1);
        box.insertAdjacentHTML('beforeend', `<span data-mention-id="m-${choice}" contenteditable="false">${choice.replace(/ Character$/, '')}</span>`);
      }
      this.$('#chips').insertAdjacentHTML('beforeend', '<img alt="Ingredient image" width="40" height="40">');
      if (slot === 'start' || slot === 'end') this.$(`#slot-${slot}`).hidden = true;
      this.$('#picker').hidden = true;
      this.$('#add').hidden = true;
    });
    doc.addEventListener('click', (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      const link = target.closest('a[href*="/edit/"]');
      if (link) {
        event.preventDefault();
        history.pushState({}, '', link.getAttribute('href') ?? '');
        this.renderView();
        return;
      }
      const more = target.closest<HTMLElement>('[aria-label="More options"]');
      if (more) {
        this.$('#menu').hidden = false;
        this.$('#menu').innerHTML = `<button role="menuitem" data-media="${more.dataset.media}">Download</button>`;
        return;
      }
      if (target.getAttribute('role') === 'menuitem' && target.textContent === 'Download') {
        const id = target.dataset.media ?? '';
        this.$('#menu').innerHTML = `<button role="menuitem" data-media="${id}">1K Original size</button><button role="menuitem" data-media="${id}">2K Upscaled</button><button role="menuitem" data-media="${id}">Original size (720p)</button>`;
        return;
      }
      if (target.getAttribute('role') === 'menuitem' && /Original size/.test(target.textContent ?? '')) {
        this.downloads.push(target.dataset.media ?? '');
        this.$('#menu').hidden = true;
      }
    }, { signal: this.listeners.signal });
    this.doc.elementFromPoint = () => this.$('#submit');
  }

  checked(group: string): string {
    return this.doc.querySelector(`[data-group="${group}"][aria-checked="true"]`)?.getAttribute('aria-label') ?? '';
  }

  /** A real click on Generate (what chrome.debugger would deliver). */
  realClick(): void {
    const submit = this.$<HTMLButtonElement>('#submit');
    if (submit.disabled) return;
    const prompt = this.$('#box').textContent ?? '';
    const isDetail = !this.$('#detail').hidden;
    this.submissions.push({
      prompt,
      settings: { mode: this.checked('mode'), sub: this.checked('sub'), aspect: this.checked('aspect'), n: this.checked('n'), res: this.checked('res') },
      attached: [...this.attached],
      length: (this.doc.querySelector('[aria-label="Length"]') as HTMLInputElement).value,
      model: this.model,
    });
    this.$('#box').textContent = '';
    submit.disabled = true;
    const portrait = this.checked('aspect') === 'crop_9_16 9:16';
    const ingredients = this.attached.length;
    this.attached = [];
    this.$('#chips').innerHTML = '';
    if (this.behaviour.restrictAfterSubmit) this.$('#notice').textContent = this.behaviour.restrictAfterSubmit;
    this.later(() =>
      this.add({ prompt, title: `Result ${this.media.length}`, width: portrait ? 768 : 1376, height: portrait ? 1376 : 768, ingredients, ...(this.behaviour.fail ? { failed: this.behaviour.fail } : {}) }),
    );
    void isDetail;
  }

  /** A real Enter in the Flow Agent chat. */
  realEnter(): void {
    const box = this.$('#agent-box');
    const message = box.innerText || box.textContent || '';
    if (this.$('#agent').hidden || !message.trim()) return;
    this.agentMessages.push(message);
    box.textContent = '';
    this.$('#agent-log').insertAdjacentHTML('beforeend', '<p>I will generate the images using your exact prompts.</p>');
    const prompts = [...message.matchAll(/^P\d+ \[[^\]]*\]: (.+)$/gm)].map((m) => m[1] ?? '');
    this.later(() => {
      prompts.forEach((prompt, i) => {
        if (this.behaviour.agentSkip?.includes(i)) return;
        const refs = /\[references: (.*?)\]/.exec(message.split('\n').find((l) => l.endsWith(prompt)) ?? '')?.[1];
        this.add({ prompt, title: `Agent ${i + 1}`, width: 768, height: 1376, ingredients: refs ? refs.split('", "').length : 0 });
      });
      if (this.behaviour.agentExtra) this.add({ prompt: this.behaviour.agentExtra, title: 'Extra', width: 768, height: 1376, ingredients: 0 });
      this.$('#agent-log').insertAdjacentHTML('beforeend', `<p>${this.behaviour.agentReply ?? `I've generated all ${prompts.length} images.`}</p>`);
    });
  }

  add(media: Omit<Media, 'id'>): Media {
    const item = { id: newId(), ...media };
    this.media.unshift(item);
    if (this.$('#detail').hidden) this.renderGrid();
    else {
      this.renderGrid();
      this.$('#grid').hidden = true;
    }
    return item;
  }

  private later(make: () => void): void {
    this.pending.push({ at: this.now + this.behaviour.delayMs, make });
  }

  /** Advance virtual time, firing due generations. */
  tick(ms: number): void {
    this.now += ms;
    const due = this.pending.filter((p) => p.at <= this.now);
    this.pending = this.pending.filter((p) => p.at > this.now);
    for (const p of due) p.make();
  }
}

/** In-memory DriverHost that records every message and real input. */
export class TestHost implements DriverHost {
  readonly sent: ExtensionMessage[] = [];
  readonly events: string[] = [];
  decision: Decision = { allowed: true, reason: null };
  /** Runs while the server is deciding on an intent (e.g. Flow shows a warning meanwhile). */
  duringDecision: (() => void) | null = null;
  clickResult: RealInputResult = { ok: true };
  aborted = false;
  readonly clock: Clock;

  constructor(private readonly flow: FakeFlow) {
    this.clock = {
      now: () => flow.now,
      sleep: async (ms: number) => {
        flow.tick(ms);
        // Let happy-dom deliver queued events (popstate) like a real wait would.
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    };
  }

  send(message: ExtensionMessage): void {
    this.sent.push(message);
    this.events.push(message.type);
  }
  submitIntent(message: Extract<ExtensionMessage, { type: 'job.submit_intent' }>): Promise<Decision> {
    this.sent.push(message);
    this.events.push('submit_intent');
    this.duringDecision?.();
    return Promise.resolve(this.decision);
  }
  sendIntent(message: Extract<ExtensionMessage, { type: 'batch.send_intent' }>): Promise<Decision> {
    this.sent.push(message);
    this.events.push('send_intent');
    this.duringDecision?.();
    return Promise.resolve(this.decision);
  }
  realClick(): Promise<RealInputResult> {
    this.events.push('real-click');
    if (this.clickResult.ok) this.flow.realClick();
    return Promise.resolve(this.clickResult);
  }
  realKey(): Promise<RealInputResult> {
    this.events.push('real-key');
    if (this.clickResult.ok) this.flow.realEnter();
    return Promise.resolve(this.clickResult);
  }
  readonly downloadKinds: string[] = [];
  async download(media: 'image' | 'video', start: () => Promise<void>): Promise<DownloadResult> {
    this.downloadKinds.push(media);
    const before = this.flow.downloads.length;
    await start();
    const id = this.flow.downloads[before];
    return id ? { ok: true, path: `/Users/me/Downloads/${id}.png` } : { ok: false, error: 'no download' };
  }
  fetchUpload(): Promise<ArrayBuffer> {
    return Promise.resolve(new Uint8Array([1, 2, 3]).buffer);
  }
  isAborted(): boolean {
    return this.aborted;
  }
  of<T extends ExtensionMessage['type']>(type: T): Extract<ExtensionMessage, { type: T }>[] {
    return this.sent.filter((m): m is Extract<ExtensionMessage, { type: T }> => m.type === type);
  }
}
