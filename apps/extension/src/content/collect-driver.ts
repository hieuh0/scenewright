import { normalizePrompt, promptForms, type CollectItem, type CollectSpec, type ObservedMedia } from '@scenewright/shared';
import { ResultGoneError, type FlowPage } from '../flow/flow-page.js';
import { takeResult } from './click-driver.js';
import { Aborted, Stopped, ensureProjectGrid, guard, type DriverHost } from './driver-host.js';
import { forgetTile, generateCalls, heldTiles, trackTile, trackedTile } from './tile-tracker.js';

/** The prompts a job's result may show: as typed, and with its mentions as Flow shows them. */
function promptsOf(item: CollectItem): string[] {
  return item.prompt ? promptForms(item.prompt, item.characters) : [];
}

const shows = (item: CollectItem, media: ObservedMedia) => media.prompt !== null && promptsOf(item).some((p) => normalizePrompt(p) === media.prompt);

/**
 * One collect pass: look once over the project grid for the results of
 * submitted jobs that render in Flow, and download the finished ones.
 *
 * A job whose tile was kept at its submit (see tile-tracker) gets the result
 * of that very tile once it is done: no prompt has to be matched. Any other
 * job falls back to the grid: a result is its when it is new to the job (not
 * among the results shown before its submit) and its detail page shows the
 * job's prompt. Tiles still rendering are not opened, nor are tiles an earlier
 * pass found to belong to no job (`skip_ids`); a detail page whose media id is
 * in `skip_ids` (a result another job already has) is never a job's result
 * either. A failure is reported only for
 * the job whose result tile shows it. Never submits, never waits for Flow:
 * the server decides when to look again.
 */
