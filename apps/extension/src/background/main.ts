import { FLOW_HOME_URL, type ExtensionMessage, type QueuePause, type ServerMessage } from '@scenewright/shared';
import type {
  BackgroundRequest,
  ContentRequest,
  FetchUploadResponse,
  LocateResponse,
  PopupActionResponse,
  PopupRequest,
  RealClickTarget,
  UnitIds,
} from '../runtime-messages.js';
import { isRunnable } from '../runtime-messages.js';
import { chromeDebugger, guardInput, pressEnter, withInputDebugger } from './cdp-input.js';
import { DownloadWatcher } from './downloads.js';
import { planHumanClick, runClickPlan, type Point } from './human-mouse.js';
import { UNREACHABLE, disconnectBadge } from './pairing-hint.js';
import { refusalEndsWork } from './refusal.js';
import { SelfCheckPoller, runSelfCheckInTab, type TabsApi } from './self-check-poller.js';
import { ServerLink } from './server-link.js';
import { bringTabToFront, type TabFrontApi } from './tab-front.js';
import { summarizeWork, type Connection, type PopupStatus } from './status.js';
import { WorkTracker } from './work-tracker.js';

declare const __SCENEWRIGHT_BUILD__: string;
/** Manifest version plus the build id the server compares with the build on disk. */
const VERSION = `${chrome.runtime.getManifest().version}+${__SCENEWRIGHT_BUILD__}`;
/** Set just before a server-requested reload: the new build reloads the Flow tabs the old one ran in. */
const RELOAD_TABS_KEY = 'reload_flow_tabs';
const DEFAULT_PORT = 8787;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Decision = { allowed: boolean; reason: string | null };

const decisions = new Map<string, (decision: Decision) => void>();
const downloads = new DownloadWatcher(chrome.downloads);
let link: ServerLink | null = null;
let lastPointer: Point | null = null;
let selfCheck: SelfCheckPoller | null = null;
let serverBaseUrl: string | null = null;
let closeProbe = 0;
let serverPort = DEFAULT_PORT;
/** What the popup shows: the server link's state and the queue's pause as the server last told it. */
let connection: Connection = 'connecting';
let queuePause: QueuePause | null = null;

function send(message: ExtensionMessage): void {
  link?.send(message);
}

async function setBadge(text: string, color: string, title: string): Promise<void> {
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeTextColor({ color: '#ffffff' });
  await chrome.action.setTitle({ title });
}

