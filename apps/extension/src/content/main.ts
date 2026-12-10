// Isolated-world content script for https://flow.google.com/*. It reads and
// operates visible controls only; it never touches page scripts, network
// requests or reCAPTCHA. Generate is pressed by the background through
// chrome.debugger; everything else here is ordinary DOM interaction.
import { labelsFor } from '../flow/labels.js';
import { FlowPage, type Clock } from '../flow/flow-page.js';
import { runSelfCheck } from '../flow/self-check.js';
import {
  sameUnit,
  unitIds,
  type BackgroundRequest,
  type ContentRequest,
  type LocateResponse,
  type RunResponse,
  type RunnableMessage,
  type SelfCheckResponse,
} from '../runtime-messages.js';
import { downloadBatchItems, reconcileAgentBatch, runAgentBatch } from './agent-driver.js';
import { reconcileClickJob, runClickJob } from './click-driver.js';
import { collectJobs } from './collect-driver.js';
import type { DriverHost } from './driver-host.js';
import { RunQueue, hostForRun, type Run } from './run-queue.js';
import { watchGenerateCalls } from './tile-tracker.js';

const clock: Clock = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

/** Names this document, so the background can tell a reload of the tab running its work from the same page. */
const DOC = crypto.randomUUID();
const runs = new RunQueue();
let lastProjectUrl: string | null = null;

function ask<T>(request: ContentRequest): Promise<T> {
  return chrome.runtime.sendMessage<ContentRequest, T>(request);
}

const hostFor = (run: Run): DriverHost => hostForRun(run, { clock, doc: DOC, ask });

/** A FlowPage on `pageClock`: a run's own clock, so its waits end once the run is aborted. */
function pageFor(language: 'en', pageClock: Clock = clock): FlowPage {
  return new FlowPage(document, labelsFor(language), pageClock);
}

function projectUrlFromLocation(): string | null {
  return /^https:\/\/flow\.google\.com\/project\/[0-9a-f-]{36}/.exec(location.href)?.[0] ?? null;
}

async function execute(message: RunnableMessage, host: DriverHost): Promise<void> {
  switch (message.type) {
    case 'job.assign':
      if (message.job.kind !== 'flow_project') lastProjectUrl = message.job.flow_project_url;
      return runClickJob(pageFor(message.job.ui_language, host.clock), host, message.job);
    case 'job.reconcile':
      lastProjectUrl = message.job.flow_project_url;
      return reconcileClickJob(pageFor(message.job.ui_language, host.clock), host, message.job, message.known_media_ids);
    case 'batch.assign':
      lastProjectUrl = message.batch.flow_project_url;
      return runAgentBatch(pageFor(message.batch.ui_language, host.clock), host, message.batch);
    case 'batch.reconcile':
      lastProjectUrl = message.batch.flow_project_url;
      return reconcileAgentBatch(pageFor(message.batch.ui_language, host.clock), host, message.batch, message.known_media_ids);
    case 'batch.download': {
      const projectUrl = lastProjectUrl ?? projectUrlFromLocation();
      if (!projectUrl) {
        host.send({ type: 'batch.failed', batch_id: message.batch_id, code: 'WRONG_PROJECT', message: 'Flow project tab not open' });
        return;
      }
      return downloadBatchItems(pageFor('en', host.clock), host, { batch_id: message.batch_id, flow_project_url: projectUrl }, message.items);
    }
    case 'jobs.collect':
      lastProjectUrl = message.collect.flow_project_url;
      return collectJobs(pageFor(message.collect.ui_language, host.clock), host, message.collect);
  }
}

chrome.runtime.onMessage.addListener((request: BackgroundRequest, _sender, sendResponse) => {
  if (request.kind === 'abort') {
    // Only the named unit's run stops, at its next wait or request; the next unit starts once it has.
    runs.abort(request.ids);
    sendResponse({ ok: true });
    return false;
  }
  if (request.kind === 'locate') {
    let response: LocateResponse;
    try {
      // Last checks before the real click lands: only for the run that asked, never after an abort.
      const run = runs.current;
      if (!run || run.aborted || run.id !== request.run || !sameUnit(run.ids, request.ids)) throw new Error('No run for this unit here (aborted or ended); not clicking');
      // Never click while Flow shows a warning.
      const page = pageFor('en');
      const restriction = page.restriction();
      if (restriction) {
        hostFor(run).send({ type: 'warning', kind: restriction.kind, text: restriction.text, ...run.ids });
        throw new Error(`Flow warning visible (${restriction.kind}); not clicking`);
      }
      const rect = request.target === 'download' ? page.downloadRect() : page.submitRect();
      response = { ok: true, rect, viewport: { width: window.innerWidth, height: window.innerHeight } };
    } catch (error) {
      response = { ok: false, error: (error as Error).message };
    }
    sendResponse(response);
    return false;
  }
  if (request.kind === 'selfcheck') {
    // A plain check is a read-only DOM lookup; a survey first presses the named tabs or panels.
    runSelfCheck(pageFor('en'), clock, request.expected_project_url, 10_000, request.open ?? []).then(
      (report) => sendResponse({ ok: true, report } satisfies SelfCheckResponse),
      (error: unknown) => sendResponse({ ok: false, error: String(error) } satisfies SelfCheckResponse),
    );
    return true;
  }
  // Work arrives one unit at a time; queue it in case the next message beats the previous run's cleanup.
  sendResponse({ ok: true, doc: DOC } satisfies RunResponse);
  const message = request.message;
  runs.enqueue(unitIds(message), (run) => execute(message, hostFor(run)));
  return false;
});

watchGenerateCalls();

// A new document: if the background held work for this tab, the run in the previous document is gone.
void ask({ kind: 'content-ready', doc: DOC }).catch(() => undefined);

/** Keep the background able to reach the server while Flow is open (see the `wake` request). */
const WAKE_INTERVAL_MS = 25_000;
setInterval(() => void ask({ kind: 'wake' }).catch(() => undefined), WAKE_INTERVAL_MS);