export async function collectJobs(page: FlowPage, host: DriverHost, spec: CollectSpec): Promise<void> {
  const ids = { job_id: null, batch_id: null };
  const projectUrl = spec.flow_project_url;
  const waiting = new Map(spec.items.map((item) => [item.job_id, item]));
  const percent = new Map<string, number | null>();
  const matched: string[] = [];
  const unmatched: string[] = [];
  const from = { collect_id: spec.collect_id };
  let error: string | null = null;
  /** Every result that could be a job's was looked at: a job not found is not in Flow yet. */
  let complete: boolean;

  /** Report `item`'s result, whose detail page is open (or only its failure); ends on the grid. */
  const deliver = async (item: CollectItem, id: string, media: ObservedMedia | null, failure: string | null) => {
    waiting.delete(item.job_id);
    forgetTile(item.job_id);
    matched.push(id);
    const failed = failure ?? (media?.status === 'failed' ? media.failure_text : null);
    if (failed || !media) {
      host.send({ type: 'job.failed', job_id: item.job_id, ...from, code: 'FLOW_REJECTED', message: 'Flow reported the generation as failed', failure_text: failed });
      await page.backToGrid(projectUrl);
      return;
    }
    try {
      await takeResult(page, host, item, media, projectUrl, from);
    } catch (cause) {
      if (cause instanceof Aborted || cause instanceof Stopped) throw cause;
      const message = `Generated as ${media.media_id} but the download failed: ${(cause as Error).message}`;
      host.send({ type: 'job.failed', job_id: item.job_id, ...from, code: 'DOWNLOAD_FAILED', message, failure_text: null });
      await page.backToGrid(projectUrl);
    }
  };

  try {
    await ensureProjectGrid(page, projectUrl);
    guard(page, host, ids);
    await page.setAgentPanel(false);
    const deadline = host.clock.now() + spec.budget_s * 1000;
    const skip = new Set(spec.skip_ids);
    complete = true;
    const outOfTime = () => {
      if (host.clock.now() < deadline) return false;
      complete = false;
      return true;
    };

    // 1. Jobs whose tile was kept at their submit.
    for (const item of [...waiting.values()]) {
      if (outOfTime()) break;
      guard(page, host, ids);
      const held = trackedTile(item.job_id);
      if (!held) continue;
      let state = page.tileState(held.tile);
      if (state.state === 'gone') {
        // The grid was drawn again: a tile still rendering still carries the prompt as its label.
        const again = page.renderingTileFor(held.prompts, heldTiles());
        if (!again) {
          forgetTile(item.job_id);
          continue;
        }
        trackTile(item.job_id, again, held.prompts);
        state = page.tileState(again);
      }
      console.info('[Scenewright] collect: kept tile', { job_id: item.job_id, state: state.state, label: held.tile.getAttribute('aria-label')?.slice(0, 60) ?? null, connected: held.tile.isConnected });
      if (state.state === 'rendering') {
        percent.set(item.job_id, state.percent);
        continue;
      }
      if (state.state !== 'done' || state.id === null || skip.has(state.id)) {
        forgetTile(item.job_id);
        continue;
      }
      console.info('[Scenewright] collect: result from the tile kept at submit', {
        job_id: item.job_id,
        id: state.id,
        last_generate_call_end: generateCalls().at(-1)?.end ?? null,
      });
      if (state.failure) {
        await deliver(item, state.id, null, state.failure);
        continue;
      }
      try {
        await page.openDetail(state.id);
      } catch (cause) {
        if (cause instanceof ResultGoneError) {
          forgetTile(item.job_id);
          continue;
        }
        throw cause;
      }
      const media = page.readDetail(promptsOf(item));
      if (skip.has(media.media_id)) {
        // A result another job already has: video tiles are keyed by title and place, which
        // shift when a newer result gets the same title (seen 09/12), so a kept key can point at it.
        console.warn('[Scenewright] collect: the kept tile opened a result another job has; matching by prompt instead', item.job_id);
        forgetTile(item.job_id);
        unmatched.push(state.id);
        await page.backToGrid(projectUrl);
        continue;
      }
      if (media.prompt !== null && !shows(item, media)) {
        // Never expected: the kept tile's page shows another prompt. Leave it to the prompt match below.
        console.warn('[Scenewright] collect: the kept tile shows another prompt; matching by prompt instead', item.job_id);
        forgetTile(item.job_id);
        await page.backToGrid(projectUrl);
        continue;
      }
      await deliver(item, state.id, media, null);
    }

    // 2. Every other waiting job: match new results by the prompt on their detail page.
    const keptByOthers = new Set<string>();
    for (const item of waiting.values()) {
      const held = trackedTile(item.job_id);
      const state = held ? page.tileState(held.tile) : null;
      if (state?.state === 'done' && state.id) keptByOthers.add(state.id);
    }
    const unkept = [...waiting.values()].filter((item) => !trackedTile(item.job_id));
    if (unkept.length) console.info('[Scenewright] collect: matching by prompt for', unkept.map((item) => item.job_id));
    const rendering = new Set(page.pendingResultIds());
    // Keys of same-titled video tiles move between results: look at those tiles whatever their key
    // says, and let the media id of the detail page decide (results other jobs have are in `skip`).
    // Such a tile showing a failure opens no page and names no job: it is left alone.
    const ambiguous = new Set(page.ambiguousTileIds());
    const isNewFor = (item: CollectItem, id: string) => ambiguous.has(id) || !item.known_media_ids.includes(id);
    const candidates = unkept.length
      ? page
          .resultIds()
          .filter((id) => (ambiguous.has(id) ? !page.tileFailureText(id) : !skip.has(id)))
          .filter((id) => !rendering.has(id) && !keptByOthers.has(id) && unkept.some((item) => isNewFor(item, id)))
      : [];
    for (const id of candidates) {
      if (!unkept.some((item) => waiting.has(item.job_id)) || outOfTime()) break;
      guard(page, host, ids);
      const open = unkept.filter((item) => waiting.has(item.job_id) && isNewFor(item, id));
      if (!open.length) continue;
      const tileFailure = page.tileFailureText(id);
      try {
        await page.openDetail(id);
      } catch (cause) {
        if (cause instanceof ResultGoneError) continue;
        throw cause;
      }
      const media = page.readDetail(open.flatMap(promptsOf));
      // A result another job already has (same prompt, made earlier) is never given to a second job.
      const item = skip.has(media.media_id) ? undefined : open.find((candidate) => shows(candidate, media));
      if (!item) {
        unmatched.push(ambiguous.has(id) ? media.media_id : id);
        await page.backToGrid(projectUrl);
        continue;
      }
      await deliver(item, id, media, tileFailure);
    }
  } catch (cause) {
    // A warning or an abort: the server already stopped the queue or the pass; it looks again later.
    if (cause instanceof Aborted || cause instanceof Stopped) return;
    error = (cause as Error).message ?? String(cause);
    complete = false;
  }
  // The pass is alive; and how far each job still rendering is, when its tile shows it.
  for (const rest of waiting.values()) host.send({ type: 'job.status', job_id: rest.job_id, ...from, percent: percent.get(rest.job_id) ?? null });
  host.send({
    type: 'collect.done',
    collect_id: spec.collect_id,
    matched_ids: matched.slice(0, 500),
    unmatched_ids: unmatched.slice(0, 500),
    complete,
    error: error?.slice(0, 2000) ?? null,
  });
}
