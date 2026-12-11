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
  /** Still rendering: the tile shows this percentage and no picture. */
  rendering?: number;
  /** Rejected: the tile holds Flow's error tile, whose text (`failed`) names no failure word (seen 09/12). */
  errorTile?: boolean;
  /** A video result: the picker lists it as "<title> Video", an image as "<title> Image". */
  video?: boolean;
  /** An earlier version of the image with this id: the grid shows only the newest, its History lists both (seen 11/12). */
  under?: string;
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

/** Flow's signed picture URL for a media id at a size: the part before "=" names the picture. */
const thumbnail = (id: string, size: number) => `https://flow.google.com/asb/fake-${id}=s${size}-rw`;
const radio = (group: string, name: string, checked = false) =>
  `<button role="radio" data-group="${group}" aria-label="${name}" aria-checked="${checked}"></button>`;

export class FakeFlow {
  private static current: FakeFlow | null = null;
  /** Listeners on window/document live until the next fake replaces this one. */
  private readonly listeners = new AbortController();
  media: Media[];
  readonly log: string[] = [];
  readonly downloads: string[] = [];
  /** The size options of the result download menu, and the ones pressed. */
  downloadSizes = ['1K Original size', '2K Upscaled', 'Original size (720p)'];
  readonly pickedSizes: string[] = [];
  /** Results whose detail page was opened, in order. */
  readonly opened: string[] = [];
  submissions: { prompt: string; settings: Record<string, string>; attached: string[]; length: string; model: string }[] = [];
  agentMessages: string[] = [];
  /** Flow characters of the project, listed under the picker's Characters tab. */
  characters: string[] = [];
  attached: string[] = [];
  model = 'Nano Banana 2.1';
  pending: { at: number; make: () => void }[] = [];
  now = 0;
  /** What the next generation produces. */
  behaviour: {
    delayMs: number;
    fail?: string;
    restrictAfterSubmit?: string;
    agentSkip?: number[];
    agentExtra?: string;
    agentReply?: string;
    /** Render time of each next submit in turn (then `delayMs`): several generations render at once. */
    delays?: number[];
    /** Failure text by prompt, for generations that fail while others succeed. */
    failPrompts?: Record<string, string>;
    /** Prompts whose failure Flow shows as an error tile (seen 09/12) instead of "warning Failed …". */
    errorTilePrompts?: string[];
    /** Show a rendering tile (a percentage, no picture) at the top of the grid right after a submit, like Flow. */
    renderingTiles?: boolean;
    /**
     * Draw results as Flow's grid tiles (seen 08/12): a rendering tile is
     * labelled with the prompt and shows a percentage over a blurred picture;
     * when done the same element gets the media id and a short title.
     */
    tileLayout?: boolean;
    /** With `tileLayout`: done tiles are video tiles, with no media id on the page (seen 04/12). */
    videoTiles?: boolean;
    /** Put a space after each mention chip, as Flow does (seen 10/12). */
    mentionSpace?: boolean;
    /** Name picker options "<title> Image" / "<title> Video", as Flow's All tab does. */
    pickerKinds?: boolean;
    /** With `acceptUploads`: Flow holds the file behind its "Rights to use this image" dialog until "I agree". */
    rightsDialog?: boolean;
    /** A detail page draws its prompt box this long after its URL changes (seen 11/12: only the title box after 0.8 s). */
    detailComposerLateMs?: number;
    /** A detail page shows its prompt box only once its "edit Edit" toolbar button is pressed (seen 11/12). */
    detailEditButton?: boolean;
    /** A detail page lists the image's versions in a History; selecting one makes the stack show it (seen 11/12). */
    stacks?: boolean;
  } = {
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
        if (e.key === 'Escape') {
          this.$('#settings').hidden = true;
          // The frame picker closes only on an Escape from inside it (seen 11/12).
          const slot = this.$('#picker').dataset.slot;
          const frame = slot === 'start' || slot === 'end';
          if (!frame || this.$('#picker').contains(e.target as Node)) this.$('#picker').hidden = true;
        }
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
          <button role="menuitem">Nano Banana 2.1</button><button role="menuitem">Nano Banana 3</button><button role="menuitem">Omni 1.2 Flash</button>
        </div>
      </div>
      <flow-agent-panel id="agent" hidden>
        <button aria-label="Open session history"></button>
        <button id="agent-close" aria-label="Close" hidden></button>
        <flow-chat-view><div class="messages-list" id="agent-log"></div></flow-chat-view>
        <div id="agent-box" role="textbox" contenteditable="true" aria-label="Describe your goal"></div>
      </flow-agent-panel>
      <nav>dashboard All media accessibility_new Characters movie Scenes</nav>
      <div id="picker" hidden><div><button id="tab-all" role="tab" aria-selected="true">dashboard All</button><button role="tab">image Images</button><button id="tab-chars" role="tab" aria-selected="false">accessibility_new Characters</button></div><input aria-label="Search assets"><div id="options" role="listbox" aria-label="Asset list"></div><button id="add" aria-label="Add to prompt" hidden></button></div>
      <div id="menu" role="menu" hidden></div>
      <div id="notice"></div>`;
    this.renderGrid();
    this.wire();
  }

  private tileInner(m: Media): string {
    if (m.rendering !== undefined) return `<img alt="Generating"><span>${m.rendering}%</span>`;
    if (m.errorTile) return `<flow-error-tile><div><span>${m.failed ?? ''}</span></div></flow-error-tile>`;
    if (m.failed) return `<span>warning</span><span>Failed</span><span>${m.failed}</span><button aria-label="refresh">refresh</button>`;
    if (this.behaviour.videoTiles) return `<img data-fake-id="${m.id}" alt="Generated video thumbnail" width="${m.width}" height="${m.height}"><button aria-label="More options" data-media="${m.id}"></button>`;
    return `<img data-media-id="${m.id}" src="${thumbnail(m.id, 512)}" alt="${m.title}" width="${m.width}" height="${m.height}"><button aria-label="More options" data-media="${m.id}"></button>`;
  }

  private tileHtml(m: Media): string {
    const label = m.rendering !== undefined ? m.prompt : m.title;
    return `<flow-grid-tile-container data-fake="${m.id}" aria-label="${label}">${this.tileInner(m)}</flow-grid-tile-container>`;
  }

  /** A new project opens with the Agent as a side panel and no Flow Agent toggle (seen 09/12). */
  openAgentSidePanel(): void {
    this.$('#agent').hidden = false;
    this.$('#agent-close').hidden = false;
    this.$('#agent-toggle').hidden = true;
    this.$('#agent-toggle').setAttribute('aria-pressed', 'true');
    this.$('#box').hidden = true;
  }

  /** Draw the whole grid again (new elements), as Flow may after a navigation. */
  redrawGrid(): void {
    this.refreshGrid();
  }

  /** Media ids of the images attached as ingredients, as the picker resolved them. */
  ingredientIds: string[] = [];
  /** Media ids of the frames attached to the Start and End slots, as the picker resolved their titles. */
  framed: string[] = [];

  private onGrid(): Media[] {
    return this.media.filter((m) => !m.under);
  }

  private renderGrid(): void {
    if (this.behaviour.tileLayout) {
      this.$('#grid').innerHTML = this.onGrid().map((m) => this.tileHtml(m)).join('');
      return;
    }
    this.$('#grid').innerHTML = this.onGrid()
      .map((m) =>
        m.rendering !== undefined
          ? `<div class="tile"><a href="/project/${PROJECT_ID}/edit/${m.id}"><span>${m.rendering}%</span></a>
          <button aria-label="More options" data-media="${m.id}"></button></div>`
          : m.failed && this.behaviour.renderingTiles
            ? `<div class="tile"><a href="/project/${PROJECT_ID}/edit/${m.id}"><span>${m.failed}</span></a>
          <button aria-label="More options" data-media="${m.id}"></button></div>`
            : `<div class="tile">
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
    if (!media) this.$('#detail').innerHTML = ''; // Flow removes the detail page on leaving it
    if (media) {
      this.$('#detail').innerHTML = `<h1>${media.title}</h1><p>${media.prompt}</p>
        <img alt="${media.title}" width="${media.width}" height="${media.height}">
        ${'<img alt="Ingredient image" width="64" height="64">'.repeat(media.ingredients)}
        ${media.failed ? `<span>${media.failed}</span>` : ''}`;
    }
    const late = this.behaviour.detailComposerLateMs;
    if (media && this.behaviour.detailEditButton) {
      this.$('#composer').hidden = true;
      this.$('#detail').insertAdjacentHTML('beforeend', '<button id="detail-edit" aria-label="edit Edit" data-rect="20,20,60,24"></button>');
      this.$('#detail-edit').addEventListener('click', () => {
        this.log.push('detail-edit');
        this.$('#composer').hidden = false;
      });
    }
    if (media && late) {
      this.$('#composer').hidden = true;
      this.later(() => (this.$('#composer').hidden = false), late);
    }
    if (media && this.behaviour.stacks) this.renderHistory(media);
  }

