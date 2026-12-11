import { FLOW_HOME_URL, type ExtensionMessage } from '@scenewright/shared';
import { messageIds, sameUnit, unitIds, type BackgroundRequest, type RunResponse, type RunnableMessage, type UnitIds } from '../runtime-messages.js';

export type WorkIds = UnitIds;
type LostReason = Extract<ExtensionMessage, { type: 'work.lost' }>['reason'];

const FLOW_ORIGIN = FLOW_HOME_URL;

export interface TrackedTab {
  id?: number;
  status?: string;
  url?: string;
}

/** What the tracker needs from Chrome and the server link; tests pass fakes. */
export interface WorkTrackerDeps {
  /** The Flow tab showing this project (or Flow's home page) URL. */
  findTab(url: string): Promise<TrackedTab | undefined>;
  sendToTab(tabId: number, request: BackgroundRequest): Promise<unknown>;
  /** Reload a tab (it then loads this build's content script). */
  reloadTab(tabId: number): Promise<void>;
  /** Open `url` in a new tab shown in front of its window; its id, or undefined when Chrome refused. */
  openTab(url: string): Promise<number | undefined>;
  /** Fire-and-forget message to the server; false when the link is down. */
  sendToServer(message: ExtensionMessage): boolean;
  setBadge(text: string, color: string, title: string): Promise<void>;
  /** Milliseconds now; tests pass a fake clock. */
  now?: () => number;
}

/** Work not handed to a Flow tab this long after its last attempt gets the next recovery step. */
export const STUCK_MS = 45_000;
/** Reloads of the project tab the watchdog tries before it opens a fresh tab for the project. */
const WATCHDOG_RELOADS = 2;

interface Work {
  message: RunnableMessage;
  /** The tab the work was handed to (set while handing it over and after). */
  tabId: number | null;
  /** The content script document that accepted the work, once known. */
  doc: string | null;
  delivering: boolean;
  /** A Flow tab became ready while a hand-over attempt was running: try once more when it ends. */
  retry: boolean;
  /**
   * The latest document that started in the bound tab while the work was
   * being handed over. If it is not the one that took the work, the tab
   * reloaded under the hand-over and the run is already gone.
   */
  announced: string | null;
  /** Tabs already reloaded for this work because they had no content script; each is reloaded once. */
  reloaded: Set<number>;
  /** For work that starts on Flow's home page: the tab opened for it, once open. */
  opened: number | null;
  /** That tab's content script has announced itself, so the work can be handed to it. */
  openedReady: boolean;
  /** When the current attempt to hand the work over started (null once a tab took it). */
  waitingSince: number | null;
  /** Recovery steps the watchdog took for this work (reloads, then a fresh tab). */
  recoveries: number;
}

/** Driver messages that end the unit they name. */
const TERMINAL = new Set([
  'job.downloaded',
  'job.uploaded',
  'job.character_saved',
  'job.character_discarded',
  'job.flow_project_created',
  'job.voice_result',
  'job.failed',
  'batch.done',
  'batch.failed',
  'warning',
]);

/**
 * Does `message` end the held unit `held`? A collect pass ends only with
 * `collect.done`: each job it finds is reported on the way. A hand-off job
 * ends once Flow took its submit; its result is collected later.
 */
function endsUnit(held: RunnableMessage, message: ExtensionMessage): boolean {
  if (held.type === 'jobs.collect') return message.type === 'collect.done';
  // A batch keeps running after one job's download; it ends with batch.done or batch.failed.
  if (held.type === 'batch.download' && message.type.startsWith('job.')) return false;
  if (TERMINAL.has(message.type)) return true;
  if (message.type === 'job.submitted' && held.type === 'job.assign' && held.job.handoff === true) return true;
  return (message.type === 'job.submitted' || message.type === 'batch.sent') && !message.accepted;
}

