import { normalizePrompt, type FlowAspect, type ObservedMedia, type RestrictionKind } from '@scenewright/shared';
import {
  CONTROL_SELECTOR,
  TEXTBOX_SELECTOR,
  appendInto,
  boxText,
  findAll,
  isChecked,
  isDisabled,
  isVisible,
  nameOf,
  press,
  textOf,
  typeInto,
} from './dom.js';
import type { FlowLabels } from './labels.js';
import { promptAsShown, promptForms, splitMentions, withoutMentionSigns } from '@scenewright/shared';

/**
 * The fixed "This site is protected by ... and the Google Privacy Policy and
 * Terms of Service apply." notice in Flow's footer (seen 04/12). The service is
 * not named here: the extension never refers to it.
 */
const PROTECTION_NOTICE = /This site is protected by \S+ and the Google Privacy Policy and Terms of Service apply\.?/gi;
/**
 * A UUID-shaped key for a grid tile that shows no media id (video tiles, seen
 * 04/12). It only has to tell tiles apart on one page; once opened, the tile
 * is known by its detail page's edit id.
 */
function tileKey(src: string): string {
  const parts = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b].map((seed) => {
    let h = seed >>> 0;
    for (let i = 0; i < src.length; i += 1) h = Math.imul(h ^ src.charCodeAt(i), 0x01000193) >>> 0;
    return h.toString(16).padStart(8, '0');
  });
  const hex = parts.join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** A Flow media id. */
const MEDIA_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** One result in Flow's grid (seen 04/12); its aria-label is Flow's title for the result. */
const TILE_SELECTOR = 'flow-grid-tile-container';
/** What a tile holds once Flow rejected its generation (seen 09/12, an Omni video); its text may name no failure word. */
const ERROR_TILE_SELECTOR = 'flow-error-tile';

export class FlowUiError extends Error {
  override name = 'FlowUiError';
}

export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Time source; tests pass a virtual clock so waits finish instantly. */
export interface Clock {
  sleep(ms: number): Promise<void>;
  now(): number;
}

const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"], [role="option"], button, [role="button"], a[href]';

/**
 * Read and operate the visible Flow UI of one document. Everything goes
 * through visible controls found by role and label; nothing touches page
 * scripts, network requests or reCAPTCHA.
 */
/** A listed result is no longer on the page (the grid shows only part of the project at a time). */
export class ResultGoneError extends FlowUiError {}

/** Pressing a result did not open its detail page (an upload's tile while the file is still going up, seen 10/12). */
export class DetailNotOpenedError extends FlowUiError {}

export class FlowPage {
  /** The detail page this page opened, and the grid media id it was opened for. */
  private opened: { url: string; mediaId: string } | null = null;
  /** What Flow's Add media menu showed in the last upload that had no file input (for the job's error). */
  lastUploadMenu: string | null = null;
  /** Edit id of each opened tile that shows no media id, to its tile key: such a result is reopened by its tile. */
  private readonly tileOfEditId = new Map<string, string>();

  constructor(
    readonly doc: Document,
    readonly labels: FlowLabels,
    private readonly clock: Clock,
  ) {}

  private sleep(ms: number): Promise<void> {
    return this.clock.sleep(ms);
  }

  get href(): string {
    return this.doc.location?.href ?? '';
  }

  private bodyText(): string {
    return textOf(this.doc.body);
  }

