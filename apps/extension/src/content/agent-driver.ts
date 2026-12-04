import { promptAsShown, type AgentBatchSpec, type JobErrorCode, type ObservedMedia, type ProviderJobKind } from '@scenewright/shared';
import { ResultGoneError, type FlowPage } from '../flow/flow-page.js';
import { ensureProjectGrid, failureFor, guard, Stopped, type DriverHost } from './driver-host.js';

const ACCEPT_TIMEOUT_MS = 8000;
const POLL_MS = 3000;
const SETTLE_MS = 10_000;
const HEARTBEAT_EVERY_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 90_000;

/** Observations of this page's results, kept so a download does not reopen each detail page. */
const observedById = new Map<string, ObservedMedia>();

function newText(after: string, before: string): string {
  return after.startsWith(before) ? after.slice(before.length) : after.replace(before, '');
}

class BatchRun {
  constructor(
    readonly page: FlowPage,
    readonly host: DriverHost,
    readonly spec: AgentBatchSpec,
  ) {}

  guard(): void {
    guard(this.page, this.host, { job_id: null, batch_id: this.spec.batch_id });
  }

  fail(code: JobErrorCode, message: string): void {
    this.host.send({ type: 'batch.failed', batch_id: this.spec.batch_id, code, message });
  }
}

/**
 * Wait until Flow Agent is done: its reply says so (or every result is there)
 * and the number of new cards has stopped changing. An error reply from the
 * agent pauses the whole queue like any Flow warning. Then read every new
 * result's detail page and report the observations; the server verifies them.
 */
async function waitAndObserve(run: BatchRun, known: readonly string[], panelBefore: string, trustReply: boolean): Promise<void> {
  const { page, host, spec } = run;
  const clock = host.clock;
  const expected = spec.items.length;
  const deadline = clock.now() + spec.timeout_s * 1000;
  let lastCount = -1;
  let changedAt = clock.now();
  let lastBeat = clock.now();
  let reply = '';
  let timedOut = true;
  while (clock.now() < deadline) {
    run.guard();
    reply = newText(page.agentPanelText(), panelBefore);
    if (page.labels.agentError.test(reply)) {
      host.send({ type: 'warning', kind: 'agent_error', text: reply.slice(-1000), job_id: null, batch_id: spec.batch_id });
      throw new Stopped('Flow Agent reported an error');
    }
    // Only finished images count: Flow shows a tile for each image as soon as it starts.
    const count = page.newMediaIds(known).length;
    if (count !== lastCount) {
      lastCount = count;
      changedAt = clock.now();
    }
    const finished = (trustReply && page.labels.agentDone.test(reply)) || count >= expected;
    if (finished && clock.now() - changedAt >= SETTLE_MS) {
      timedOut = false;
      break;
    }
    if (clock.now() - lastBeat >= HEARTBEAT_EVERY_MS) {
      host.send({ type: 'heartbeat', job_id: null, batch_id: spec.batch_id });
      lastBeat = clock.now();
    }
    await clock.sleep(POLL_MS);
  }

  await page.setAgentPanel(false); // its chat repeats every prompt; keep it out of the detail-page reading
  // Flow shows a mention as the bare name: look for the prompt either way.
  const prompts = spec.items.flatMap((item) => [item.prompt, promptAsShown(item.prompt, spec.characters ?? [])]);
  const items: ObservedMedia[] = [];
  // Extras are reported too (and flagged by the server), up to a sane bound.
  for (const id of page.newMediaIds(known).slice(0, expected * 3)) {
    run.guard();
    try {
      await page.openDetail(id);
    } catch (error) {
      if (error instanceof ResultGoneError) continue;
      throw error;
    }
    const media = page.readDetail(prompts);
    observedById.set(id, media);
    items.push(media);
    await page.backToGrid(spec.flow_project_url);
  }
  host.send({ type: 'batch.observed', batch_id: spec.batch_id, items, agent_reply: reply.slice(-20_000), timed_out: timedOut });
}

/**
 * The `agent` driver: one Flow Agent message for the whole batch, sent with a
 * single real Enter key press after the server recorded the send intent.
 */
export async function runAgentBatch(page: FlowPage, host: DriverHost, spec: AgentBatchSpec): Promise<void> {
  const run = new BatchRun(page, host, spec);
  let sent = false;
  try {
    await ensureProjectGrid(page, spec.flow_project_url);
    run.guard();
    const known = page.mediaIds();
    await page.setAgentPanel(true);
    await page.clearComposer();
    const panelBefore = page.agentPanelText();
    await page.typePromptWithMentions(spec.message, spec.characters ?? []);
    run.guard();
    const decision = await host.sendIntent({ type: 'batch.send_intent', batch_id: spec.batch_id, visible_cost: null, known_media_ids: known.slice(0, 500) });
    if (!decision.allowed) return;
    sent = true;
    run.guard(); // a warning may have appeared while the server decided
    page.composer().focus();
    const key = await host.realKey('Enter');
    if (!key.ok) {
      run.fail(key.code, key.message);
      return;
    }
    const accepted = await page.waitFor(() => page.composerText() === '', ACCEPT_TIMEOUT_MS);
    host.send({ type: 'batch.sent', batch_id: spec.batch_id, accepted: accepted === true });
    if (!accepted) return;
    await waitAndObserve(run, known, panelBefore, true);
  } catch (error) {
    const failure = failureFor(error, sent ? 'after_submit' : 'prepare');
    if (failure) run.fail(failure.code, failure.message);
  }
}

/** The batch message may have been sent before a restart: observe what Flow made, never send again. */
export async function reconcileAgentBatch(page: FlowPage, host: DriverHost, spec: AgentBatchSpec, known: readonly string[]): Promise<void> {
  const run = new BatchRun(page, host, spec);
  try {
    await ensureProjectGrid(page, spec.flow_project_url);
    run.guard();
    await waitAndObserve(run, known, page.agentPanelText(), false);
  } catch (error) {
    const failure = failureFor(error, 'after_submit');
    if (failure) run.fail(failure.code, failure.message);
  }
}

/** Download the verified results of a batch through Flow's menu, one at a time. */
export async function downloadBatchItems(
  page: FlowPage,
  host: DriverHost,
  batch: { batch_id: string; flow_project_url: string },
  items: readonly { job_id: string; media_id: string; kind: ProviderJobKind }[],
): Promise<void> {
  for (const item of items) {
    try {
      guard(page, host, { job_id: item.job_id, batch_id: batch.batch_id });
      await ensureProjectGrid(page, batch.flow_project_url);
      let media = observedById.get(item.media_id);
      if (!media) {
        await page.openDetail(item.media_id);
        media = page.readDetail([]);
        await page.backToGrid(batch.flow_project_url);
      }
      const kind = item.kind === 'i2v' || item.kind === 'r2v' || item.kind === 't2v' ? 'video' : 'image';
      const result = await host.download(kind, () => page.startDownload(item.media_id, kind, () => host.realClick('download')), DOWNLOAD_TIMEOUT_MS);
      if (result.ok) host.send({ type: 'job.downloaded', job_id: item.job_id, media, file_path: result.path });
      else host.send({ type: 'job.failed', job_id: item.job_id, code: 'DOWNLOAD_FAILED', message: result.error, failure_text: null });
    } catch (error) {
      const failure = failureFor(error, 'after_submit');
      if (!failure) return; // stopped by a warning or an abort: the server reconciles later
      host.send({ type: 'job.failed', job_id: item.job_id, code: failure.code, message: failure.message, failure_text: null });
    }
  }
  host.send({ type: 'batch.done', batch_id: batch.batch_id });
}
