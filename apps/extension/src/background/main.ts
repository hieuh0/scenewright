import type { ExtensionMessage, QueuePause, ServerMessage } from '@scenewright/shared';
import type { BackgroundRequest, ContentRequest, FetchUploadResponse, LocateResponse, RunnableMessage } from '../runtime-messages.js';
import { isRunnable } from '../runtime-messages.js';
import { chromeDebugger, pressEnter, withInputDebugger } from './cdp-input.js';
import { DownloadWatcher } from './downloads.js';
import { planHumanClick, runClickPlan, type Point } from './human-mouse.js';
import { UNREACHABLE, disconnectBadge } from './pairing-hint.js';
import { refusalEndsWork } from './refusal.js';
import { SelfCheckPoller, runSelfCheckInTab, type TabsApi } from './self-check-poller.js';
import { ServerLink } from './server-link.js';

const VERSION = chrome.runtime.getManifest().version;
const DEFAULT_PORT = 8787;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Decision = { allowed: boolean; reason: string | null };

const decisions = new Map<string, (decision: Decision) => void>();
const downloads = new DownloadWatcher(chrome.downloads);
let link: ServerLink | null = null;
let current: { message: RunnableMessage; tabId: number | null } | null = null;
let lastPointer: Point | null = null;
let lastProjectUrl: string | null = null;
let selfCheck: SelfCheckPoller | null = null;
let serverBaseUrl: string | null = null;
let closeProbe = 0;

const TERMINAL = new Set(['job.downloaded', 'job.uploaded', 'job.failed', 'batch.done', 'batch.failed', 'warning']);

function workIds(message: RunnableMessage): { job_id: string | null; batch_id: string | null } {
  if (message.type === 'job.assign' || message.type === 'job.reconcile') return { job_id: message.job.job_id, batch_id: null };
  if (message.type === 'batch.download') return { job_id: null, batch_id: message.batch_id };
  return { job_id: null, batch_id: message.batch.batch_id };
}

function projectUrl(message: RunnableMessage): string | null {
  if (message.type === 'job.assign' || message.type === 'job.reconcile') return message.job.flow_project_url;
  if (message.type === 'batch.assign' || message.type === 'batch.reconcile') return message.batch.flow_project_url;
  return null;
}

function send(message: ExtensionMessage): void {
  link?.send(message);
}

