import { SURVEY_FORBIDDEN, type ControlCheck, type ControlGroup, type ControlNeed, type SelfCheckReport } from '@scenewright/shared';
import { CONTROL_SELECTOR, TEXTBOX_SELECTOR, findAll, isVisible, nameOf, press, textOf, typeInto } from './dom.js';
import type { Clock, FlowPage } from './flow-page.js';

/**
 * Selector self-check: confirm that the controls the drivers rely on can be
 * found on the current Flow page. It is a pure DOM lookup in the isolated
 * world: it never presses, types, opens a menu or clicks Generate, and it
 * needs no debugger. Controls that only exist inside a closed panel or menu
 * are reported as `not_shown` rather than guessed.
 */

const RADIO = '[role="radio"]';
const MENU = '[role="menuitem"], [role="menuitemradio"], [role="option"], button, [role="button"], a[href]';
const HEADING = 'h1, h2, h3, [role="heading"]';

interface Spec {
  key: string;
  group: ControlGroup;
  need: ControlNeed;
  selector: string;
  pattern: RegExp;
  /** The driver needs exactly one match (it throws on several). */
  single?: boolean;
  /** Whether the panel or state that shows this control is active; when false the control is `not_shown`. */
  shown?: boolean;
  note?: string;
}

function hiddenNote(what: string): string {
  return `only shown while ${what}; the self-check never opens it`;
}

function check(doc: Document, spec: Spec): ControlCheck {
  const hits = findAll(doc, spec.selector, spec.pattern);
  const base = { key: spec.key, group: spec.group, need: spec.need, count: hits.length, pattern: spec.pattern.source, note: spec.note ?? null };
  if (hits.length === 0) return { ...base, status: spec.shown === false ? 'not_shown' : 'missing' };
  if (spec.single && hits.length > 1) return { ...base, status: 'ambiguous' };
  return { ...base, status: 'found' };
}

function headingShown(doc: Document, pattern: RegExp): boolean {
  return [...doc.querySelectorAll(HEADING)].some((el) => isVisible(el) && pattern.test(textOf(el)));
}

/** Every control the drivers look up, grouped by the page state that shows it. */
function specs(page: FlowPage, state: { settingsOpen: boolean; agentOpen: boolean; onDetail: boolean; results: number }): Spec[] {
  const l = page.labels;
  const settings = (key: string, pattern: RegExp, selector = RADIO): Spec => ({
    key,
    group: 'settings',
    need: 'required',
    selector,
    pattern,
    single: true,
    shown: state.settingsOpen,
    ...(state.settingsOpen ? {} : { note: hiddenNote('the settings panel is open') }),
  });
  const menu = (key: string, pattern: RegExp, what: string, selector = MENU): Spec => ({
    key,
    group: 'menus',
    need: 'optional',
    selector,
    pattern,
    shown: false,
    note: hiddenNote(what),
  });
  return [
    { key: 'composerTextbox', group: 'composer', need: 'required', selector: TEXTBOX_SELECTOR, pattern: l.composerTextbox, single: true },
    { key: 'submitButton', group: 'composer', need: 'required', selector: CONTROL_SELECTOR, pattern: l.submitButton },
    {
      key: 'settingsTrigger',
      group: 'composer',
      need: 'required',
      selector: CONTROL_SELECTOR,
      pattern: l.settingsTrigger,
      single: true,
      // Flow Agent replaces it with its own "Agent settings"; the click driver turns the agent off first.
      shown: !state.agentOpen,
      ...(state.agentOpen ? { note: 'hidden while Flow Agent is on; the click driver turns the agent off first' } : {}),
    },
    { key: 'agentToggle', group: 'composer', need: 'required', selector: CONTROL_SELECTOR, pattern: l.agentToggle, note: 'needed by the agent driver' },
    { key: 'addIngredients', group: 'composer', need: 'required', selector: CONTROL_SELECTOR, pattern: l.addIngredients },
    { key: 'addMedia', group: 'composer', need: 'optional', selector: CONTROL_SELECTOR, pattern: l.addMedia, note: 'needed by upload jobs' },
    { key: 'clearPrompt', group: 'composer', need: 'optional', selector: CONTROL_SELECTOR, pattern: l.clearPrompt, shown: false, note: 'only shown while the prompt box has a draft' },
    settings('mode.image', l.mode.image),
    settings('mode.video', l.mode.video),
    settings('videoMode.frames', l.videoMode.frames),
    settings('videoMode.ingredients', l.videoMode.ingredients),
    settings('aspect.9:16', l.aspect['9:16']),
    settings('aspect.16:9', l.aspect['16:9']),
    settings('singleOutput', l.singleOutput),
    settings('resolution.360p', l.resolution['360p']),
    settings('resolution.720p', l.resolution['720p']),
    settings('lengthInput', l.lengthInput, 'input'),
    { ...settings('modelFamily', l.modelFamily, CONTROL_SELECTOR), single: false },
    {
      key: 'agentPanelMarker',
      group: 'agent',
      // The panel is detected by the Flow Agent toggle's state; this marker is only a fallback.
      need: 'optional',
      selector: CONTROL_SELECTOR,
      pattern: l.agentPanelMarker,
      shown: state.agentOpen,
      ...(state.agentOpen ? {} : { note: hiddenNote('the Flow Agent panel is open') }),
    },
    { key: 'frameStart', group: 'frames', need: 'optional', selector: CONTROL_SELECTOR, pattern: l.frameStart, shown: false, note: 'only shown in video Frames mode' },
    { key: 'frameEnd', group: 'frames', need: 'optional', selector: CONTROL_SELECTOR, pattern: l.frameEnd, shown: false, note: 'only shown in video Frames mode' },
    {
      key: 'moreOptions',
      group: 'results',
      need: state.results > 0 && !state.onDetail ? 'required' : 'optional',
      selector: CONTROL_SELECTOR,
      pattern: l.moreOptions,
      shown: state.results > 0 && !state.onDetail,
      note: state.results > 0 ? 'result card menu used for downloads' : 'shown on result cards; the project has no results yet',
    },
    menu('download', l.download, 'a result menu is open'),
    menu('downloadImage', l.downloadImage, 'the download menu is open'),
    menu('downloadVideo', l.downloadVideo, 'the download menu is open'),
    menu('uploadItem', l.uploadItem, 'the add-media menu is open'),
    menu('addToPrompt', l.addToPrompt, 'the asset picker is open'),
  ];
}