function projectUrl(message: RunnableMessage): string {
  if (message.type === 'job.assign' || message.type === 'job.reconcile') return message.job.flow_project_url;
  if (message.type === 'batch.assign' || message.type === 'batch.reconcile') return message.batch.flow_project_url;
  if (message.type === 'jobs.collect') return message.collect.flow_project_url;
  return message.flow_project_url; // batch.download
}

const isRunResponse = (value: unknown): value is RunResponse =>
  typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === true && typeof (value as { doc?: unknown }).doc === 'string';

/**
 * The one unit of work the background holds, and the Flow tab running it.
 *
 * The run lives in the tab's content script, so when that tab is closed,
 * reloaded or navigated away the run is gone. The tracker then tells the
 * server (`work.lost`) and forgets the work, which also stops its heartbeats.
 * The server decides what happens next: work without a recorded intent goes
 * back to the queue, work with one is reconciled, never submitted again.
 */
export class WorkTracker {
  private work: Work | null = null;

  constructor(private readonly deps: WorkTrackerDeps) {}

  get message(): RunnableMessage | null {
    return this.work?.message ?? null;
  }

  get tabId(): number | null {
    return this.work?.tabId ?? null;
  }

  ids(): WorkIds | null {
    return this.work ? unitIds(this.work.message) : null;
  }

  /** The heartbeat for the work held, or null when there is none. */
  heartbeat(): ExtensionMessage | null {
    return this.work ? { type: 'heartbeat', ...unitIds(this.work.message) } : null;
  }