async function setBadge(text: string, color: string, title: string): Promise<void> {
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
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

/** Hand the current work to the content script of the Flow project tab (waits for the tab if needed). */
async function deliver(): Promise<void> {
  if (!current) return;
  const work = current;
  const url = projectUrl(work.message) ?? lastProjectUrl;
  lastProjectUrl = url;
  const tab = await findFlowTab(url);
  if (!tab?.id || tab.status !== 'complete') {
    await setBadge('OPEN', '#e37400', 'Open the Flow project tab to continue');
    return;
  }
  work.tabId = tab.id;
  const request: BackgroundRequest = { kind: 'run', message: work.message };
  try {
    await chrome.tabs.sendMessage(tab.id, request);
    await setBadge('RUN', '#1a73e8', 'Scenewright is working in the Flow tab');
  } catch {
    await setBadge('OPEN', '#e37400', 'Reload the Flow tab so Scenewright can reach it');
  }
}

function onServerMessage(message: ServerMessage): void {
  switch (message.type) {
    case 'welcome':
      void (message.pause.paused ? notifyPause(message.pause) : setBadge('', '#000000', 'Scenewright: connected'));
      return;
    case 'queue.paused':
      void notifyPause(message.pause);
      return;
    case 'queue.resumed':
      void setBadge('', '#000000', 'Scenewright: connected');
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
      void abortCurrent();
      return;
    default:
      if (isRunnable(message)) {
        current = { message, tabId: null };
        void deliver();
      }
  }
}

/**
 * The server refused the submit and released the unit, so the driver stops
 * without a terminal message: forget the work so heartbeats for it stop.
 */
function endRefused(ids: { job_id: string | null; batch_id: string | null }): void {
  if (!current) return;
  const work = workIds(current.message);
  if ((ids.job_id !== null && work.job_id === ids.job_id) || (ids.batch_id !== null && work.batch_id === ids.batch_id)) {
    current = null;
    void setBadge('', '#000000', 'Scenewright: connected');
  }
}

async function abortCurrent(): Promise<void> {
  const tabId = current?.tabId;
  current = null;
  if (tabId) await chrome.tabs.sendMessage(tabId, { kind: 'abort' } satisfies BackgroundRequest).catch(() => undefined);
}

function onServerClose(): void {
  // No decision can arrive any more: refuse every pending submit so nothing is clicked.
  for (const resolve of decisions.values()) resolve({ allowed: false, reason: 'server disconnected' });
  decisions.clear();
  void abortCurrent();
  selfCheck?.stop();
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

async function realInput(tab: chrome.tabs.Tab | undefined, kind: 'click' | 'key') {
  if (!tab?.id || !tab.url) return { ok: false as const, code: 'DEBUGGER_FAILED' as const, message: 'no Flow tab' };
  const tabId = tab.id;
  const outcome = await withInputDebugger(chromeDebugger(), { id: tabId, url: tab.url }, async (sendInput) => {
    if (kind === 'key') {
      await pressEnter(sendInput, sleep, Math.random);
      return;
    }
    // Positions are computed only now, with the debugger attached: Chrome's bar moves the page.
    await sleep(400);
    const located = await chrome.tabs.sendMessage<BackgroundRequest, LocateResponse>(tabId, { kind: 'locate', target: 'submit' });
    if (!located.ok) throw new Error(located.error);
    const plan = planHumanClick(located.rect, located.viewport, lastPointer);
    await runClickPlan(sendInput, plan, sleep);
    lastPointer = plan.target;
  });
  return outcome.ok ? { ok: true as const } : outcome;
}

async function fetchUpload(url: string): Promise<FetchUploadResponse> {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/jobs\/[^/]+\/upload-file$/.test(url)) return { ok: false, error: 'unexpected upload URL' };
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
      const ended =
        TERMINAL.has(request.message.type) ||
        (request.message.type === 'job.submitted' && !request.message.accepted) ||
        (request.message.type === 'batch.sent' && !request.message.accepted);
      // A batch keeps running after one job's download; it ends with batch.done or batch.failed.
      const batchItem = current?.message.type === 'batch.download' && request.message.type.startsWith('job.');
      if (ended && !batchItem) {
        current = null;
        await setBadge('', '#000000', 'Scenewright: connected');
      }
      return { ok: true };
    }
    case 'submit-intent':
      return awaitDecision(`job:${request.message.job_id}`, request.message);
    case 'send-intent':
      return awaitDecision(`batch:${request.message.batch_id}`, request.message);
    case 'real-click':
      return realInput(tab, 'click');
    case 'real-key':
      return realInput(tab, 'key');
    case 'download-begin':
      downloads.begin(request.media);
      return { ok: true };
    case 'download-wait':
      return downloads.wait(request.timeout_ms);
    case 'fetch-upload':
      return fetchUpload(request.url);
  }
}

chrome.runtime.onMessage.addListener((request: ContentRequest, sender, sendResponse) => {
  handleContent(request, sender).then(sendResponse, (error: unknown) => sendResponse({ ok: false, error: String(error) }));
  return true;
});

// A Flow tab finished loading: retry handing over work that was waiting for it.
chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
  if (info.status === 'complete' && tab.url?.startsWith('https://flow.google.com/') && current && current.tabId === null) void deliver();
});

const selfCheckTabs: TabsApi = {
  query: (info) => chrome.tabs.query(info),
  create: (props) => chrome.tabs.create(props),
  get: (tabId) => chrome.tabs.get(tabId),
  sendMessage: (tabId, message) => chrome.tabs.sendMessage<BackgroundRequest, unknown>(tabId, message),
};

async function start(): Promise<void> {
  const stored = await chrome.storage.local.get('serverPort');
  const port = Number(stored.serverPort) || DEFAULT_PORT;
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
    () => (current ? { type: 'heartbeat', ...workIds(current.message) } : null),
  );
  link.connect();
}

void start();