/** Tell the user the queue stopped. Only the user resumes it (dashboard or `scenewright queue resume`). */
async function notifyPause(pause: QueuePause): Promise<void> {
  if (!pause.paused) return;
  const why = pause.reason === 'user' ? 'paused by you' : `stopped: Flow showed ${pause.reason?.replace(/_/g, ' ')}`;
  await setBadge('STOP', '#b00020', `Scenewright queue ${why}`);
  if (pause.reason !== 'user') {
    await chrome.notifications.create(`pause-${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icon-128.png',
      title: 'Scenewright stopped the queue',
      message: `Flow showed ${pause.reason?.replace(/_/g, ' ')}. Check the Flow tab yourself, then resume with "scenewright queue resume".`,
      priority: 2,
    });
  }
}

async function findFlowTab(url: string | null): Promise<chrome.tabs.Tab | undefined> {
  const tabs = await chrome.tabs.query({ url: 'https://flow.google.com/*' });
  if (!url) return tabs.find((tab) => tab.active) ?? tabs[0];
  return tabs.find((tab) => tab.url?.startsWith(url));
}

/** The unit of work in hand and the Flow tab running it. */
const work = new WorkTracker({
  findTab: findFlowTab,
  sendToTab: (tabId, request) => chrome.tabs.sendMessage<BackgroundRequest, unknown>(tabId, request),
  reloadTab: (tabId) => chrome.tabs.reload(tabId),
  openTab: async (url) => (await chrome.tabs.create({ url, active: true })).id,
  sendToServer: (message) => link?.send(message) ?? false,
  setBadge,
});

function onServerMessage(message: ServerMessage): void {
  switch (message.type) {
    case 'welcome':
      connection = 'connected';
      queuePause = message.pause.paused ? message.pause : null;
      void (message.pause.paused ? notifyPause(message.pause) : setBadge('', '#000000', 'Scenewright: connected'));
      return;
    case 'queue.paused':
      queuePause = message.pause.paused ? message.pause : null;
      void notifyPause(message.pause);
      return;
    case 'queue.resumed':
      queuePause = null;
      void setBadge('', '#000000', 'Scenewright: connected');
      return;
    case 'extension.reload':
      // Sent only between units. Content scripts of the old build are cut off by
      // the reload, so the new build reloads the Flow tabs once it starts.
      void chrome.storage.local.set({ [RELOAD_TABS_KEY]: true }).then(() => chrome.runtime.reload());
      return;
    case 'job.submit_decision':
      decisions.get(`job:${message.job_id}`)?.({ allowed: message.allowed, reason: message.reason });
      decisions.delete(`job:${message.job_id}`);
      if (refusalEndsWork(message)) endRefused({ job_id: message.job_id, batch_id: null });
      return;
    case 'batch.send_decision':
      decisions.get(`batch:${message.batch_id}`)?.({ allowed: message.allowed, reason: message.reason });
      decisions.delete(`batch:${message.batch_id}`);
      if (refusalEndsWork(message)) endRefused({ job_id: null, batch_id: message.batch_id });
      return;
    case 'abort':
      void abortUnit({ job_id: message.job_id, batch_id: message.batch_id, collect_id: message.collect_id ?? null });
      return;
    default:
      if (isRunnable(message)) void work.assign(message);
  }
}

/**
 * The server refused the submit and released the unit, so the driver stops
 * without a terminal message: forget the work so heartbeats for it stop.
 */
function endRefused(ids: { job_id: string | null; batch_id: string | null }): void {
  if (work.clearIf(ids)) void setBadge('', '#000000', 'Scenewright: connected');
}

/**
 * Stop the named unit: forget it (so no intent or real input for it is
 * accepted from here on), end its download wait, and tell its tab to stop
 * the run. An abort for any other unit changes nothing.
 */
async function abortUnit(ids: UnitIds): Promise<void> {
  const tabId = work.tabId;
  if (!work.clearIf(ids)) return;
  // Only the held unit's run can have begun a download: end its wait now, so the run stops promptly.
  downloads.cancel('the run was aborted');
  if (tabId === null) return;
  await chrome.tabs.sendMessage(tabId, { kind: 'abort', ids } satisfies BackgroundRequest).catch(() => undefined);
}

function onServerClose(): void {
  // No decision can arrive any more: refuse every pending submit so nothing is clicked.
  for (const resolve of decisions.values()) resolve({ allowed: false, reason: 'server disconnected' });
  decisions.clear();
  const held = work.ids();
  if (held) void abortUnit(held);
  selfCheck?.stop();
  connection = UNREACHABLE.state;
  void setBadge(UNREACHABLE.text, UNREACHABLE.color, UNREACHABLE.title);
  void explainDisconnect();
}

/** Replace the generic "not reachable" badge with the real reason when the server is up (e.g. not paired). */
async function explainDisconnect(): Promise<void> {
  if (!serverBaseUrl) return;
  const probe = ++closeProbe;
  const badge = await disconnectBadge({ baseUrl: serverBaseUrl, extensionId: chrome.runtime.id, fetch: (input, init) => fetch(input, init) });
  // A newer close, or a reconnect, owns the badge now.
  if (probe !== closeProbe || link?.open) return;
  connection = badge.state;
  await setBadge(badge.text, badge.color, badge.title);
}

function awaitDecision(key: string, message: ExtensionMessage): Promise<Decision> {
  return new Promise((resolve) => {
    decisions.get(key)?.({ allowed: false, reason: 'superseded' });
    decisions.set(key, resolve);
    if (!link?.send(message)) {
      decisions.delete(key);
      resolve({ allowed: false, reason: 'server not connected' });
    }
  });
}

const NOT_RUNNING = 'not the tab and page running this work (it was aborted, lost or ended)';

const tabFront: TabFrontApi = {
  getTab: (tabId) => chrome.tabs.get(tabId),
  activate: async (tabId) => {
    await chrome.tabs.update(tabId, { active: true });
  },
  windowState: async (windowId) => (await chrome.windows.get(windowId)).state,
  sleep,
};

/**
 * Real input for the run of `ids` in document `doc`. Checked when asked and
 * again before every input event: once the unit is aborted, lost or ended,
 * nothing more is pressed.
 */
async function realInput(tab: chrome.tabs.Tab | undefined, kind: 'click' | 'key', doc: string, ids: UnitIds, run: string, target: RealClickTarget = 'submit') {
  if (!tab?.id || !tab.url) return { ok: false as const, code: 'DEBUGGER_FAILED' as const, message: 'no Flow tab' };
  const tabId = tab.id;
  if (!work.runs(tabId, doc, ids)) return { ok: false as const, code: 'DEBUGGER_FAILED' as const, message: NOT_RUNNING };
  const front = await bringTabToFront(tabFront, tabId).catch((error: unknown) => ({ ok: false as const, message: `Could not show the Flow tab: ${String(error)}` }));
  if (!front.ok) return { ok: false as const, code: 'DEBUGGER_FAILED' as const, message: front.message };
  if (!work.runs(tabId, doc, ids)) return { ok: false as const, code: 'DEBUGGER_FAILED' as const, message: NOT_RUNNING };
  const stillRuns = () => {
    if (!work.runs(tabId, doc, ids)) throw new Error(NOT_RUNNING);
  };
  const outcome = await withInputDebugger(chromeDebugger(), { id: tabId, url: tab.url }, async (sendInput) => {
    const send = guardInput(sendInput, stillRuns);
    if (kind === 'key') {
      await pressEnter(send, sleep, Math.random);
      return;
    }
    // Positions are computed only now, with the debugger attached: Chrome's bar moves the page.
    await sleep(400);
    const located = await chrome.tabs.sendMessage<BackgroundRequest, LocateResponse>(tabId, { kind: 'locate', target, ids, run });
    if (!located.ok) throw new Error(located.error);
    const plan = planHumanClick(located.rect, located.viewport, lastPointer);
    await runClickPlan(send, plan, sleep);
    lastPointer = plan.target;
  });
  return outcome.ok ? { ok: true as const } : outcome;
}

async function fetchUpload(url: string): Promise<FetchUploadResponse> {
  // An upload job's file, or a character job's portrait or body picture.
  if (!/^http:\/\/127\.0\.0\.1:\d+\/jobs\/[^/?]+\/upload-file(\?slot=(portrait|body))?$/.test(url)) return { ok: false, error: 'unexpected upload URL' };
  try {
    const response = await fetch(url);
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { ok: true, base64: btoa(binary) };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

async function handleContent(request: ContentRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const tab = sender.tab;
  if (!tab?.url?.startsWith('https://flow.google.com/')) return { ok: false, error: 'not a Flow tab' };
  switch (request.kind) {
    case 'to-server': {
      send(request.message);
      // Only a message from the run holding the unit it names ends that unit here.
      if (tab.id !== undefined && work.endIf(tab.id, request.doc, request.message)) await setBadge('', '#000000', 'Scenewright: connected');
      return { ok: true };
    }
    case 'submit-intent': {
      const ids = { job_id: request.message.job_id, batch_id: null };
      if (tab.id === undefined || !work.runs(tab.id, request.doc, ids)) return { allowed: false, reason: NOT_RUNNING } satisfies Decision;
      return awaitDecision(`job:${request.message.job_id}`, request.message);
    }
    case 'send-intent': {
      const ids = { job_id: null, batch_id: request.message.batch_id };
      if (tab.id === undefined || !work.runs(tab.id, request.doc, ids)) return { allowed: false, reason: NOT_RUNNING } satisfies Decision;
      return awaitDecision(`batch:${request.message.batch_id}`, request.message);
    }
    case 'real-click':
      return realInput(tab, 'click', request.doc, request.ids, request.run, request.target);
    case 'real-key':
      return realInput(tab, 'key', request.doc, request.ids, request.run);
    case 'download-begin':
    case 'download-wait': {
      // Only the run holding the unit downloads, and each run waits only on the download it began.
      if (tab.id === undefined || !work.runs(tab.id, request.doc, request.ids)) return { ok: false, error: NOT_RUNNING };
      const owner = `${request.doc}/${request.run}`;
      if (request.kind === 'download-wait') return downloads.wait(owner, request.timeout_ms);
      downloads.begin(request.media, owner);
      return { ok: true };
    }
    case 'fetch-upload':
      return fetchUpload(request.url);
    case 'content-ready':
      if (tab.id !== undefined) work.onContentReady(tab.id, request.doc);
      return { ok: true };
    case 'wake':
      link?.connect();
      return { ok: true };
  }
}

async function popupStatus(): Promise<PopupStatus> {
  const held = work.message;
  const flowTabs = await chrome.tabs.query({ url: 'https://flow.google.com/*' });
  return {
    version: VERSION,
    port: serverPort,
    extension_id: chrome.runtime.id,
    connection,
    pause: queuePause,
    work: held ? summarizeWork(held) : null,
    work_tab_id: work.tabId,
    flow_tab_open: flowTabs.length > 0,
  };
}

async function focusTab(tab: chrome.tabs.Tab): Promise<void> {
  if (tab.id === undefined) return;
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

async function handlePopup(request: PopupRequest): Promise<PopupStatus | PopupActionResponse> {
  switch (request.kind) {
    case 'popup-status':
      return popupStatus();
    case 'popup-show-flow': {
      const tabId = work.tabId;
      const tab = tabId !== null ? await chrome.tabs.get(tabId).catch(() => undefined) : await findFlowTab(null);
      if (tab) await focusTab(tab);
      else await chrome.tabs.create({ url: FLOW_HOME_URL });
      return { ok: true };
    }
    case 'popup-open-dashboard':
      if (!serverBaseUrl) return { ok: false, error: 'the server address is not known yet' };
      await chrome.tabs.create({ url: `${serverBaseUrl}/` });
      return { ok: true };
    case 'popup-set-port': {
      const port = request.port;
      if (!Number.isInteger(port) || port < 1024 || port > 65535) return { ok: false, error: 'Use a port between 1024 and 65535.' };
      // A reload cuts off the run in the Flow tab: never while work is held.
      if (work.message) return { ok: false, error: 'Scenewright is working in Flow. Change the port when it is idle.' };
      await chrome.storage.local.set({ serverPort: port });
      // Answer first: the reload closes the popup's message channel.
      setTimeout(() => chrome.runtime.reload(), 100);
      return { ok: true };
    }
  }
}

/** A message from this extension's own popup page (content scripts always come with a tab). */
const fromPopup = (sender: chrome.runtime.MessageSender) =>
  sender.id === chrome.runtime.id && !sender.tab && sender.url?.startsWith(chrome.runtime.getURL('popup.html')) === true;

chrome.runtime.onMessage.addListener((request: ContentRequest | PopupRequest, sender, sendResponse) => {
  if (fromPopup(sender)) {
    if (!request.kind.startsWith('popup-')) return false;
    handlePopup(request as PopupRequest).then(sendResponse, (error: unknown) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (request.kind.startsWith('popup-')) return false;
  handleContent(request as ContentRequest, sender).then(sendResponse, (error: unknown) => sendResponse({ ok: false, error: String(error) }));
  return true;
});

// A Flow tab finished loading (hand over waiting work), or the work's tab left Flow or was discarded.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => work.onTabUpdated(tabId, info, tab));
// The work's tab was closed: its run is gone, so the server gives the unit back.
chrome.tabs.onRemoved.addListener((tabId) => work.onTabRemoved(tabId));
// Chrome swapped the work's tab for another (prerender, instant page): the run went with the old one.
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => work.onTabReplaced(addedTabId, removedTabId));

const selfCheckTabs: TabsApi = {
  query: (info) => chrome.tabs.query(info),
  create: (props) => chrome.tabs.create(props),
  get: (tabId) => chrome.tabs.get(tabId),
  sendMessage: (tabId, message) => chrome.tabs.sendMessage<BackgroundRequest, unknown>(tabId, message),
};

/** After a server-requested reload, give every Flow tab this build's content script. */
async function reloadFlowTabsAfterUpdate(): Promise<void> {
  const flag = await chrome.storage.local.get(RELOAD_TABS_KEY);
  if (!flag[RELOAD_TABS_KEY]) return;
  await chrome.storage.local.remove(RELOAD_TABS_KEY);
  for (const tab of await chrome.tabs.query({ url: 'https://flow.google.com/*' })) {
    if (tab.id !== undefined) await chrome.tabs.reload(tab.id);
  }
}

async function start(): Promise<void> {
  await reloadFlowTabsAfterUpdate().catch(() => undefined);
  const stored = await chrome.storage.local.get('serverPort');
  const port = Number(stored.serverPort) || DEFAULT_PORT;
  serverPort = port;
  serverBaseUrl = `http://127.0.0.1:${port}`;
  selfCheck = new SelfCheckPoller({
    baseUrl: serverBaseUrl,
    fetch: (input, init) => fetch(input, init),
    sleep,
    log: (message) => console.warn(message),
    run: async (request) => {
      const outcome = await runSelfCheckInTab(selfCheckTabs, request, sleep);
      // A Flow warning seen during the check stops the queue like one seen during a job.
      const restriction = outcome.report?.restriction;
      if (restriction) send({ type: 'warning', kind: restriction.kind, text: restriction.text, job_id: null, batch_id: null });
      return outcome;
    },
  });
  link = new ServerLink(
    `ws://127.0.0.1:${port}/ws/extension`,
    {
      onOpen: () => {
        void findFlowTab(null).then((tab) => send({ type: 'hello', extension_version: VERSION, flow_tab_url: tab?.url ?? null }));
        selfCheck?.start();
      },
      onMessage: onServerMessage,
      onClose: onServerClose,
    },
    () => {
      void work.tick();
      return work.heartbeat();
    },
  );
  link.connect();
}

// Backstop for the keepalive: if Chrome stopped the worker anyway (or the
// server was down), the alarm starts it again and it reconnects without
// waiting for a Flow tab. Registered at top level so the wake-up reaches it.
const RECONNECT_ALARM = 'scenewright-reconnect';
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) link?.connect();
});
void chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });

void start();
