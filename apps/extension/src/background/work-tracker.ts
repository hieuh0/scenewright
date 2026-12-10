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
  /** The Flow tab for this project URL (any Flow tab when null). */
  findTab(url: string | null): Promise<TrackedTab | undefined>;
  sendToTab(tabId: number, request: BackgroundRequest): Promise<unknown>;
  /** Fire-and-forget message to the server; false when the link is down. */
  sendToServer(message: ExtensionMessage): boolean;
  setBadge(text: string, color: string, title: string): Promise<void>;
}

interface Work {
  message: RunnableMessage;
  /** The tab the work was handed to (set while handing it over and after). */
  tabId: number | null;
  /** The content script document that accepted the work, once known. */
  doc: string | null;
  delivering: boolean;
  /**
   * The latest document that started in the bound tab while the work was
   * being handed over. If it is not the one that took the work, the tab
   * reloaded under the hand-over and the run is already gone.
   */
  announced: string | null;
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

function projectUrl(message: RunnableMessage): string | null {
  if (message.type === 'job.assign' || message.type === 'job.reconcile') return message.job.flow_project_url;
  if (message.type === 'batch.assign' || message.type === 'batch.reconcile') return message.batch.flow_project_url;
  if (message.type === 'jobs.collect') return message.collect.flow_project_url;
  return null;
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
  private lastProjectUrl: string | null = null;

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
    this.work = { message, tabId: null, doc: null, delivering: false, announced: null };
    return this.deliver();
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
    if (!work || work.delivering || work.tabId !== null) return;
    work.delivering = true;
    try {
      // Work that starts on Flow's home page (making a project) names no project: every Flow
      // tab would match, so it goes to the tab of the last project worked in, or any Flow tab.
      const own = projectUrl(work.message);
      const url = own === FLOW_ORIGIN ? this.lastProjectUrl : (own ?? this.lastProjectUrl);
      if (own !== FLOW_ORIGIN) this.lastProjectUrl = url;
      let tab = await this.deps.findTab(url);
      // That project's tab may be gone or moved on (a project made just before): any Flow tab will do.
      if (own === FLOW_ORIGIN && url !== null && tab === undefined) tab = await this.deps.findTab(null);
      if (this.work !== work) return;
      if (tab?.id === undefined || tab.status !== 'complete') {
        await this.deps.setBadge('OPEN', '#e37400', 'Open the Flow project tab to continue');
        return;
      }
      work.tabId = tab.id;
      work.announced = null;
      let response: unknown;
      try {
        response = await this.deps.sendToTab(tab.id, { kind: 'run', message: work.message });
      } catch {
        // No content script in that tab yet (it was open before the extension loaded).
        // Unbind it, so that its reload (load complete or content script start) hands the work over.
        if (this.work === work && work.tabId === tab.id) work.tabId = null;
        if (this.work === work) await this.deps.setBadge('OPEN', '#e37400', 'Reload the Flow tab so Scenewright can reach it');
        return;
      }
      if (this.work !== work || work.tabId !== tab.id) return;
      work.doc = isRunResponse(response) ? response.doc : null;
      if (work.announced !== null && work.announced !== work.doc) {
        this.lost('tab_reloaded');
        return;
      }
      // Handed over: from here a content-ready is compared with work.doc directly (also during the badge update).
      work.delivering = false;
      await this.deps.setBadge('RUN', '#1a73e8', 'Scenewright is working in the Flow tab');
    } finally {
      work.delivering = false;
    }
  }

  /** chrome.tabs.onRemoved */
  onTabRemoved(tabId: number): void {
    if (this.work?.tabId === tabId) this.lost('tab_closed');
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