  /** The detail page's History since 11/12: every version of a stack by media id; the selected one is what the grid shows. */
  private renderHistory(media: Media): void {
    const top = media.under ? this.media.find((m) => m.id === media.under)! : media;
    const stack = [...this.media.filter((m) => m.under === top.id), top];
    const shown = () => stack.find((m) => !m.under)!;
    const html = () =>
      stack
        .map((v) => `<flow-tile-container class="high-emphasis${v === shown() ? ' selected' : ''}"><img data-media-id="${v.id}" alt="Tile displaying a user's image"></flow-tile-container>`)
        .join('');
    this.$('#detail').insertAdjacentHTML('beforeend', `<div role="region" aria-label="History" id="history">${html()}</div>`);
    this.$('#history').addEventListener('click', (event) => {
      const picked = this.media.find((m) => m.id === (event.target as HTMLElement).getAttribute('data-media-id'));
      if (!picked) return;
      for (const v of stack) v.under = v === picked ? undefined : picked.id;
      this.$('#history').innerHTML = html();
      this.refreshGrid(); // the stack's tile now shows this version
      this.log.push(`version:${picked.id}`);
    });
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
        const frames = this.checked('mode') === 'videocam Video' && this.checked('sub') === 'crop_free Frames';
        this.$('#slot-start').hidden = this.$('#slot-end').hidden = !frames;
        // Video → Frames shows the Start/End slots in place of "Add ingredients" (seen 11/12).
        this.$('[aria-label="Add ingredients to the prompt box"]').hidden = frames;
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
      const open = this.$('#agent-toggle').getAttribute('aria-pressed') !== 'true';
      this.log.push(open ? 'agent-open' : 'agent-close');
      this.$('#agent').hidden = !open;
      if (!open) this.$('#agent-log').replaceChildren(); // Flow drops the chat from the page when the panel closes (seen 11/12)
      this.$('#agent-toggle').setAttribute('aria-pressed', String(open));
      this.$('#box').hidden = open; // the agent chat takes over the prompt label
    });
    this.$('#agent-close').addEventListener('click', () => {
      // Closing the side panel leaves the Agent on in the composer, with its toggle back (seen 09/12).
      this.log.push('agent-side-close');
      this.$('#agent').hidden = true;
      this.$('#agent-close').hidden = true;
      this.$('#agent-toggle').hidden = false;
      this.$('#agent-toggle').setAttribute('aria-pressed', 'true');
    });
    this.$('#box').addEventListener('input', () => {
      this.$<HTMLButtonElement>('#submit').disabled = !this.$('#box').textContent?.trim();
      // Typing "@" opens the asset picker to make a mention (seen 04/12).
      if (this.$('#box').textContent?.endsWith('@')) openPicker('mention');
    });
    this.$('#agent-box').addEventListener('input', () => {
      if (this.$('#agent-box').textContent?.endsWith('@')) openPicker('mention');
    });
    // An image option shows the grid tile's picture at another size (seen 11/12): same URL up to "=".
    const showOptions = (entries: { name: string; id?: string }[]) => {
      this.$('#options').innerHTML = entries
        .map(({ name, id }) => `<button role="option" aria-label="${name}"${id ? ` data-id="${id}"><img src="${thumbnail(id, 96)}" alt="">` : '>'}</button>`)
        .join('');
      this.$('#options').querySelectorAll('button').forEach((o) =>
        o.addEventListener('click', () => {
          this.$('#picker').dataset.choice = o.getAttribute('aria-label') ?? '';
          this.$('#picker').dataset.choiceId = o.dataset.id ?? '';
          this.$('#add').hidden = false;
        }),
      );
    };
    // The picker reopens on the tab used last (seen 09/12).
    const showTab = (tab: 'all' | 'chars') => {
      this.$('#tab-all').setAttribute('aria-selected', String(tab === 'all'));
      this.$('#tab-chars').setAttribute('aria-selected', String(tab === 'chars'));
      const kind = (m: Media) => (this.behaviour.pickerKinds ? ` ${m.video ? 'Video' : 'Image'}` : '');
      showOptions(tab === 'chars' ? this.characters.map((name) => ({ name: `${name} Character` })) : this.onGrid().map((m) => ({ name: `${m.title}${kind(m)}`, id: m.id })));
    };
    const openPicker = (slot: string) => {
      this.$('#picker').hidden = false;
      this.$('#picker').dataset.slot = slot;
      showTab(this.$('#tab-chars').getAttribute('aria-selected') === 'true' ? 'chars' : 'all');
    };
    this.$('#tab-all').addEventListener('click', () => showTab('all'));
    this.$('#tab-chars').addEventListener('click', () => showTab('chars'));
    doc.querySelector('[aria-label="Add ingredients to the prompt box"]')?.addEventListener('click', () => openPicker('ingredient'));
    this.$('#slot-start').addEventListener('click', () => openPicker('start'));
    this.$('#slot-end').addEventListener('click', () => openPicker('end'));
    this.$('#add').addEventListener('click', () => {
      const slot = this.$('#picker').dataset.slot ?? '';
      const choice = this.$('#picker').dataset.choice ?? '';
      this.attached.push(`${slot}:${choice}`);
      if (slot === 'start' || slot === 'end') this.framed.push(this.$('#picker').dataset.choiceId ?? '');
      if (slot === 'ingredient') this.ingredientIds.push(this.$('#picker').dataset.choiceId ?? '');
      if (slot === 'mention') {
        // The "@" becomes a mention chip in place, and the character an ingredient.
        const box = ['#box', '#agent-box'].map((id) => this.$(id)).find((el) => el.textContent?.endsWith('@')) ?? this.$('#box');
        const last = [...box.childNodes].reverse().find((node) => node.nodeType === 3 && node.textContent?.endsWith('@'));
        if (last) last.textContent = (last.textContent ?? '').slice(0, -1);
        box.insertAdjacentHTML('beforeend', `<span data-mention-id="m-${choice}" contenteditable="false">${choice.replace(/ Character$/, '')}</span>${this.behaviour.mentionSpace ? ' ' : ''}`);
      }
      this.$('#chips').insertAdjacentHTML('beforeend', '<img alt="Ingredient image" width="40" height="40">');
      if (slot === 'start' || slot === 'end') this.$(`#slot-${slot}`).hidden = true;
      this.$('#picker').hidden = true;
      this.$('#add').hidden = true;
    });
    doc.addEventListener('click', (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      const tilePicture = this.behaviour.tileLayout ? target.closest('flow-grid-tile-container img[data-media-id], flow-grid-tile-container img[data-fake-id]') : null;
      if (tilePicture?.hasAttribute('data-uploading')) return; // a tile still uploading opens nothing
      if (tilePicture) {
        const id = tilePicture.getAttribute('data-media-id') ?? tilePicture.getAttribute('data-fake-id') ?? '';
        this.opened.push(id);
        history.pushState({}, '', `/project/${PROJECT_ID}/edit/${id}`);
        this.renderView();
        return;
      }
      const link = target.closest('a[href*="/edit/"]');
      if (link) {
        event.preventDefault();
        this.opened.push(/\/edit\/([0-9a-f-]{36})/.exec(link.getAttribute('href') ?? '')?.[1] ?? '');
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
        this.$('#menu').innerHTML = this.downloadSizes.map((size) => `<button role="menuitem" data-media="${id}">${size}</button>`).join('');
        return;
      }
      if (target.getAttribute('role') === 'menuitem' && this.downloadSizes.includes(target.textContent ?? '')) {
        this.downloads.push(target.dataset.media ?? '');
        this.pickedSizes.push(target.textContent ?? '');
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
    // An image edit closes the prompt box with the text still in it (seen 11/12); elsewhere the box is cleared.
    if (isDetail && this.behaviour.detailEditButton) this.$('#composer').hidden = true;
    else this.$('#box').textContent = '';
    submit.disabled = true;
    const portrait = this.checked('aspect') === 'crop_9_16 9:16';
    const ingredients = this.attached.length;
    this.attached = [];
    this.$('#chips').innerHTML = '';
    if (this.behaviour.restrictAfterSubmit) this.$('#notice').textContent = this.behaviour.restrictAfterSubmit;
    const delay = this.behaviour.delays?.shift() ?? this.behaviour.delayMs;
    const fail = this.behaviour.failPrompts?.[prompt] ?? this.behaviour.fail;
    const result = { prompt, title: `Result ${this.media.length}`, width: portrait ? 768 : 1376, height: portrait ? 1376 : 768, ingredients };
    if (this.behaviour.renderingTiles) {
      const tile = this.add({ ...result, rendering: 37 });
      this.later(() => {
        delete tile.rendering;
        if (fail) tile.failed = fail;
        if (fail && this.behaviour.errorTilePrompts?.includes(prompt)) tile.errorTile = true;
        const element = this.behaviour.tileLayout ? this.doc.querySelector(`[data-fake="${tile.id}"]`) : null;
        if (element) {
          // Flow updates the tile in place.
          element.setAttribute('aria-label', tile.title);
          element.innerHTML = this.tileInner(tile);
        } else {
          this.refreshGrid();
        }
      }, delay);
    } else {
      this.later(() => this.add({ ...result, ...(fail ? { failed: fail } : {}) }), delay);
    }
  }

  /** A real Enter in the Flow Agent chat. */
  realEnter(): void {
    // A trusted Enter reaches the focused element; fakes that only trust real keys listen for this.
    this.doc.activeElement?.dispatchEvent(new Event('real-enter'));
    const box = this.$('#agent-box');
    const message = box.innerText || box.textContent || '';
    if (this.$('#agent').hidden || !message.trim()) return;
    this.agentMessages.push(message);
    box.textContent = '';
    // Rows as Flow's side panel draws them (seen 11/12): the sent message, then the agent's replies.
    const row = (who: 'user' | 'agent', text: string) => {
      const el = this.doc.createElement('div');
      el.className = `message-row ${who}-row`;
      el.textContent = text;
      this.$('#agent-log').append(el);
    };
    row('user', message);
    row('agent', 'I will generate the images using your exact prompts.');
    const prompts = [...message.matchAll(/^P\d+ \[[^\]]*\]: (.+)$/gm)].map((m) => m[1] ?? '');
    this.later(() => {
      prompts.forEach((prompt, i) => {
        if (this.behaviour.agentSkip?.includes(i)) return;
        const refs = /\[references: (.*?)\]/.exec(message.split('\n').find((l) => l.endsWith(prompt)) ?? '')?.[1];
        this.add({ prompt, title: `Agent ${i + 1}`, width: 768, height: 1376, ingredients: refs ? refs.split('", "').length : 0 });
      });
      if (this.behaviour.agentExtra) this.add({ prompt: this.behaviour.agentExtra, title: 'Extra', width: 768, height: 1376, ingredients: 0 });
      row('agent', this.behaviour.agentReply ?? `I've generated all ${prompts.length} images.`);
    });
  }

  /**
   * Give the page a file input that takes uploads (needs `tileLayout`). Like
   * Flow (seen 10/12), an upload first shows a tile with a temporary id that
   * opens nothing, replaced after `delayMs` by the finished file's tile under a new id.
   */
  acceptUploads(): void {
    this.doc.body.insertAdjacentHTML('beforeend', '<input id="file-input" type="file" hidden>');
    const input = this.$<HTMLInputElement>('#file-input');
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) this.takeUpload(file.name);
    });
  }

  /** Flow taking a file from its upload input. */
  private takeUpload(name: string): void {
    const start = () => {
      const temporary = newId();
      this.$('#grid').insertAdjacentHTML(
        'afterbegin',
        `<flow-grid-tile-container data-fake="${temporary}"><img data-media-id="${temporary}" data-uploading alt="${name}" width="341" height="512"></flow-grid-tile-container>`,
      );
      this.later(() => {
        this.doc.querySelector(`[data-fake="${temporary}"]`)?.remove();
        this.add({ prompt: '', title: name, width: 341, height: 512, ingredients: 0 });
      });
    };
    if (!this.behaviour.rightsDialog) {
      start();
      return;
    }
    this.doc.body.insertAdjacentHTML(
      'beforeend',
      '<div id="rights" role="dialog"><h2>Rights to use this image</h2><p>Make sure you have the necessary rights to any content or files that you upload.</p><button id="rights-cancel">Cancel</button><button id="rights-agree">I agree</button></div>',
    );
    this.$('#rights-agree').addEventListener('click', () => {
      this.$('#rights').remove();
      start();
    });
    this.$('#rights-cancel').addEventListener('click', () => this.$('#rights').remove());
  }

  add(media: Omit<Media, 'id'>): Media {
    const item: Media = { id: newId(), ...media };
    this.media.unshift(item);
    if (this.behaviour.tileLayout) this.$('#grid').insertAdjacentHTML('afterbegin', this.tileHtml(item));
    else this.refreshGrid();
    return item;
  }

  /** Draw the grid again, keeping it hidden while a detail page is open. */
  private refreshGrid(): void {
    this.renderGrid();
    if (!this.$('#detail').hidden) this.$('#grid').hidden = true;
  }

  private later(make: () => void, delayMs = this.behaviour.delayMs): void {
    this.pending.push({ at: this.now + delayMs, make });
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