function readModelLabel(page: FlowPage): string | null {
  const triggers = findAll(page.doc, CONTROL_SELECTOR, page.labels.settingsTrigger);
  return triggers.length === 1 ? textOf(triggers[0]) || null : null;
}

function summarise(report: Omit<SelfCheckReport, 'summary' | 'ok'>): { ok: boolean; summary: string } {
  if (report.restriction) return { ok: false, summary: `Flow shows a warning (${report.restriction.kind}); the queue must stay paused until you check the tab` };
  const broken = report.controls.filter((c) => c.need === 'required' && (c.status === 'missing' || c.status === 'ambiguous'));
  if (!report.on_project) {
    const where = report.expected_project_url ? ` ${report.expected_project_url}` : ' a Flow project';
    return { ok: false, summary: `The Flow tab is not on a project page; open${where}` };
  }
  if (broken.length) {
    return { ok: false, summary: `${broken.length} required control(s) not found: ${broken.map((c) => `${c.key} (${c.status})`).join(', ')}` };
  }
  const optional = report.controls.filter((c) => c.need === 'optional' && c.status === 'missing');
  const extra = optional.length ? `; optional missing: ${optional.map((c) => c.key).join(', ')}` : '';
  return { ok: true, summary: `All required controls found${extra}` };
}