  /** New work from the server replaces whatever was held, and goes to the Flow tab. */
  assign(message: RunnableMessage): Promise<void> {
    this.work = {
      message,
      tabId: null,
      doc: null,
      delivering: false,
      retry: false,
      announced: null,
      reloaded: new Set(),
      opened: null,
      openedReady: false,
      waitingSince: this.now(),
      recoveries: 0,
    };
    return this.deliver();
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /**
   * Show on the badge, and tell the server, why the work is not in a tab yet. The server logs it and
   * puts it on the work's jobs, so a hand-over that stalls says why instead of going quiet.
   */
  private async waiting(work: Work, badge: string, detail = badge): Promise<void> {
    this.deps.sendToServer({ type: 'work.waiting', ...unitIds(work.message), reason: detail.slice(0, 300) });
    await this.deps.setBadge('OPEN', '#e37400', badge);
  }

  /**
   * Called on every heartbeat. Work that no tab has taken for STUCK_MS (its tab never got a
   * content script, its reload stalled, or the hand-over never answered) is recovered without
   * anyone's help: the project tab is reloaded again, and then a fresh tab is opened for the
   * project. Nothing was submitted for such work, so starting it over in a new document is safe;
   * a reload also ends any run of the old document.
   */
  async tick(): Promise<void> {
    const work = this.work;
    if (!work || work.doc !== null || work.waitingSince === null) return;
    if (this.now() - work.waitingSince < STUCK_MS) return;
    const url = projectUrl(work.message);
    if (url === FLOW_ORIGIN) return; // a project being made has its own tab and timeout
    work.waitingSince = this.now();
    work.delivering = false;
    work.tabId = null;
    if (work.recoveries < WATCHDOG_RELOADS) {
      const tab = work.opened ?? (await this.deps.findTab(url))?.id;
      if (this.work !== work) return;
      work.recoveries += 1;
      if (tab !== undefined) {
        await this.waiting(work, 'Reloading the Flow tab so Scenewright can reach it', `no tab took the work for ${Math.round(STUCK_MS / 1000)} s; reloading tab ${tab} (recovery ${work.recoveries})`);
        await this.deps.reloadTab(tab).catch(() => undefined);
        return;
      }
    }
    if (work.recoveries === WATCHDOG_RELOADS) {
      work.recoveries += 1;
      await this.waiting(work, 'Opening a fresh Flow tab for the project', `no tab took the work after ${WATCHDOG_RELOADS} reloads; opening a fresh tab for ${url}`);
      const opened = await this.deps.openTab(url);
      if (this.work !== work) return;
      work.opened = opened ?? null;
      work.openedReady = false;
      return;
    }
    await this.waiting(work, 'Scenewright could not reach a Flow tab; reload the Flow project tab', `recovery exhausted: no tab took the work, even a fresh one for ${url}`);
  }

  /** Forget the work only if it is the named unit. */
  clearIf(ids: WorkIds): boolean {
    const held = this.ids();
    if (!held || !sameUnit(held, ids)) return false;
    this.work = null;
    return true;
  }

  /**
   * True only when the named unit is the work held and it runs in that tab
   * and document. Submit intents and real input are accepted on this alone,
   * so a stale run (lost tab, reloaded page, aborted unit) can never submit.
   */
  runs(tabId: number, doc: string, ids: WorkIds): boolean {
    const work = this.work;
    return work !== null && work.tabId === tabId && work.doc !== null && work.doc === doc && sameUnit(unitIds(work.message), ids);
  }

  /**
   * A driver message reached the background: when it ends the unit it names
   * and comes from the document running that unit, forget the work. A late
   * message from an older run, or one naming another unit, changes nothing.
   */
  endIf(tabId: number, doc: string, message: ExtensionMessage): boolean {
    const work = this.work;
    if (!work || !endsUnit(work.message, message)) return false;
    if (!this.runs(tabId, doc, messageIds(message))) return false;
    this.work = null;
    return true;
  }

  /** Hand the work to the content script of its Flow project tab (waits for the tab if needed). */
  async deliver(): Promise<void> {
    const work = this.work;
    if (!work || work.tabId !== null) return;
    if (work.delivering) {
      // A load-complete or content-ready that lands during an attempt (which may have seen the tab
      // still loading) must not be lost: nothing else would hand the work over.
      work.retry = true;
      return;
    }
    work.delivering = true;
    work.retry = false;
    try {
      const own = projectUrl(work.message);
      let tab: TrackedTab | undefined;
      if (own === FLOW_ORIGIN) {
        // Work that starts on Flow's home page (making a project) gets a tab of its own, opened
        // in front for it: a fresh page with this build's content script, shown, so neither a
        // stale tab nor a hidden one's slowed timers get in its way. The project it makes opens
        // in that tab, where the project's later work finds it by its URL.
        if (work.opened === null) {
          const opened = await this.deps.openTab(FLOW_ORIGIN);
          if (this.work !== work) return;
          if (opened === undefined) {
            await this.waiting(work, "Open Flow's home page so Scenewright can make the project", 'Chrome did not open a tab on Flow home');
            return;
          }
          work.opened = opened;
        }
        // Its content script announces itself once the page has loaded (onContentReady).
        if (!work.openedReady) return;
        tab = { id: work.opened, status: 'complete', url: FLOW_ORIGIN };
      } else {
        // A fresh tab the watchdog opened for this work is used once its page is ready.
        if (work.opened !== null && !work.openedReady) return;
        tab = work.opened !== null ? { id: work.opened, status: 'complete', url: own } : await this.deps.findTab(own);
      }
      if (this.work !== work) return;
      if (tab?.id === undefined || tab.status !== 'complete') {
        await this.waiting(
          work,
          'Open the Flow project tab to continue',
          tab?.id === undefined ? `no Flow tab shows ${own}` : `tab ${tab.id} is ${tab.status ?? 'in an unknown state'}, not complete; waiting for it to finish loading`,
        );
        return;
      }
      work.tabId = tab.id;
      work.announced = null;
      let response: unknown;
      try {
        response = await this.deps.sendToTab(tab.id, { kind: 'run', message: work.message });
      } catch {
        // No content script in that tab yet (it was open before the extension loaded or
        // reloaded). Unbind it, so that its reload (load complete or content script start)
        // hands the work over. Nothing of this extension runs in it, so reloading it cuts
        // off no run: do it once rather than hold the work until someone notices the badge.
        if (this.work === work && work.tabId === tab.id) work.tabId = null;
        if (this.work !== work) return;
        if (!work.reloaded.has(tab.id)) {
          work.reloaded.add(tab.id);
          await this.waiting(work, 'Reloading the Flow tab so Scenewright can reach it', `tab ${tab.id} has no Scenewright content script; reloading it once`);
          await this.deps.reloadTab(tab.id).catch(() => undefined);
          return;
        }
        await this.waiting(work, 'Reload the Flow tab so Scenewright can reach it', `tab ${tab.id} still has no Scenewright content script after a reload; the watchdog takes over`);
        return;
      }
      if (this.work !== work || work.tabId !== tab.id) return;
      work.doc = isRunResponse(response) ? response.doc : null;
      if (work.doc !== null) work.waitingSince = null;
      if (work.announced !== null && work.announced !== work.doc) {
        this.lost('tab_reloaded');
        return;
      }
      // Handed over: from here a content-ready is compared with work.doc directly (also during the badge update).
      work.delivering = false;
      await this.deps.setBadge('RUN', '#1a73e8', 'Scenewright is working in the Flow tab');
    } finally {
      work.delivering = false;
      if (work.retry && this.work === work && work.tabId === null) void this.deliver();
    }
  }

  /** chrome.tabs.onRemoved */
  onTabRemoved(tabId: number): void {
    if (this.work?.tabId === tabId || (this.work?.opened === tabId && this.work.tabId === null)) this.lost('tab_closed');
  }

  /**
   * chrome.tabs.onReplaced: Chrome swapped the bound tab for another one (a
   * prerendered or instant page). The run lived in the replaced tab's
   * document, so it is gone; the new tab gets work only through the server.
   */
  onTabReplaced(_addedTabId: number, removedTabId: number): void {
    if (this.work?.tabId === removedTabId) this.lost('tab_replaced');
  }

  /** chrome.tabs.onUpdated */
  onTabUpdated(tabId: number, info: { status?: string; url?: string; discarded?: boolean }, tab: TrackedTab): void {
    const work = this.work;
    if (!work) return;
    if (work.tabId === tabId) {
      // Discarded to save memory: the page, its content script and the run are gone.
      if (info.discarded === true) this.lost('tab_discarded');
      // The tab left Flow: its content script, and the run, are gone.
      else if (info.url !== undefined && !info.url.startsWith(FLOW_ORIGIN)) this.lost('tab_navigated_away');
      return;
    }
    // A Flow tab finished loading: retry handing over work that was waiting for one.
    if (work.tabId === null && info.status === 'complete' && tab.url?.startsWith(FLOW_ORIGIN)) void this.deliver();
  }

  /**
   * A content script started in a Flow tab (a new document). In the tab that
   * holds the work this means the tab reloaded and the run died with the old
   * document; anywhere else it is a chance to deliver waiting work.
   */
  onContentReady(tabId: number, doc: string): void {
    const work = this.work;
    if (!work) return;
    if (work.opened === tabId) work.openedReady = true;
    if (work.tabId === tabId) {
      // Still handing the work over: compare with the document that takes it once the answer is in.
      if (work.delivering) {
        work.announced = doc;
        return;
      }
      if (work.doc === doc) return;
      this.lost('tab_reloaded');
      return;
    }
    if (work.tabId === null) void this.deliver();
  }

  private lost(reason: LostReason): void {
    const work = this.work;
    if (!work) return;
    this.work = null;
    this.deps.sendToServer({ type: 'work.lost', ...unitIds(work.message), reason });
    void this.deps.setBadge('OPEN', '#e37400', 'The Flow tab was closed, reloaded or discarded; Scenewright continues in the next Flow project tab');
  }
}