  /** The visible text of the page without the text of result tiles. */
  private textOutsideTiles(): string {
    if (!this.doc.querySelector(TILE_SELECTOR)) return this.bodyText();
    const parts: string[] = [];
    const walker = this.doc.createTreeWalker(this.doc.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.parentElement?.closest(TILE_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) parts.push(node.textContent ?? '');
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  /** "unusual activity", a captcha or an extension warning anywhere on the page. */
  /**
   * A Flow warning shown for the page. Text inside a result tile is left out:
   * since 08/12 Flow also shows "unusual activity" as the failure of one
   * generation, on its tile, and that tile stays in the grid. Such a failure
   * belongs to the job of that tile (reported as its failure, which pauses
   * the queue once); seen anywhere else it is a warning for the whole page.
   */
  restriction(): { kind: RestrictionKind; text: string } | null {
    // Flow's footer always carries the standard protection notice; it is not a challenge.
    const text = this.textOutsideTiles().replace(PROTECTION_NOTICE, ' ');
    for (const kind of ['unusual_activity', 'captcha', 'extension_warning'] as const) {
      const match = this.labels.restriction[kind].exec(text);
      if (match) {
        return { kind, text: text.slice(Math.max(0, match.index - 120), match.index + 200) };
      }
    }
    return null;
  }

  /** True on the project's grid page or one of its result pages. */
  onProject(projectUrl: string): boolean {
    const href = this.href.split(/[?#]/)[0] ?? '';
    return href === projectUrl || href.startsWith(`${projectUrl}/`);
  }

  onDetailPage(): string | null {
    return this.labels.editLink.exec(this.doc.location?.pathname ?? '')?.[1] ?? null;
  }

  /** On a character page: the character's id, or '' on a page without one (a new character); null elsewhere. */
  onCharacterPage(): string | null {
    const match = this.labels.character.page.exec(this.doc.location?.pathname ?? '');
    if (!match) return null;
    return match[1] && MEDIA_ID.test(match[1]) ? match[1] : '';
  }

  async waitFor<T>(probe: () => T | null | undefined | false, timeoutMs: number, stepMs = 250): Promise<T | null> {
    const deadline = this.clock.now() + timeoutMs;
    for (;;) {
      const value = probe();
      if (value) return value;
      if (this.clock.now() >= deadline) return null;
      await this.sleep(stepMs);
    }
  }

  /** Flow says the account has no credits left (a banner; image models still work at 0 credits). */
  outOfCredits(): boolean {
    return this.labels.outOfCredits.test(this.bodyText());
  }

  /** Whether the page shows a control matching `pattern` (settings differ between models). */
  offers(selector: string, pattern: RegExp): boolean {
    return findAll(this.doc, selector, pattern).length > 0;
  }

  /** The one visible control matching `pattern`; the error names what is visible instead. */
  one(selector: string, pattern: RegExp, what: string): HTMLElement {
    const hits = findAll(this.doc, selector, pattern);
    if (hits.length !== 1) {
      // Name what is there, so a label Flow changed can be read off the job's error.
      const seen = [...this.doc.querySelectorAll(selector)].filter(isVisible).map((el) => JSON.stringify(nameOf(el).slice(0, 60)));
      const visible = seen.length ? `; visible: ${[...new Set(seen)].slice(0, 8).join(', ')}` : '; nothing visible';
      throw new FlowUiError(`${what}: expected 1 match, found ${hits.length}${hits.length === 0 ? visible : ''}`);
    }
    return hits[0] as HTMLElement;
  }

  // ------------------------------------------------------------ Flow Agent panel

  agentToggle(): HTMLElement | null {
    return findAll(this.doc, CONTROL_SELECTOR, this.labels.agentToggle)[0] ?? null;
  }

  agentPanelOpen(): boolean {
    const toggle = this.agentToggle();
    return (toggle !== null && isChecked(toggle)) || findAll(this.doc, CONTROL_SELECTOR, this.labels.agentPanelMarker).length > 0;
  }

  /**
   * The close button of the Agent side panel: the one "Close" that shares a
   * container with the panel's marker, so a "Close" of any other dialog is never pressed.
   */
  agentPanelCloseButton(): HTMLElement | null {
    const marker = findAll(this.doc, CONTROL_SELECTOR, this.labels.agentPanelMarker)[0];
    for (let box = marker?.parentElement ?? null; box && box !== this.doc.body; box = box.parentElement) {
      const hits = findAll(box, CONTROL_SELECTOR, this.labels.agentPanelClose);
      if (hits.length === 1) return hits[0]!;
      if (hits.length > 1) return null;
    }
    return null;
  }

  /** Open or close the Flow Agent panel and wait until it has the wanted state. */
  async setAgentPanel(open: boolean): Promise<void> {
    if (this.agentPanelOpen() === open) return;
    if (!open && !this.agentToggle()) {
      // The side panel (no toggle on the page): close it, which shows the toggle again.
      const close = this.agentPanelCloseButton();
      if (!close) throw new FlowUiError('Flow Agent button not found, and the Agent panel has no Close button');
      press(close);
      await this.waitFor(() => this.agentToggle() !== null || !this.agentPanelOpen(), 5000);
      if (!this.agentPanelOpen()) return;
    }
    const toggle = this.agentToggle();
    if (!toggle) throw new FlowUiError('Flow Agent button not found');
    press(toggle);
    const ok = await this.waitFor(() => this.agentPanelOpen() === open, 5000);
    if (!ok) throw new FlowUiError(`Flow Agent panel did not ${open ? 'open' : 'close'}`);
  }

  /**
   * Flow Agent's own words, never the rest of the page (seen 11/12): the agent rows of the side
   * panel's chat, or, with the agent in the composer, the reply line of its card (a live region).
   * The sent message is left out: its prompts could read as a reply.
   */
  agentPanelText(): string {
    const rows = [...this.doc.querySelectorAll<HTMLElement>('flow-agent-panel flow-chat-view .agent-row')].filter(isVisible);
    const replies = rows.length ? rows : [...this.doc.querySelectorAll<HTMLElement>('flow-creative-agent-prompt-box [aria-live]')].filter(isVisible);
    return replies.map((el) => textOf(el)).join(' ');
  }

  // ------------------------------------------------------------ composer

  /** Whether a prompt box is on the page (it renders a moment after the tab loads). */
  hasComposer(): boolean {
    return findAll(this.doc, TEXTBOX_SELECTOR, this.labels.composerTextbox).length > 0;
  }

  composer(): HTMLElement {
    return this.one(TEXTBOX_SELECTOR, this.labels.composerTextbox, 'Prompt box');
  }

  composerText(): string {
    return boxText(this.composer());
  }

  async clearComposer(): Promise<void> {
    const clear = findAll(this.doc, CONTROL_SELECTOR, this.labels.clearPrompt)[0];
    if (clear) {
      press(clear);
      await this.sleep(500);
    }
    if (this.composerText()) typeInto(this.composer(), '');
    if (this.composerText()) throw new FlowUiError('Prompt box still has a draft');
  }

  async typePrompt(prompt: string): Promise<void> {
    typeInto(this.composer(), prompt);
    await this.sleep(400);
    if (this.composerText() !== normalizePrompt(prompt)) throw new FlowUiError('Prompt box does not hold the prompt');
  }

  /**
   * Type a prompt whose `@<name>` parts mention Flow characters: text is typed
   * piece by piece and each mention is made the way a person makes it (type
   * "@", pick "<name> Character", "Add to prompt"), which inserts a mention
   * chip in place and attaches the character (seen 04/12 for Omni 1.2 Flash
   * and Veo 3.1 Lite). Expects an empty prompt box.
   */
  async typePromptWithMentions(prompt: string, characters: readonly string[]): Promise<void> {
    const parts = splitMentions(prompt, characters);
    if (!parts.some((part) => 'mention' in part)) return this.typePrompt(promptAsShown(prompt, characters));
    for (const part of parts) {
      if ('text' in part) {
        appendInto(this.composer(), withoutMentionSigns(part.text));
        await this.sleep(200);
        continue;
      }
      await this.attachAsset(() => appendInto(this.composer(), '@'), part.mention, { character: true });
      await this.sleep(300);
    }
    const chips = this.composer().querySelectorAll('[data-mention-id]').length;
    const wanted = parts.filter((part) => 'mention' in part).length;
    if (chips !== wanted) throw new FlowUiError(`Prompt box holds ${chips} character mention(s), expected ${wanted}`);
    // As shown, with or without the space Flow puts after each mention chip.
    const shown = this.composerText();
    if (!promptForms(prompt, characters).slice(1).some((form) => shown === normalizePrompt(form))) {
      throw new FlowUiError(`Prompt box does not hold the prompt; it reads "${shown.slice(0, 200)}"`);
    }
  }

  /** The Generate button next to the prompt box (result cards can carry buttons with the same name). */
  submitButton(): HTMLElement {
    const box = this.composer().getBoundingClientRect();
    const buttons = findAll(this.doc, CONTROL_SELECTOR, this.labels.submitButton);
    if (!buttons.length) throw new FlowUiError('Generate button not found');
    const distance = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return Math.hypot(r.x - box.right, r.y - box.bottom);
    };
    return buttons.sort((a, b) => distance(a) - distance(b))[0] as HTMLElement;
  }

  /**
   * Where a real click on Generate must land. Called after the debugger is
   * attached, because Chrome's infobar shifts the page. Throws if the button
   * is disabled, covered or the settings panel is still open.
   */
  submitRect(): PageRect {
    if (this.settingsOpen()) throw new FlowUiError('Settings panel is open; not clicking');
    const button = this.submitButton();
    if (isDisabled(button)) throw new FlowUiError('Generate button is disabled');
    const r = button.getBoundingClientRect();
    const hit = this.doc.elementFromPoint?.(r.x + r.width / 2, r.y + r.height / 2);
    if (!hit || !(hit === button || button.contains(hit))) throw new FlowUiError(`Generate button is covered by ${describeElement(hit)}`);
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }

  /** Where a real click on a detail page's Download button must land; throws if it is disabled or covered. */
  downloadRect(): PageRect {
    const button = this.one(CONTROL_SELECTOR, this.labels.downloadMedia, 'Download media button');
    if (isDisabled(button)) throw new FlowUiError('Download button is disabled');
    const r = button.getBoundingClientRect();
    const hit = this.doc.elementFromPoint?.(r.x + r.width / 2, r.y + r.height / 2);
    if (!hit || !(hit === button || button.contains(hit))) throw new FlowUiError('Download button is covered');
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }

  // ------------------------------------------------------------ settings

  settingsOpen(): boolean {
    return findAll(this.doc, '[role="radio"]', this.labels.mode.image).length > 0;
  }

  async openSettings(): Promise<void> {
    if (this.settingsOpen()) return;
    press(this.one(CONTROL_SELECTOR, this.labels.settingsTrigger, 'Settings button'));
    if (await this.waitFor(() => this.settingsOpen(), 3000)) return;
    // Seen 08/12 right after a collect pass: the first press did not open it. Press once more.
    press(this.one(CONTROL_SELECTOR, this.labels.settingsTrigger, 'Settings button'));
    if (!(await this.waitFor(() => this.settingsOpen(), 3000))) throw new FlowUiError('Settings panel did not open');
  }

  async closeSettings(): Promise<void> {
    if (!this.settingsOpen()) return;
    this.doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    if (await this.waitFor(() => !this.settingsOpen(), 1000)) return;
    press(this.one(CONTROL_SELECTOR, this.labels.settingsTrigger, 'Settings button'));
    if (!(await this.waitFor(() => !this.settingsOpen(), 2000))) throw new FlowUiError('Settings panel stayed open');
  }

  /** Select a settings radio and confirm it is checked. */
  async choose(pattern: RegExp, what: string): Promise<void> {
    const radio = this.one('[role="radio"]', pattern, what);
    if (!isChecked(radio)) {
      press(radio);
      await this.sleep(500);
    }
    if (!isChecked(this.one('[role="radio"]', pattern, what))) throw new FlowUiError(`${what} did not get selected`);
  }

  /** Seconds shown in the settings summary ("Video · 720p · 6s …"), or null when it shows none. */
  private summarySeconds(): number | null {
    const summary = findAll(this.doc, CONTROL_SELECTOR, this.labels.settingsTrigger)[0];
    const match = summary ? /(?:^|\D)(\d+)s\b/.exec(textOf(summary)) : null;
    return match ? Number(match[1]) : null;
  }

  /**
   * Set the video length. Flow's control is a range slider whose value is a
   * position, not seconds (seen 04/12: 0-12 for Omni's 3-15 s), so the
   * position is corrected from the seconds the settings summary then shows.
   * A plain number box takes the seconds directly.
   */
  async setLength(seconds: number): Promise<void> {
    const input = this.one('input', this.labels.lengthInput, 'Length') as HTMLInputElement;
    const set = async (value: number) => {
      typeInto(input, String(value));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.blur();
      await this.sleep(400);
    };
    if (input.type !== 'range' || this.summarySeconds() === null) {
      await set(seconds);
      if (Number(input.value) !== seconds) throw new FlowUiError(`Length did not change to ${seconds}`);
      return;
    }
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    let position = Number(input.value);
    let shown = this.summarySeconds();
    let slope = 1; // seconds per slider step, learnt from the first move
    for (let attempt = 0; attempt < 4 && shown !== seconds; attempt += 1) {
      const next = Math.min(max, Math.max(min, Math.round(position + (seconds - (shown ?? seconds)) / slope)));
      if (next === position) break;
      await set(next);
      const now = (await this.waitFor(() => {
        const value = this.summarySeconds();
        return value !== shown ? value : null;
      }, 2000)) ?? this.summarySeconds();
      if (now !== null && shown !== null && now !== shown) slope = (now - shown) / (next - position) || 1;
      position = next;
      shown = now;
    }
    if (shown !== seconds) {
      throw new FlowUiError(`Length shows ${shown ?? '?'}s, not ${seconds}s (slider ${min}-${max} at ${position})`);
    }
  }

  modelLabel(): string {
    return textOf(this.one(CONTROL_SELECTOR, this.labels.settingsTrigger, 'Settings button'));
  }

  /**
   * Pick the aspect ratio: a radio in video mode, a menu ("Aspect ratio: 9:16",
   * entries such as "9:16 Stories") in image mode since Flow's 07/12 build.
   */
  async chooseAspect(aspect: FlowAspect): Promise<void> {
    if (this.offers('[role="radio"]', this.labels.aspect[aspect])) return this.choose(this.labels.aspect[aspect], `Aspect ${aspect}`);
    const menu = findAll(this.doc, CONTROL_SELECTOR, this.labels.aspectMenu)[0];
    if (!menu) throw new FlowUiError(`Aspect ${aspect}: no aspect radio or aspect menu found`);
    const current = () => nameOf(findAll(this.doc, CONTROL_SELECTOR, this.labels.aspectMenu)[0] ?? menu).replace(this.labels.aspectMenu, '');
    if (current() === aspect) return;
    press(menu);
    const item = await this.waitFor(() => findAll(this.doc, MENU_ITEM_SELECTOR, this.labels.aspectItem[aspect]).filter((el) => el !== menu)[0], 3000);
    if (!item) throw new FlowUiError(`Aspect ${aspect} not offered in the aspect menu`);
    press(item);
    await this.sleep(500);
    if (current() !== aspect) throw new FlowUiError(`Aspect menu shows "${current()}", expected ${aspect}`);
  }

  /**
   * Select the first of `labels` (the wanted model, then its fallbacks) that
   * Flow's model menu offers, and return it. Flow drops and adds models
   * (Nano Banana Pro gone, Nano Banana 3 new, seen 10/12).
   */
  async chooseModel(labels: readonly string[]): Promise<string> {
    const family = findAll(this.doc, CONTROL_SELECTOR, this.labels.modelFamily)[0];
    if (!family) throw new FlowUiError('Model picker not found');
    const wanted = labels[0];
    if (wanted === undefined) throw new FlowUiError('No model to choose');
    if (textOf(family).includes(wanted)) return wanted;
    press(family);
    const named = (label: string) => findAll(this.doc, MENU_ITEM_SELECTOR, new RegExp(`(^|\\s)${escapeRegExp(label)}(\\s|$)`)).filter((el) => el !== family)[0];
    // The menu lists its models together: the first offered in order of preference wins.
    const found = await this.waitFor(() => labels.map((label) => ({ label, option: named(label) })).find((entry) => entry.option) ?? null, 3000);
    if (!found?.option) {
      throw new FlowUiError(`Model "${labels[0]}" not offered${labels.length > 1 ? ` (nor ${labels.slice(1).map((l) => `"${l}"`).join(', ')})` : ''}`);
    }
    const label = found.label;
    press(found.option);
    await this.sleep(500);
    // The settings button no longer names the model (seen 04/12): confirm it on the picker itself.
    const chosen = findAll(this.doc, CONTROL_SELECTOR, this.labels.modelFamily)[0];
    if (chosen && !textOf(chosen).includes(label)) throw new FlowUiError(`Model picker shows "${textOf(chosen)}", expected "${label}"`);
    return label;
  }

  /** Credit cost Flow shows for the current settings, or null if it shows none. */
  visibleCost(): number | null {
    const match = this.labels.creditCost.exec(this.bodyText());
    return match ? Number(match[1]) : null;
  }

  // ------------------------------------------------------------ attachments

  private pickerOpen(): boolean {
    return (
      findAll(this.doc, '[role="listbox"]', this.labels.assetPickerList).length > 0 ||
      // In a project with no assets the picker opens on "All" with "No assets found." and no
      // list at all (seen 10/12); its search box is there either way.
      findAll(this.doc, TEXTBOX_SELECTOR, this.labels.assetSearch).length > 0 ||
      [...this.doc.querySelectorAll('h1, h2, h3, [role="heading"]')].some((el) => isVisible(el) && this.labels.assetPickerHeading.test(textOf(el)))
    );
  }

  /** The open picker: the dialog around its search box or asset list. */
  private pickerRoot(): Element | null {
    const inner =
      findAll(this.doc, TEXTBOX_SELECTOR, this.labels.assetSearch)[0] ??
      findAll(this.doc, '[role="listbox"]', this.labels.assetPickerList)[0] ??
      [...this.doc.querySelectorAll('h1, h2, h3, [role="heading"]')].find((el) => isVisible(el) && this.labels.assetPickerHeading.test(textOf(el)));
    const dialog = inner?.closest('[role="dialog"], dialog');
    if (dialog) return dialog;
    // The composer's picker is no dialog (seen 04/12): the nearest box around it that holds its tabs.
    for (let el = inner?.parentElement ?? null, up = 0; el && up < 10; el = el.parentElement, up += 1) {
      if (el.querySelector('[role="tab"]')) return el;
    }
    return null;
  }

  /**
   * Picker entries for a title; entries may add the media type ("<title> Image", seen 04/12).
   * A character entry never matches an image or video of the same title.
   */
  private pickerOptions(title: string, character = false): HTMLElement[] {
    const exact = new RegExp(`^${escapeRegExp(title)}${character ? '( Character)?' : '( (Image|Video))?'}$`);
    return findAll(this.doc, '[role="option"], [role="button"], button', exact);
  }

  /**
   * Attach an existing project asset by its Flow title through a picker
   * (ingredients or a frame slot), as Flow Kit's browser.js did: pick the
   * option, confirm with "Add to prompt" if Flow asks, wait for the picker to close.
   */
  /** Press what opens an asset picker and return the open picker (null when its box cannot be told apart). */
  async openPicker(opener: HTMLElement | (() => void)): Promise<Element | null> {
    const before = new Set(this.visibleNames());
    if (typeof opener === 'function') opener();
    else press(opener);
    if (!(await this.waitFor(() => this.pickerOpen(), 5000))) {
      // Name what the press opened, so the picker's labels can be read off the job's error.
      const appeared = this.visibleNames().filter((name) => !before.has(name));
      const shown = appeared.length ? appeared.slice(0, 15).map((n) => JSON.stringify(n.slice(0, 60))).join(', ') : 'nothing new';
      throw new FlowUiError(`Asset picker did not open; the press showed: ${shown}`);
    }
    return this.pickerRoot();
  }

  /** The composer's ingredient picker, opened. */
  async openComposerPicker(): Promise<Element | null> {
    // Flow keeps the last session's settings; Video → Frames shows Start/End slots and no
    // "Add ingredients" (seen 11/12), Image mode always shows it.
    if (findAll(this.doc, CONTROL_SELECTOR, this.labels.addIngredients).length === 0) {
      await this.openSettings();
      try {
        await this.choose(this.labels.mode.image, 'Image mode');
      } finally {
        await this.closeSettings();
      }
      await this.waitFor(() => findAll(this.doc, CONTROL_SELECTOR, this.labels.addIngredients).length > 0, 3000);
    }
    return this.openPicker(this.one(CONTROL_SELECTOR, this.labels.addIngredients, 'Add ingredients button'));
  }

  /** Close an open picker with Escape, then with its opener if Escape left it open. Returns whether it closed. */
  async closePicker(): Promise<boolean> {
    if (!this.pickerOpen()) return true;
    // The frame picker ("Select a frame image") closes only on an Escape from inside it; one sent to
    // the document leaves it open (seen 11/12). The composer's picker closes either way.
    const inside = this.pickerRoot()?.querySelector<HTMLElement>('[role="option"], [role="tab"], input') ?? this.pickerRoot();
    for (const target of [inside, this.doc]) {
      if (!target) continue;
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      if (await this.waitFor(() => !this.pickerOpen(), 2000)) return true;
    }
    const opener = findAll(this.doc, CONTROL_SELECTOR, this.labels.addIngredients)[0];
    if (opener) press(opener);
    return (await this.waitFor(() => !this.pickerOpen(), 3000)) === true;
  }

  async attachAsset(opener: HTMLElement | (() => void), title: string, options: { character?: boolean; mediaId?: string | null } = {}): Promise<void> {
    // Look inside the picker only: the sidebar's Characters entry has the same name and would leave the page.
    const picker = await this.openPicker(opener);
    try {
      await this.pickAsset(picker, title, options);
    } catch (error) {
      // Never leave a picker open over the page: the next job could not start (seen 11/12).
      await this.closePicker().catch(() => false);
      throw error;
    }
  }

  /**
   * The media id an option's thumbnail shows. Flow serves the same image to a grid tile and a
   * picker option from one URL that differs only in its size suffix ("…=s512-rw"), and the grid
   * tile carries the media id (seen 11/12). Null when no grid tile shows that image.
   */
  private optionMediaId(option: HTMLElement): string | null {
    const base = (src: string) => src.split('=')[0] ?? '';
    const img = option.querySelector('img');
    const src = img ? base(img.currentSrc || img.src) : '';
    if (!src) return null;
    const tile = [...this.doc.querySelectorAll<HTMLImageElement>('img[data-media-id]')].find((el) => base(el.currentSrc || el.src) === src);
    return tile?.getAttribute('data-media-id') ?? null;
  }

  private async pickAsset(picker: Element | null, title: string, options: { character?: boolean; mediaId?: string | null }): Promise<void> {
    const tabOf = (pattern: RegExp) =>
      picker ? (findAll(picker, '[role="tab"]', pattern)[0] ?? findAll(picker, CONTROL_SELECTOR, pattern)[0]) : undefined;
    const isSelected = (tab: HTMLElement) => !tab.hasAttribute('aria-selected') || tab.getAttribute('aria-selected') === 'true';
    if (options.character) {
      // A Flow character is listed under the picker's Characters tab.
      const tab = tabOf(this.labels.pickerCharactersTab);
      if (!tab) throw new FlowUiError(`Asset "${title}": the picker has no Characters tab; visible: ${this.visibleNames().slice(0, 40).join(', ')}`);
      press(tab);
      if (!(await this.waitFor(() => isSelected(tab), 3000))) throw new FlowUiError(`Asset "${title}": the picker's Characters tab did not open`);
      await this.sleep(1000);
    } else {
      // The picker reopens on the tab used last; an image left under Characters is never found.
      const all = tabOf(this.labels.pickerAllTab);
      if (all && !isSelected(all)) {
        press(all);
        if (!(await this.waitFor(() => isSelected(all), 3000))) throw new FlowUiError(`Asset "${title}": the picker's All tab did not open`);
        await this.sleep(1000);
      }
    }
    let found = this.pickerOptions(title, options.character === true);
    const search = findAll(this.doc, TEXTBOX_SELECTOR, this.labels.assetSearch)[0];
    if (found.length === 0 && search) {
      // The list shows recent assets only; search for the title.
      typeInto(search, title);
      found = (await this.waitFor(() => {
        const found = this.pickerOptions(title, options.character === true);
        return found.length ? found : null;
      }, 5000)) ?? [];
    }
    if (found.length > 1 && !options.character) {
      // Ingredients and frames are images. Flow titles results itself, so a video can carry
      // the title of an image it was made near (seen 10/12): the All tab then lists both.
      const images = found.filter((option) => / Image$/.test(nameOf(option)));
      const notVideos = found.filter((option) => !/ Video$/.test(nameOf(option)));
      if (images.length === 1) found = images;
      else if (notVideos.length === 1) found = notVideos;
    }
    if (options.mediaId && !options.character && found.length > 0) {
      // Titles are Flow's own and repeat (a redone image keeps its prompt's title): pick by the image itself.
      const ids = found.map((option) => this.optionMediaId(option));
      const exact = found.filter((_, i) => ids[i] === options.mediaId);
      if (exact.length === 1) found = exact;
      else if (ids.some((id) => id !== null)) {
        throw new FlowUiError(
          `Asset "${title}": the picker does not list image ${options.mediaId} (it lists ${ids.map((id) => id ?? 'an unknown image').join(', ')}); an edit stack may show another version`,
        );
      }
    }
    if (found.length !== 1) {
      const seen =
        found.length === 0
          ? `; visible: ${this.visibleNames().slice(0, 40).join(', ')}`
          : ` (${found.map((option) => JSON.stringify(nameOf(option).slice(0, 80))).join(', ')})`;
      throw new FlowUiError(`Asset "${title}": expected 1 match, found ${found.length}${seen}`);
    }
    press(found[0] as HTMLElement);
    await this.sleep(500);
    if (this.pickerOpen()) {
      // "Add to prompt" in the composer's picker, "Add media" in the character page's.
      const confirm = await this.waitFor(
        () => findAll(this.doc, CONTROL_SELECTOR, this.labels.addToPrompt)[0] ?? findAll(this.doc, CONTROL_SELECTOR, this.labels.addMediaConfirm)[0],
        5000,
      );
      if (!confirm) throw new FlowUiError(`Asset "${title}" was not confirmed`);
      press(confirm);
    }
    if (!(await this.waitFor(() => !this.pickerOpen(), 5000))) throw new FlowUiError('Asset picker stayed open');
  }

  async attachIngredient(title: string, character = false, mediaId: string | null = null): Promise<void> {
    await this.attachAsset(this.one(CONTROL_SELECTOR, this.labels.addIngredients, 'Add ingredients button'), title, { character, mediaId });
  }

  async attachFrame(slot: 'start' | 'end', title: string, mediaId: string | null = null): Promise<void> {
    const pattern = slot === 'start' ? this.labels.frameStart : this.labels.frameEnd;
    await this.attachAsset(this.one(CONTROL_SELECTOR, pattern, `${slot} frame slot`), title, { mediaId });
    if (findAll(this.doc, CONTROL_SELECTOR, pattern).length) throw new FlowUiError(`Frame did not attach: ${slot}`);
  }

  // ------------------------------------------------------------ results grid

  /**
   * Media ids of results in document order (newest first in Flow's grid): from
   * the tile image's `data-media-id` (grid seen 04/12) or an `/edit/<uuid>` link
   * (grid seen 03/12).
   */
  resultIds(): string[] {
    const ids: string[] = [];
    const tiles = [...this.doc.querySelectorAll(TILE_SELECTOR)];
    if (tiles.length) {
      for (const tile of tiles) {
        const id = this.tileId(tile);
        if (id && !ids.includes(id)) ids.push(id);
      }
      return ids;
    }
    for (const el of this.doc.querySelectorAll<HTMLElement>('[data-media-id], a[href*="/edit/"]')) {
      const id = el.hasAttribute('data-media-id')
        ? MEDIA_ID.exec(el.getAttribute('data-media-id') ?? '')?.[0]
        : this.labels.editLink.exec(el.getAttribute('href') ?? '')?.[1];
      if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  /**
   * Results that carry a Flow media id: finished images (an image tile shows
   * no id while it is still generating) and older link results. Tiles keyed by
   * title (videos, pending tiles) are left out.
   */
  mediaIds(): string[] {
    const ids: string[] = [];
    for (const el of this.doc.querySelectorAll<HTMLElement>('[data-media-id], a[href*="/edit/"]')) {
      if (el.matches('a') && this.doc.querySelector(TILE_SELECTOR)) continue; // a detail page's strip
      const id = el.hasAttribute('data-media-id')
        ? MEDIA_ID.exec(el.getAttribute('data-media-id') ?? '')?.[0]
        : this.labels.editLink.exec(el.getAttribute('href') ?? '')?.[1];
      if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  newMediaIds(known: readonly string[]): string[] {
    const seen = new Set(known);
    return this.mediaIds().filter((id) => !seen.has(id));
  }

  newResultIds(known: readonly string[]): string[] {
    const seen = new Set(known);
    return this.resultIds().filter((id) => !seen.has(id));
  }

  failureTexts(): string[] {
    const texts: string[] = [];
    const walker = this.doc.createTreeWalker(this.doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? '').trim();
      if (text && this.labels.failure.test(text) && node.parentElement && isVisible(node.parentElement)) texts.push(text);
    }
    return texts;
  }

  /**
   * Results still rendering, never to be opened yet: a grid tile that shows a
   * percentage (seen 07/12: "NN%") or no picture at all. A tile that shows a
   * failure is done, not rendering.
   */
  pendingResultIds(): string[] {
    return this.resultIds().filter((id) => {
      const card = this.tileOf(id);
      if (!card) return false;
      if (this.failureIn(card)) return false;
      const text = card.textContent ?? '';
      return this.labels.percent.test(text) || !card.querySelector('img, video');
    });
  }

  /** Flow's failure text shown inside a result's own grid tile, or null when its tile shows none. */
  tileFailureText(mediaId: string): string | null {
    const card = this.tileOf(mediaId);
    return card ? this.failureIn(card) : null;
  }

  /**
   * The id of a grid tile, as `resultIds` lists it: the media id of an image
   * tile, else a key from its title (video tiles have no media id, seen 04/12).
   */
  tileId(tile: Element): string | null {
    return MEDIA_ID.exec(tile.querySelector('img')?.getAttribute('data-media-id') ?? '')?.[0] ?? this.keyOfTile(tile);
  }

  /**
   * The grid tile a submit just made: while it renders, Flow labels a new tile
   * with the prompt itself and shows a percentage; once done the tile gets its
   * media id and a short title, and stays the same element (seen 08/12). Only
   * tiles still rendering, not in `exclude`, and labelled exactly with one of
   * `prompts` (a mention may show as the bare name) qualify.
   */
  renderingTileFor(prompts: readonly string[], exclude: ReadonlySet<Element> = new Set()): Element | null {
    const wanted = new Set(prompts.map(normalizePrompt).filter(Boolean));
    if (!wanted.size) return null;
    return (
      [...this.doc.querySelectorAll(TILE_SELECTOR)].find(
        (tile) => !exclude.has(tile) && wanted.has(normalizePrompt(tile.getAttribute('aria-label') ?? '')) && this.tileState(tile).state === 'rendering',
      ) ?? null
    );
  }

  /**
   * What a tracked tile shows now: gone from the page (the grid was drawn
   * again), still rendering, or done with its id and any failure text.
   */
  tileState(tile: Element): { state: 'gone' } | { state: 'rendering'; percent: number | null } | { state: 'done'; id: string | null; failure: string | null } {
    if (!tile.isConnected) return { state: 'gone' };
    const failure = this.failureIn(tile);
    if (failure) return { state: 'done', id: this.tileId(tile), failure };
    // A percentage shows until the result is done, 100% included (seen 08/12); a tile with no picture at all is not done either.
    const percent = this.labels.percent.exec(tile.textContent ?? '');
    const hasPicture = tile.querySelector('img, video') !== null;
    if (percent || !hasPicture) return { state: 'rendering', percent: percent ? Math.min(100, Number(percent[1])) : null };
    return { state: 'done', id: this.tileId(tile), failure: null };
  }

  /** When a tile or card shows a failure, all its text (the reason may sit apart from "Failed"); else null. */
  private failureIn(card: Element): string | null {
    if (card.querySelector(ERROR_TILE_SELECTOR)) return textOf(card).slice(0, 1000) || 'Flow shows an error tile';
    const walker = this.doc.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? '').trim();
      if (text && this.labels.failure.test(text) && node.parentElement && isVisible(node.parentElement)) return textOf(card).slice(0, 1000) || text;
    }
    return null;
  }

  /** The grid tile or card holding a result, else the element that opens it. */
  private tileOf(mediaId: string): Element | null {
    const element = this.resultElement(mediaId);
    return element?.closest(TILE_SELECTOR) ?? this.cardFor(mediaId) ?? element;
  }

  progressPercent(): number | null {
    const match = this.labels.percent.exec(this.bodyText());
    return match ? Math.min(100, Number(match[1])) : null;
  }

  /** The element that opens a result: its tile image, or its `/edit/<uuid>` link. */
  private resultElement(mediaId: string): HTMLElement | null {
    if (!MEDIA_ID.test(mediaId)) return null;
    const tile = this.tileOfEditId.get(mediaId);
    if (tile && tile !== mediaId) return this.resultElement(tile);
    return (
      this.doc.querySelector<HTMLElement>(`[data-media-id="${mediaId}"]`) ??
      this.doc.querySelector<HTMLAnchorElement>(`a[href*="/edit/${mediaId}"]`) ??
      [...this.doc.querySelectorAll(TILE_SELECTOR)]
        .find((tile) => !tile.querySelector('img[data-media-id]') && this.keyOfTile(tile) === mediaId)
        ?.querySelector<HTMLElement>('img, video') ??
      null
    );
  }

  /**
   * Key of a tile that shows no media id: its title and its place among tiles
   * with the same title. Flow re-signs tile image URLs when the grid is shown
   * again, so the image cannot name the tile; the title stays.
   */
  private keyOfTile(tile: Element): string | null {
    const title = tile.getAttribute('aria-label')?.trim();
    if (!title) return null;
    const same = [...this.doc.querySelectorAll(TILE_SELECTOR)].filter((t) => t.getAttribute('aria-label')?.trim() === title);
    return tileKey(`${title}#${same.indexOf(tile)}`);
  }

  /**
   * Keys of grid tiles without a media id that share their title with another
   * tile. Such a key depends on the tile's place among them, so it moves to
   * another result when a newer one gets the same title (seen 09/12): a known
   * or skipped key says nothing about which result it names now.
   */
  ambiguousTileIds(): string[] {
    const tiles = [...this.doc.querySelectorAll(TILE_SELECTOR)].filter((tile) => !tile.querySelector('img[data-media-id]'));
    const count = new Map<string, number>();
    for (const tile of tiles) {
      const title = tile.getAttribute('aria-label')?.trim();
      if (title) count.set(title, (count.get(title) ?? 0) + 1);
    }
    return tiles
      .filter((tile) => (count.get(tile.getAttribute('aria-label')?.trim() ?? '') ?? 0) > 1)
      .map((tile) => this.keyOfTile(tile))
      .filter((id): id is string => id !== null);
  }

  /** Flow's title for a result, from its grid tile's label; null when the tile has none. */
  tileTitle(mediaId: string): string | null {
    return this.resultElement(mediaId)?.closest(TILE_SELECTOR)?.getAttribute('aria-label')?.trim() || null;
  }

  /** The grid card holding a result: its tile, else the nearest ancestor of its link that has a "More options" button. */
  cardFor(mediaId: string): HTMLElement | null {
    const element = this.resultElement(mediaId);
    const tile = element?.closest<HTMLElement>(TILE_SELECTOR);
    if (tile) return tile;
    let node: HTMLElement | null = element;
    for (let depth = 0; node && depth < 8; depth += 1, node = node.parentElement) {
      if (findAll(node, CONTROL_SELECTOR, this.labels.moreOptions).length) return node;
    }
    return null;
  }

  // ------------------------------------------------------------ detail page

  /** Open a result's /edit/<uuid> page through its link (navigation, not generation). */
  async openDetail(mediaId: string): Promise<void> {
    if (this.detailMediaId() === mediaId) return;
    // The grid re-renders now and then; give a listed result a moment to be back.
    const element = await this.waitFor(() => this.resultElement(mediaId), 3000);
    if (!element) throw new ResultGoneError(`Result ${mediaId} is not on the page`);
    const before = this.onDetailPage();
    press(element);
    // The detail URL carries Flow's edit id, which differs from the tile's media id (seen 04/12).
    const opened = await this.waitFor(() => {
      const url = this.onDetailPage();
      return url !== null && url !== before ? url : null;
    }, 8000);
    if (!opened) throw new DetailNotOpenedError(`Detail page of ${mediaId} did not open`);
    await this.sleep(800);
    // Only a grid tile without a data-media-id (a video) lacks an id of its own; a link names its result.
    const tileHasId = element.hasAttribute('data-media-id') || !element.closest(TILE_SELECTOR);
    // The page must show the tile's media somewhere: an edited image's page shows its source largest (seen 04/12).
    const showsIt = [...this.doc.querySelectorAll(`[data-media-id="${mediaId}"]`)].some(isVisible);
    const shown = tileHasId && !showsIt ? this.mainDetailMediaId() : null;
    if (shown !== null && shown !== mediaId) throw new FlowUiError(`Opened the detail page of ${shown}, not ${mediaId}`);
    // A tile without a media id (a video) is known by its detail page's edit id from now on.
    this.opened = { url: opened, mediaId: tileHasId ? mediaId : opened };
    if (!tileHasId) this.tileOfEditId.set(opened, mediaId);
  }

  /** The media id (grid tile id) of the detail page that is open, or null. */
  detailMediaId(): string | null {
    const url = this.onDetailPage();
    if (!url) return null;
    if (this.opened?.url === url) return this.opened.mediaId;
    return this.mainDetailMediaId() ?? url;
  }

  /** The `data-media-id` of the largest visible image or video, the one the detail page shows. */
  private mainDetailMediaId(): string | null {
    const area = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width * r.height;
    };
    const main = [...this.doc.querySelectorAll<HTMLElement>('img[data-media-id], video[data-media-id]')]
      .filter(isVisible)
      .sort((a, b) => area(b) - area(a))[0];
    const id = main?.getAttribute('data-media-id') ?? '';
    return MEDIA_ID.test(id) ? id : null;
  }

  async backToGrid(projectUrl: string): Promise<void> {
    if (this.onCharacterPage() !== null) {
      // The character page has its own "Go back"; history may lead to another character.
      for (let step = 0; step < 3 && this.onCharacterPage() !== null; step += 1) {
        press(this.one(CONTROL_SELECTOR, this.labels.character.goBack, 'Go back button'));
        await this.waitFor(() => this.onCharacterPage() === null, 5000);
      }
      if (this.onCharacterPage() !== null || !(await this.waitFor(() => this.hasComposer(), 8000))) {
        throw new FlowUiError('Could not leave the character page for the project grid');
      }
      await this.sleep(500);
      return;
    }
    if (!this.onDetailPage()) return;
    this.doc.defaultView?.history.back();
    if (!(await this.waitFor(() => !this.onDetailPage() && this.onProject(projectUrl), 8000))) {
      throw new FlowUiError('Could not return to the project grid');
    }
    await this.sleep(500);
  }

  /**
   * Bring up the open detail page's prompt box. Since 11/12 the page shows a toolbar (Select, Crop,
   * Edit, Animate) and no prompt box until Edit is pressed; an older page shows the box at once.
   */
  async openEditComposer(): Promise<void> {
    if (await this.waitFor(() => this.hasComposer(), 2000)) return;
    const edit = findAll(this.doc, CONTROL_SELECTOR, this.labels.detailEdit)[0];
    if (edit) press(edit);
    await this.waitFor(() => this.hasComposer(), 10_000);
  }

  /**
   * Make this image the version its edit stack shows. Flow shows an edited image and its source as
   * one stack: the grid and the frame picker list it once, under the source's title, as the version
   * selected in the detail page's History (seen 11/12). A frame is picked by title, so select the
   * wanted version first. An image that is on the grid already needs nothing.
   */
  async showVersion(mediaId: string, title: string, projectUrl: string): Promise<void> {
    if (this.resultElement(mediaId)) return;
    const stacks = [...this.doc.querySelectorAll(TILE_SELECTOR)]
      .filter((tile) => tile.getAttribute('aria-label')?.trim() === title)
      .map((tile) => tile.querySelector('img[data-media-id]')?.getAttribute('data-media-id'))
      .filter((id): id is string => !!id);
    for (const id of stacks) {
      await this.openDetail(id);
      const version = this.historyVersion(mediaId);
      if (version) {
        if (!version.classList.contains('selected')) {
          press(version.querySelector<HTMLElement>('img') ?? version);
          if (!(await this.waitFor(() => this.historyVersion(mediaId)?.classList.contains('selected'), 5000))) {
            throw new FlowUiError(`Version ${mediaId} did not get selected in the History`);
          }
          await this.sleep(500);
        }
        await this.backToGrid(projectUrl);
        if (!(await this.waitFor(() => this.resultElement(mediaId), 5000))) {
          throw new FlowUiError(`The grid does not show version ${mediaId} after selecting it`);
        }
        return;
      }
      await this.backToGrid(projectUrl);
    }
    throw new FlowUiError(`Image ${mediaId} is neither on the grid nor in the History of an image titled "${title}"`);
  }

  /** The detail page's History entry (a `flow-tile-container`) for this media id, or null. */
  private historyVersion(mediaId: string): HTMLElement | null {
    const region = findAll(this.doc, '[role="region"]', this.labels.historyRegion)[0];
    return region?.querySelector(`[data-media-id="${mediaId}"]`)?.closest<HTMLElement>('flow-tile-container') ?? null;
  }

  /**
   * Show the project's results grid: leave a sidebar section (Characters, Images, Scenes) for
   * All media. Flow stays on Characters after a character is saved, and that list has no
   * result tiles, so a batch or a collect pass would never see its results there.
   */
  async showAllMedia(): Promise<void> {
    const all = findAll(this.doc, CONTROL_SELECTOR, this.labels.allMediaNav)[0];
    if (!all) return;
    const current = (el: HTMLElement) =>
      ['aria-current', 'aria-selected', 'aria-pressed'].some((name) => {
        const value = el.getAttribute(name);
        return value !== null && value !== 'false';
      });
    const characterList = () => findAll(this.doc, CONTROL_SELECTOR, this.labels.character.newCharacter).length > 0;
    // The asset picker has tabs with the same names (Images, Characters): only the sidebar counts.
    const sidebar = (el: HTMLElement) => !el.closest('[role="dialog"]') && !this.pickerRoot()?.contains(el);
    const elsewhere = () => characterList() || findAll(this.doc, CONTROL_SELECTOR, this.labels.sectionNav).some((el) => sidebar(el) && current(el));
    if (!elsewhere()) return;
    press(all);
    if (!(await this.waitFor(() => !elsewhere() && this.hasComposer(), 8000))) {
      throw new FlowUiError('Could not switch the project to All media');
    }
    await this.sleep(500);
  }

  /**
   * Read the open detail page: media id from the URL, title, which of the
   * expected prompts it shows verbatim, ingredient count and image size.
   */
  readDetail(expectedPrompts: readonly string[]): ObservedMedia {
    const mediaId = this.detailMediaId();
    if (!mediaId) throw new FlowUiError('Not on a result detail page');
    const text = this.bodyText();
    const normalized = normalizePrompt(text);
    const prompt =
      expectedPrompts
        .map(normalizePrompt)
        .filter((p) => p && normalized.includes(p))
        .sort((a, b) => b.length - a.length)[0] ?? null;
    const images = [...this.doc.querySelectorAll<HTMLImageElement>("img")].filter((img) => isVisible(img));
    const ingredients = images.filter((img) => img.alt === this.labels.ingredientImageAlt).length;
    const sizeOf = (img: HTMLImageElement) => ({
      w: img.naturalWidth || Number(img.getAttribute('width')) || 0,
      h: img.naturalHeight || Number(img.getAttribute('height')) || 0,
    });
    const main = images
      .filter((img) => img.alt !== this.labels.ingredientImageAlt)
      .map(sizeOf)
      .sort((a, b) => b.w * b.h - a.w * a.h)[0];
    const failure = this.failureTexts()[0] ?? null;
    const title =
      [...this.doc.querySelectorAll(this.labels.detailTitleSelector)].filter((el) => isVisible(el)).map(textOf).find(Boolean) ?? null;
    return {
      media_id: mediaId,
      title,
      prompt,
      ingredient_count: ingredients,
      width: main?.w || null,
      height: main?.h || null,
      status: failure ? 'failed' : 'ready',
      failure_text: failure,
    };
  }

  // ------------------------------------------------------------ download and upload

  /**
   * Start Flow's own download of a result: from the card's More options menu
   * where the card has one, else from the result's detail page (grid tiles have
   * no menu button, seen 04/12). Either way a size option is picked when offered.
   */
  async startDownload(mediaId: string, kind: 'image' | 'video', realPress?: () => Promise<{ ok: boolean; message?: string }>): Promise<void> {
    const sizePattern = kind === 'video' ? this.labels.downloadVideo : this.labels.downloadImage;
    // Original size first; else the first size the menu offers (menus differ by account and model).
    const sizeItem = () =>
      findAll(this.doc, MENU_ITEM_SELECTOR, sizePattern)[0] ?? findAll(this.doc, MENU_ITEM_SELECTOR, this.labels.downloadAnySize)[0];
    const card = this.cardFor(mediaId);
    const more = card ? findAll(card, CONTROL_SELECTOR, this.labels.moreOptions)[0] : undefined;
    if (!more) {
      await this.openDetail(mediaId);
      const button = this.one(CONTROL_SELECTOR, this.labels.downloadMedia, 'Download media button');
      if (!(await this.waitFor(() => !isDisabled(button), 5000))) throw new FlowUiError('Download media button stays disabled');
      await this.sleep(500);
      if (realPress) {
        // Chrome blocks a second download a page starts without a real click.
        const pressed = await realPress();
        if (!pressed.ok) throw new FlowUiError(`Download click failed: ${pressed.message ?? 'refused'}`);
      } else {
        press(button);
      }
      let size = await this.waitFor(sizeItem, 3000);
      if (!size && !realPress && !this.openMenuItems().length) {
        // Seen 04/12: a press on a freshly shown detail page was sometimes ignored. A second
        // press at most starts a second download, and only the first is taken.
        press(button);
        size = await this.waitFor(sizeItem, 3000);
      }
      if (size) {
        press(size);
        return;
      }
      // A menu that opened without a matching size names the label to fix; no menu means a direct download.
      const items = this.openMenuItems().map((name) => JSON.stringify(name.slice(0, 60)));
      if (items.length) throw new FlowUiError(`Download size option not found; menu shows: ${items.slice(0, 10).join(', ')}`);
      return;
    }
    press(more);
    const download = await this.waitFor(() => findAll(this.doc, MENU_ITEM_SELECTOR, this.labels.download)[0], 3000);
    if (!download) throw new FlowUiError('Download menu item not found');
    press(download);
    const size = await this.waitFor(sizeItem, 3000);
    if (!size) throw new FlowUiError('Download size option not found');
    press(size);
  }

  /** Names of visible controls, headings, dialogs and text boxes, for error messages. */
  visibleNames(): string[] {
    const names = new Set<string>();
    const selector = `${CONTROL_SELECTOR}, h1, h2, h3, [role="heading"], [role="dialog"], [role="listbox"], ${TEXTBOX_SELECTOR}`;
    for (const el of this.doc.querySelectorAll(selector)) {
      if (!isVisible(el)) continue;
      const tag = el.getAttribute('role') ?? el.tagName.toLowerCase();
      const name = nameOf(el);
      if (name && !/^Google Account/i.test(name)) names.add(`${tag}:${name}`);
    }
    return [...names];
  }

  /** Whether the open detail page offers its own Download button (results without a menu, seen 04/12). */
  canDownloadHere(): boolean {
    return this.onDetailPage() !== null && findAll(this.doc, CONTROL_SELECTOR, this.labels.downloadMedia).length > 0;
  }

  /** Names of the menu items that are open now. */
  private openMenuItems(): string[] {
    return [...this.doc.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"]')].filter(isVisible).map(nameOf);
  }

  /** Put a file into Flow's upload input (opened from the "Add media" menu). */
  /**
   * Flow asks the user to confirm the rights to an uploaded file ("Rights to use
   * this image", seen 10/12) and holds the file until they do. The person who
   * queued the upload chose the file, so confirm it for them. Without the
   * dialog within a few seconds, carry on: the file was taken as is.
   */
  async confirmUploadRights(timeoutMs = 6000): Promise<boolean> {
    const box = await this.waitFor(() => this.uploadRightsBox(), timeoutMs);
    if (!box) return false;
    const buttons = [...box.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)].filter(isVisible);
    const { confirm, dismiss } = this.labels.uploadRights;
    const others = buttons.filter((b) => !dismiss.test(nameOf(b)));
    // A dialog with one button besides Cancel/Close: that one is the confirmation, whatever its wording.
    const button = buttons.find((b) => confirm.test(nameOf(b))) ?? (others.length === 1 ? others[0] : undefined);
    if (!button) {
      const names = buttons.map((b) => JSON.stringify(nameOf(b).slice(0, 40))).join(', ') || 'none';
      throw new FlowUiError(`The "Rights to use this image" dialog showed no confirm button (buttons: ${names})`);
    }
    press(button);
    const closed = await this.waitFor(() => !this.uploadRightsBox(), 5000);
    if (!closed) throw new FlowUiError(`The "Rights to use this image" dialog stayed open after pressing ${JSON.stringify(nameOf(button))}`);
    return true;
  }

  /** The open "Rights to use this image" dialog: the box around its heading that holds its buttons. */
  private uploadRightsBox(): Element | null {
    const walker = this.doc.createTreeWalker(this.doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const holder = node.parentElement;
      if (!holder || !this.labels.uploadRights.heading.test((node.textContent ?? '').trim()) || !isVisible(holder)) continue;
      const dialog = holder.closest('[role="dialog"], [role="alertdialog"], dialog, [aria-modal="true"]');
      if (dialog) return dialog;
      // Not marked as a dialog: the nearest box around the heading that holds a button.
      for (let box: Element | null = holder.parentElement; box && box !== this.doc.body; box = box.parentElement) {
        if ([...box.querySelectorAll(CONTROL_SELECTOR)].some(isVisible)) return box;
      }
    }
    return null;
  }

  /**
   * Upload a file through a control that opens a file picker (the character
   * page's Upload, seen 10/12): Flow adds a file input to the page and clicks
   * it; a script press has no user gesture, so no picker opens and the file is
   * handed to that input instead. Confirms the rights dialog if Flow asks.
   */
  async uploadThrough(control: HTMLElement, file: File): Promise<void> {
    const inputs = () => [...this.doc.querySelectorAll<HTMLInputElement>('input[type="file"]')];
    const before = new Set(inputs());
    press(control);
    const input = (await this.waitFor(() => inputs().find((el) => !before.has(el)), 3000)) ?? inputs().at(-1);
    if (!input) throw new FlowUiError(`${JSON.stringify(nameOf(control))} gave no file input to hand the file to`);
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await this.confirmUploadRights();
  }

  async uploadFile(file: File): Promise<void> {
    const findInput = () => [...this.doc.querySelectorAll<HTMLInputElement>('input[type="file"]')][0];
    const transfer = new DataTransfer();
    transfer.items.add(file);
    let input = findInput();
    let shown: string[] = [];
    if (!input) {
      const before = new Set(this.visibleNames());
      press(this.one(CONTROL_SELECTOR, this.labels.addMedia, 'Add media button'));
      const item = await this.waitFor(() => findAll(this.doc, `${MENU_ITEM_SELECTOR}, ${CONTROL_SELECTOR}`, this.labels.uploadItem)[0], 3000);
      shown = this.visibleNames().filter((name) => !before.has(name));
      input = findInput();
      if (!input && item) {
        press(item);
        input = (await this.waitFor(findInput, 3000)) ?? undefined;
      }
    }
    if (input) {
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await this.confirmUploadRights();
      return;
    }
    // No file input to fill (seen 04/12): drop the file on the page, as dragging it in would.
    this.doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    await this.sleep(300);
    const target = this.doc.querySelector<HTMLElement>('main') ?? this.doc.body;
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
      await this.sleep(150);
    }
    await this.confirmUploadRights();
    if (!shown.length) return;
    // Name what the menu showed in case the drop is not taken either (the watcher then times out).
    this.lastUploadMenu = shown.slice(0, 15).map((n) => JSON.stringify(n.slice(0, 60))).join(', ');
  }
}

/** A short description of an element for error messages: tag, classes, label and its parent's tag. */
function describeElement(el: Element | null | undefined): string {
  if (!el) return 'nothing (no element at that point)';
  const classes = [...el.classList].slice(0, 3).join('.');
  const label = el.getAttribute('aria-label') ?? textOf(el).slice(0, 40);
  return `<${el.tagName.toLowerCase()}${classes ? `.${classes}` : ''}> "${label}" in <${el.parentElement?.tagName.toLowerCase() ?? 'none'}>`;
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