/** Check the page once, as it is now. */
/** Visible text boxes and control names, so a label that stopped matching can be read off the report. */
function inventory(doc: Document): NonNullable<SelfCheckReport['inventory']> {
  const cut = (value: string | null, max: number) => (value === null ? null : value.replace(/\s+/g, ' ').trim().slice(0, max));
  const textboxes = [...doc.querySelectorAll<HTMLElement>(TEXTBOX_SELECTOR)]
    .filter(isVisible)
    .slice(0, 20)
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role'),
      aria_label: cut(el.getAttribute('aria-label'), 300),
      placeholder: cut(el.getAttribute('placeholder'), 300),
      data_placeholder: cut(el.getAttribute('data-placeholder'), 300),
      text: cut(textOf(el), 120) ?? '',
      value: el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? (cut(el.value, 120) ?? '') : null,
    }));
  const names = new Set<string>();
  for (const el of doc.querySelectorAll(CONTROL_SELECTOR)) {
    if (names.size >= 200) break;
    if (!isVisible(el)) continue;
    const name = nameOf(el).slice(0, 120);
    // The account button names the signed-in person; keep it out of the report.
    if (name && !/^Google Account/i.test(name)) names.add(name);
  }
  const links = new Set<string>();
  for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const path = (a.getAttribute('href') ?? '').split(/[?#]/)[0] ?? '';
    if (path.includes('/project/')) links.add(path.slice(0, 200));
    if (links.size >= 50) break;
  }
  const media = {
    img: [...doc.querySelectorAll('img')].filter(isVisible).length,
    video: [...doc.querySelectorAll('video')].filter(isVisible).length,
  };
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // Keep the shape of a media URL and any id in it, never a token or signature.
  const safeSrc = (raw: string): string => {
    if (raw.startsWith('blob:') || raw.startsWith('data:')) return raw.slice(0, 5);
    try {
      const url = new URL(raw, doc.location?.href);
      const path = url.pathname.split('/').map((part) => (part.length > 40 && !uuid.test(part) ? '…' : part)).join('/');
      const query = [...url.searchParams].map(([key, value]) => `${key}=${uuid.test(value) ? value : '…'}`).join('&');
      return `${url.host}${path}${query ? `?${query}` : ''}`.slice(0, 300);
    } catch {
      return '…';
    }
  };
  const describe = (el: Element): string => {
    const attrs = [...el.attributes]
      .filter((a) => a.name === 'role' || a.name === 'aria-label' || a.name === 'id' || a.name.startsWith('data-'))
      .map((a) => `${a.name}=${JSON.stringify(uuid.test(a.value) || a.value.length <= 60 ? a.value : `${a.value.slice(0, 40)}…`)}`);
    return `${el.tagName.toLowerCase()}${attrs.length ? ` ${attrs.join(' ')}` : ''}`.slice(0, 300);
  };
  const mediaItems = [...doc.querySelectorAll<HTMLImageElement | HTMLVideoElement>('img, video')]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return isVisible(el) && r.width >= 80 && r.height >= 80;
    })
    .slice(0, 30)
    .map((el) => {
      const r = el.getBoundingClientRect();
      const ancestors: string[] = [];
      for (let p = el.parentElement; p && ancestors.length < 6; p = p.parentElement) {
        const d = describe(p);
        if (d.includes(' ')) ancestors.push(d);
      }
      return {
        tag: el.tagName.toLowerCase(),
        src: safeSrc(el.getAttribute('src') ?? (el as HTMLVideoElement).currentSrc ?? ''),
        alt: (el.getAttribute('alt') ?? '').slice(0, 200),
        width: Math.round(r.width),
        height: Math.round(r.height),
        ancestors,
      };
    });
  const outline = (el: Element, depth: number): string => {
    const attrs = [...el.attributes]
      .filter((a) => a.name !== 'style' && a.name !== 'class')
      .map((a) => `${a.name}=${JSON.stringify(uuid.test(a.value) || a.value.length <= 60 ? a.value : a.name === 'src' || a.name === 'href' ? safeSrc(a.value) : `${a.value.slice(0, 30)}…`)}`);
    const head = `${'  '.repeat(depth)}<${el.tagName.toLowerCase()}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`;
    if (depth >= 8) return head;
    return [head, ...[...el.children].slice(0, 12).map((child) => outline(child, depth + 1))].join('\n');
  };
  const tileOutlines = [...doc.querySelectorAll('flow-grid-tile-container')].slice(0, 2).map((tile) => outline(tile, 0).slice(0, 6000));
  const headings = new Set<string>();
  for (const el of doc.querySelectorAll(`${HEADING}, [role="tab"]`)) {
    if (headings.size >= 50) break;
    const text = isVisible(el) ? (nameOf(el) || textOf(el)).replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    if (text) headings.add(text);
  }
  const email = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
  const dialogs = [...doc.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], dialog[open], [popover]')]
    .filter(isVisible)
    .slice(0, 5)
    .map((el) => textOf(el).replace(email, '[email]').replace(/\s+/g, ' ').trim().slice(0, 3000));
  // Structure around the first image of the first open dialog (a picker's item), so a
  // picker or form that changed can be read off the report.
  const firstDialog = [...doc.querySelectorAll('[role="dialog"], dialog[open]')].find(isVisible);
  let around: Element | null | undefined = firstDialog?.querySelector('img') ?? firstDialog;
  for (let up = 0; around && around !== firstDialog && up < 4; up += 1) around = around.parentElement;
  const dialogOutlines = around ? [outline(around, 0).slice(0, 6000)] : [];
  return {
    textboxes,
    controls: [...names],
    project_links: [...links],
    media,
    media_items: mediaItems,
    tile_outlines: tileOutlines,
    headings: [...headings],
    dialogs,
    dialog_outlines: dialogOutlines,
    // The prompt box's structure: mentions and attachment chips show up here.
    composer_outline: [...doc.querySelectorAll(TEXTBOX_SELECTOR)]
      .filter((el) => isVisible(el) && el.getAttribute('contenteditable') === 'true')
      .slice(0, 2)
      .map((el) => outline(el, 0).slice(0, 4000)),
  };
}

