// Isolated-world content script for https://flow.google.com/*. It reads and
// operates visible controls only; it never touches page scripts, network
// requests or reCAPTCHA. Generate is pressed by the background through
// chrome.debugger; everything else here is ordinary DOM interaction.
import type { ExtensionMessage } from '@scenewright/shared';
import { labelsFor } from '../flow/labels.js';
import { FlowPage, type Clock } from '../flow/flow-page.js';
import { runSelfCheck } from '../flow/self-check.js';
import type { BackgroundRequest, ContentRequest, FetchUploadResponse, LocateResponse, RunResponse, RunnableMessage, SelfCheckResponse } from '../runtime-messages.js';
import { downloadBatchItems, reconcileAgentBatch, runAgentBatch } from './agent-driver.js';
import { reconcileClickJob, runClickJob } from './click-driver.js';
import type { Decision, DownloadResult, DriverHost, RealInputResult } from './driver-host.js';

const clock: Clock = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

/** Names this document, so the background can tell a reload of the tab running its work from the same page. */
const DOC = crypto.randomUUID();
let work: Promise<void> = Promise.resolve();
let aborted = false;
let lastProjectUrl: string | null = null;
/** The unit being run, for warnings raised outside a driver (the pre-click check in `locate`). */
let currentIds: { job_id: string | null; batch_id: string | null } = { job_id: null, batch_id: null };

function ask<T>(request: ContentRequest): Promise<T> {
  return chrome.runtime.sendMessage<ContentRequest, T>(request);
}

const host: DriverHost = {
  clock,
  send: (message: ExtensionMessage) => void ask({ kind: 'to-server', message }).catch(() => undefined),
  submitIntent: (message) => ask<Decision>({ kind: 'submit-intent', message }).catch(() => ({ allowed: false, reason: 'background unreachable' })),
  sendIntent: (message) => ask<Decision>({ kind: 'send-intent', message }).catch(() => ({ allowed: false, reason: 'background unreachable' })),
  realClick: (target) =>
    ask<RealInputResult>({ kind: 'real-click', target }).catch((error: unknown) => ({ ok: false, code: 'DEBUGGER_FAILED', message: String(error) })),
  realKey: (key) =>
    ask<RealInputResult>({ kind: 'real-key', key }).catch((error: unknown) => ({ ok: false, code: 'DEBUGGER_FAILED', message: String(error) })),
  async download(media, start, timeoutMs): Promise<DownloadResult> {
    await ask({ kind: 'download-begin', media });
    await start();
    return ask<DownloadResult>({ kind: 'download-wait', timeout_ms: timeoutMs });
  },
  async fetchUpload(url) {
    const response = await ask<FetchUploadResponse>({ kind: 'fetch-upload', url });
    if (!response.ok) throw new Error(`Upload file unavailable: ${response.error}`);
    return Uint8Array.from(atob(response.base64), (c) => c.charCodeAt(0)).buffer;
  },
  isAborted: () => aborted,
};

function pageFor(language: 'en'): FlowPage {
  return new FlowPage(document, labelsFor(language), clock);
}

function projectUrlFromLocation(): string | null {
  return /^https:\/\/flow\.google\.com\/project\/[0-9a-f-]{36}/.exec(location.href)?.[0] ?? null;
}

function idsOf(message: RunnableMessage): { job_id: string | null; batch_id: string | null } {
  if (message.type === 'job.assign' || message.type === 'job.reconcile') return { job_id: message.job.job_id, batch_id: null };
  if (message.type === 'batch.download') return { job_id: null, batch_id: message.batch_id };
  return { job_id: null, batch_id: message.batch.batch_id };
}

async function run(message: RunnableMessage): Promise<void> {
  currentIds = idsOf(message);
  switch (message.type) {
    case 'job.assign':
      lastProjectUrl = message.job.flow_project_url;
      return runClickJob(pageFor(message.job.ui_language), host, message.job);
    case 'job.reconcile':
      lastProjectUrl = message.job.flow_project_url;
      return reconcileClickJob(pageFor(message.job.ui_language), host, message.job, message.known_media_ids);
    case 'batch.assign':
      lastProjectUrl = message.batch.flow_project_url;
      return runAgentBatch(pageFor(message.batch.ui_language), host, message.batch);
    case 'batch.reconcile':
      lastProjectUrl = message.batch.flow_project_url;
      return reconcileAgentBatch(pageFor(message.batch.ui_language), host, message.batch, message.known_media_ids);
    case 'batch.download': {
      const projectUrl = lastProjectUrl ?? projectUrlFromLocation();
      if (!projectUrl) {
        host.send({ type: 'batch.failed', batch_id: message.batch_id, code: 'WRONG_PROJECT', message: 'Flow project tab not open' });
        return;
      }
      return downloadBatchItems(pageFor('en'), host, { batch_id: message.batch_id, flow_project_url: projectUrl }, message.items);
    }
  }
}

chrome.runtime.onMessage.addListener((request: BackgroundRequest, _sender, sendResponse) => {
  if (request.kind === 'abort') {
    aborted = true;
    sendResponse({ ok: true });
    return false;
  }
  if (request.kind === 'locate') {
    let response: LocateResponse;
    try {
      // Last check before the real click lands: never click while Flow shows a warning.
      const page = pageFor('en');
      const restriction = page.restriction();
      if (restriction) {
        host.send({ type: 'warning', kind: restriction.kind, text: restriction.text, ...currentIds });
        throw new Error(`Flow warning visible (${restriction.kind}); not clicking`);
      }
      const rect = page.submitRect();
      response = { ok: true, rect, viewport: { width: window.innerWidth, height: window.innerHeight } };
    } catch (error) {
      response = { ok: false, error: (error as Error).message };
    }
    sendResponse(response);
    return false;
  }
  if (request.kind === 'selfcheck') {
    // Read-only DOM lookup; safe to run beside a job because it never acts on the page.
    runSelfCheck(pageFor('en'), clock, request.expected_project_url).then(
      (report) => sendResponse({ ok: true, report } satisfies SelfCheckResponse),
      (error: unknown) => sendResponse({ ok: false, error: String(error) } satisfies SelfCheckResponse),
    );
    return true;
  }
  // Work arrives one unit at a time; queue it in case the next message beats the previous run's cleanup.
  sendResponse({ ok: true, doc: DOC } satisfies RunResponse);
  work = work.then(async () => {
    aborted = false;
    try {
      await run(request.message);
    } catch (error) {
      console.error('Scenewright driver error', error);
    }
  });
  return false;
});

// A new document: if the background held work for this tab, the run in the previous document is gone.
void ask({ kind: 'content-ready', doc: DOC }).catch(() => undefined);