export function inspectFlowPage(page: FlowPage, expectedProjectUrl: string | null, now: Date, opened: string[] = []): SelfCheckReport {
  const href = page.href;
  const onProject = expectedProjectUrl ? page.onProject(expectedProjectUrl) : /^https:\/\/flow\.google\.com\/project\/[0-9a-f-]{36}/.test(href);
  const onDetail = page.onDetailPage() !== null;
  const results = page.resultIds().length;
  const settingsOpen = page.settingsOpen();
  const agentOpen = page.agentPanelOpen();
  const controls = specs(page, { settingsOpen, agentOpen, onDetail, results }).map((spec) => check(page.doc, spec));
  // A picker heading is a heading, not a control: report it the same way as the menus.
  const pickerShown = headingShown(page.doc, page.labels.assetPickerHeading);
  controls.push({
    key: 'assetPickerHeading',
    group: 'menus',
    need: 'optional',
    status: pickerShown ? 'found' : 'not_shown',
    count: pickerShown ? 1 : 0,
    pattern: page.labels.assetPickerHeading.source,
    note: pickerShown ? null : hiddenNote('the asset picker is open'),
  });
  const partial = {
    checked_at: now.toISOString(),
    url: href,
    on_project: onProject,
    expected_project_url: expectedProjectUrl,
    on_detail_page: onDetail,
    settings_open: settingsOpen,
    agent_panel_open: agentOpen,
    model_label: readModelLabel(page),
    result_count: results,
    restriction: page.restriction(),
    controls,
    inventory: { ...inventory(page.doc), opened },
  };
  return { ...partial, ...summarise(partial) };
}

/**
 * Wait (by looking, never by acting) for a freshly loaded tab to render its
 * prompt box, then check the page. A tab that never shows one is reported as is.
 */
export async function runSelfCheck(
  page: FlowPage,
  clock: Clock,
  expectedProjectUrl: string | null,
  waitMs = 10_000,
  open: string[] = [],
): Promise<SelfCheckReport> {
  await page.waitFor(
    () => page.restriction() !== null || [...page.doc.querySelectorAll(TEXTBOX_SELECTOR)].some((el) => isVisible(el) && page.labels.composerTextbox.test(nameOf(el))),
    waitMs,
    500,
  );
  await openForSurvey(page, clock, open);
  return inspectFlowPage(page, expectedProjectUrl, new Date(clock.now()), open);
}

/**
 * Press each named control in turn (exact accessible name, one visible match)
 * so the view or panel it opens can be read. Names that could make, change or
 * remove content are refused, and nothing is pressed while Flow shows a warning.
 */
async function openForSurvey(page: FlowPage, clock: Clock, open: string[]): Promise<void> {
  for (const name of open) {
    if (page.restriction()) throw new Error('Flow shows a warning; the survey pressed nothing more');
    if (name.startsWith('type:')) {
      // Typed into the prompt box only; a survey never presses Generate.
      typeInto(page.composer(), name.slice('type:'.length));
      await clock.sleep(2_000);
      continue;
    }
    if (name.startsWith('tile:')) {
      // Open a grid tile (its detail page) by its title; tiles are not controls.
      const title = name.slice('tile:'.length);
      const tiles = [...page.doc.querySelectorAll<HTMLElement>('flow-grid-tile-container[role="group"]')].filter(
        (tile) => isVisible(tile) && tile.getAttribute('aria-label') === title,
      );
      if (tiles.length !== 1) throw new Error(`Survey: expected one tile titled "${title}", found ${tiles.length}`);
      press(tiles[0]!.querySelector<HTMLElement>('img, video') ?? tiles[0]!);
      await clock.sleep(3_000);
      continue;
    }
    if (name === 'key:Escape') {
      const target = page.doc.activeElement ?? page.doc.body;
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true }));
      await clock.sleep(1_000);
      continue;
    }
    if (SURVEY_FORBIDDEN.test(name)) throw new Error(`A survey does not press "${name}"`);
    const exact = (el: Element) => isVisible(el) && nameOf(el).trim() === name;
    let hits: HTMLElement[] = [];
    await page.waitFor(() => (hits = [...page.doc.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)].filter(exact)).length > 0, 5_000, 250);
    if (hits.length !== 1) {
      const seen = [...page.doc.querySelectorAll(CONTROL_SELECTOR)].filter(isVisible).map(nameOf).filter((n) => n && !/^Google Account/i.test(n));
      throw new Error(`Survey: expected one control named "${name}", found ${hits.length}; visible: ${[...new Set(seen)].slice(0, 80).map((n) => JSON.stringify(n.slice(0, 60))).join(', ')}`);
    }
    press(hits[0] as HTMLElement);
    await clock.sleep(2_000);
  }
}
