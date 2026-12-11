import type { ClickJobSpec, JobErrorCode, ObservedMedia, ProviderJobKind } from '@scenewright/shared';
import { DetailNotOpenedError, FlowUiError, ResultGoneError, type FlowPage } from '../flow/flow-page.js';
import { mentionedNames, promptForms } from '@scenewright/shared';
import { runCharacterJob } from './character-driver.js';
import { runFlowProjectJob } from './project-driver.js';
import { runVoiceJob } from './voice-driver.js';
import { ensureProjectGrid, failureFor, guard, Stopped, type DriverHost } from './driver-host.js';
import { heldTiles, trackTile } from './tile-tracker.js';

/** How long after a submit Flow takes to show the new tile (about 0.8 s, seen 08/12). */
const TILE_TIMEOUT_MS = 5000;

const ACCEPT_TIMEOUT_MS = 8000;
const POLL_MS = 3000;
const STATUS_EVERY_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 90_000;

const VIDEO_KINDS = new Set(['i2v', 'r2v', 't2v']);

class JobRun {
  /** `after_submit` once the server recorded the intent: Flow may have the job from then on. */
  phase: 'prepare' | 'after_submit' = 'prepare';

  constructor(
    readonly page: FlowPage,
    readonly host: DriverHost,
    readonly spec: ClickJobSpec,
  ) {}

  guard(): void {
    guard(this.page, this.host, { job_id: this.spec.job_id, batch_id: null });
  }

  fail(code: JobErrorCode, message: string, failureText: string | null = null): void {
    this.host.send({ type: 'job.failed', job_id: this.spec.job_id, code, message, failure_text: failureText });
  }
}

/** Settings panel: mode, aspect, one output, and for video resolution, length and model. */
async function applySettings(run: JobRun): Promise<{ cost: number | null; label: string | null }> {
  const { page, spec } = run;
  const video = VIDEO_KINDS.has(spec.kind) ? spec.video : null;
  if (VIDEO_KINDS.has(spec.kind) && !video) throw new FlowUiError('Video job without video settings');
  await page.openSettings();
  let cost: number | null;
  let label = spec.model_label;
  try {
    const { labels } = page;
    if (video) {
      await page.choose(labels.mode.video, 'Video mode');
      const sub = video.mode === 'first_frame' || video.mode === 'first_last' ? labels.videoMode.frames : labels.videoMode.ingredients;
      await page.choose(sub, `${video.mode} mode`);
    } else {
      await page.choose(labels.mode.image, 'Image mode');
    }
    await page.chooseAspect(spec.aspect);
    await page.choose(labels.singleOutput, 'One output');
    // The model first: it decides the lengths the length slider offers.
    // Flow may no longer offer the wanted model: its fallbacks, in order, take its place.
    if (spec.model_label) label = await page.chooseModel([spec.model_label, ...(spec.model_fallbacks ?? [])]);
    if (video) {
      // Veo 3.1 - Lite offers neither (seen 04/12): one resolution and a fixed 8 s, checked below.
      if (page.offers('[role="radio"]', labels.resolution[video.resolution])) {
        await page.choose(labels.resolution[video.resolution], `Resolution ${video.resolution}`);
      }
      if (page.offers('input', labels.lengthInput)) await page.setLength(video.duration_s);
      else if (page.modelLabel() && !new RegExp(`(^|\\D)${video.duration_s}s\\b`).test(page.modelLabel())) {
        throw new FlowUiError(`This model has no length control and does not make ${video.duration_s}s videos (settings: "${page.modelLabel()}")`);
      }
    }
    cost = page.visibleCost();
  } finally {
    await page.closeSettings();
  }
  // The settings button summarises the settings, e.g. "Video · 720p · 6s crop_9_16 x1" (seen 04/12).
  // It names the model only in older layouts; the length must show before anything is paid for.
  const summary = page.modelLabel();
  if (label && /Nano Banana|Veo|Omni|Imagen/i.test(summary) && !summary.includes(label)) {
    throw new FlowUiError(`Model is "${summary}", expected "${label}"`);
  }
  if (video && /\d+s\b/.test(summary) && !new RegExp(`(^|\\D)${video.duration_s}s\\b`).test(summary)) {
    throw new FlowUiError(`Settings show "${summary}", expected a length of ${video.duration_s}s`);
  }
  return { cost, label };
}

/** Flow characters the prompt mentions as `@<name>`: typed as mention chips, not attached as ingredients. */
function mentioned(spec: ClickJobSpec): string[] {
  return mentionedNames(spec.prompt, spec.ingredients.filter((ref) => ref.character).map((ref) => ref.title));
}

async function attachInputs(run: JobRun): Promise<void> {
  const { page, spec } = run;
  const inPrompt = new Set(mentioned(spec));
  if (spec.kind === 'i2v') {
    if (!spec.video?.start) throw new FlowUiError('Image-to-video job without a start frame');
    const { start, end } = spec.video;
    await page.attachFrame('start', start.title, start.media_id);
    if (!end) return;
    // Flow lists an edit stack once, as the version its History selects (seen 11/12), so a scene and its
    // CONTINUATION are never both in the picker. An attached frame stays while the page visits a detail
    // page and comes back (seen 11/12): select the end's version only now, then attach it.
    if (end.media_id) await page.showVersion(end.media_id, end.title, spec.flow_project_url);
    await page.attachFrame('end', end.title, end.media_id);
    return;
  }
  for (const ingredient of spec.ingredients) {
    if (ingredient.character && inPrompt.has(ingredient.title)) continue; // its mention attaches it
    // An image the picker does not list (a hidden version of an edit stack) is selected first; what is
    // already attached stays meanwhile (seen 11/12 for frames). A no-op for an image the grid shows.
    if (!ingredient.character && ingredient.media_id) await page.showVersion(ingredient.media_id, ingredient.title, spec.flow_project_url);
    await page.attachIngredient(ingredient.title, ingredient.character === true, ingredient.media_id);
  }
}

/**
 * Download the finished result whose detail page is open, through Flow's own
 * menu, and report it for `job`. Ends back on the project grid. Shared by the
 * click driver and collect passes; a pass names itself in `from`.
 */
export async function takeResult(
  page: FlowPage,
  host: DriverHost,
  job: { job_id: string; kind: ProviderJobKind },
  media: ObservedMedia,
  projectUrl: string,
  from: { collect_id?: string } = {},
): Promise<void> {
  // Download from the detail page when it offers one (a video cannot be reopened by its edit id).
  if (!page.canDownloadHere()) await page.backToGrid(projectUrl);
  const kind = VIDEO_KINDS.has(job.kind) ? 'video' : 'image';
  const result = await host.download(kind, () => page.startDownload(media.media_id, kind, () => host.realClick('download')), DOWNLOAD_TIMEOUT_MS);
  if (result.ok) host.send({ type: 'job.downloaded', job_id: job.job_id, ...from, media, file_path: result.path });
  else {
    const message = `Generated as ${media.media_id} but the download failed: ${result.error}`;
    host.send({ type: 'job.failed', job_id: job.job_id, ...from, code: 'DOWNLOAD_FAILED', message, failure_text: null });
  }
  await page.backToGrid(projectUrl);
}

/** Report this job's result, whose detail page is open; ends back on the project grid. */
async function deliver(run: JobRun, media: ObservedMedia): Promise<void> {
  const { page, host, spec } = run;
  if (media.status === 'failed' || spec.kind === 'upload') {
    if (media.status === 'failed') run.fail('FLOW_REJECTED', 'Flow reported the generation as failed', media.failure_text);
    else host.send({ type: 'job.uploaded', job_id: spec.job_id, media });
    await page.backToGrid(spec.flow_project_url);
    return;
  }
  await takeResult(page, host, spec, media, spec.flow_project_url);
}

/**
 * Wait for this job's result: a new card at the top of the grid whose detail
 * page shows the job's prompt (uploads take the first new card). Never counts
 * images on the page. Reports progress, failures and warnings on the way.
 */
/** How long before a new tile that did not match is opened again. */
const RECHECK_MS = 60_000;

async function watchForResult(
  run: JobRun,
  known: readonly string[],
  failuresBefore: readonly string[],
  /** Filled with the new tiles that were passed over and why, for the timeout's message. */
  passedOver: Map<string, string> = new Map(),
): Promise<'delivered' | 'timeout'> {
  const { page, host, spec } = run;
  const clock = host.clock;
  const deadline = clock.now() + spec.timeout_s * 1000;
  const seen = new Set(known);
  // A new tile that did not match yet may still be generating (a video's tile shows up at once):
  // look at it again a minute later instead of never.
  const checkedAt = new Map<string, number>();
  let lastStatus = clock.now();
  while (clock.now() < deadline) {
    run.guard();
    const due = page.newResultIds([...seen]).filter((id) => clock.now() - (checkedAt.get(id) ?? -Infinity) >= RECHECK_MS);
    for (const id of due) {
      checkedAt.set(id, clock.now());
      try {
        await page.openDetail(id);
      } catch (error) {
        if (error instanceof ResultGoneError || (spec.kind === 'upload' && error instanceof DetailNotOpenedError)) {
          // Another candidate may be ours; an upload's first tile carries a temporary id and opens nothing.
          passedOver.set(id, error.message);
          continue;
        }
        throw error;
      }
      // Flow may show a mention as its name: accept the prompt either way.
      const characters = spec.ingredients.filter((ref) => ref.character).map((ref) => ref.title);
      const media = page.readDetail(spec.prompt ? promptForms(spec.prompt, characters) : []);
      if (spec.kind === 'upload' || media.prompt !== null) {
        await deliver(run, media);
        return 'delivered';
      }
      await page.backToGrid(spec.flow_project_url);
    }
    const fresh = page.failureTexts().filter((text) => !failuresBefore.includes(text));
    if (fresh.length) {
      run.fail('FLOW_REJECTED', 'Flow shows a failed result for this job', fresh[0] ?? null);
      return 'delivered';
    }
    if (clock.now() - lastStatus >= STATUS_EVERY_MS) {
      host.send({ type: 'job.status', job_id: spec.job_id, percent: page.progressPercent() });
      lastStatus = clock.now();
    }
    await clock.sleep(POLL_MS);
  }
  return 'timeout';
}

async function runUpload(run: JobRun): Promise<void> {
  const { page, host, spec } = run;
  if (!spec.upload) throw new FlowUiError('Upload job without a file');
  const bytes = await host.fetchUpload(spec.upload.file_url);
  const known = page.resultIds();
  const failures = page.failureTexts();
  const decision = await host.submitIntent({ type: 'job.submit_intent', job_id: spec.job_id, visible_cost: 0, model_label: null, known_media_ids: known.slice(0, 500) });
  if (!decision.allowed) return;
  run.phase = 'after_submit';
  try {
    await page.uploadFile(new File([bytes], spec.upload.file_name, { type: spec.upload.mime }));
  } catch (error) {
    // The intent is recorded, so Flow may hold the file: never report this as a preparation failure.
    run.fail('NOT_ACCEPTED', `The upload failed after its intent was recorded; check the Flow project for the file before retrying: ${(error as Error).message}`);
    return;
  }
  host.send({ type: 'job.submitted', job_id: spec.job_id, accepted: true });
  const passedOver = new Map<string, string>();
  if ((await watchForResult(run, known, failures, passedOver)) === 'timeout') {
    const menu = page.lastUploadMenu ? ` (the file was dropped on the page; Add media showed: ${page.lastUploadMenu})` : '';
    const tried = [...passedOver].map(([id, why]) => `${id}: ${why}`).join('; ');
    const seen = `; new tiles passed over: ${tried || 'none'}; tiles on the page: ${page.resultIds().length} (${page.newResultIds(known).length} new)`;
    run.fail('TIMEOUT', `The upload did not appear in the project${menu}${seen}`);
  }
}

/**
 * The `click` driver for one job: prepare the composer (Flow Agent off,
 * settings, attachments, prompt), get the server to record the submit intent
 * and check the credit ceiling, click Generate once with a real click,
 * confirm Flow took it (prompt box clears), then find, verify and download
 * the result; a `handoff` job stops once Flow took it. Nothing here retries
 * a submit.
 */
export async function runClickJob(page: FlowPage, host: DriverHost, spec: ClickJobSpec): Promise<void> {
  if (spec.kind === 'character') return runCharacterJob(page, host, spec);
  if (spec.kind === 'flow_project') return runFlowProjectJob(page, host, spec);
  if (spec.kind === 'voice') return runVoiceJob(page, host, spec);
  const run = new JobRun(page, host, spec);
  try {
    await ensureProjectGrid(page, spec.flow_project_url);
    run.guard();
    await page.setAgentPanel(false);
    if (spec.kind === 'upload') {
      await runUpload(run);
      return;
    }
    const known = page.resultIds();
    const failures = page.failureTexts();
    if (spec.kind === 'edit_image') {
      if (!spec.source?.media_id) throw new FlowUiError('Edit job without a source image');
      // A source edited before is a stack version the grid does not show: make its stack show it first.
      await page.showVersion(spec.source.media_id, spec.source.title, spec.flow_project_url);
      await page.openDetail(spec.source.media_id);
      await page.openEditComposer();
    } else if (spec.kind === 'i2v' && spec.video?.start?.media_id) {
      // An edited-away start frame is listed in the picker only once its stack shows it; the end
      // frame's version is selected after the start is attached (attachInputs).
      const { start } = spec.video;
      if (start.media_id) await page.showVersion(start.media_id, start.title, spec.flow_project_url);
    }
    await page.clearComposer();
    const settings = spec.kind === 'edit_image' ? { cost: page.visibleCost(), label: spec.model_label } : await applySettings(run);
    // A paid generation with no credits left would only fail in Flow: stop before submitting.
    if ((settings.cost ?? 0) > 0 && page.outOfCredits()) {
      run.fail('OUT_OF_CREDITS', `Flow says the account is out of credits; this job needs ${settings.cost}. Nothing was submitted.`);
      return;
    }
    await attachInputs(run);
    await page.typePromptWithMentions(spec.prompt, mentioned(spec));
    run.guard();

    const decision = await host.submitIntent({
      type: 'job.submit_intent',
      job_id: spec.job_id,
      visible_cost: settings.cost,
      model_label: settings.label,
      known_media_ids: known.slice(0, 500),
    });
    if (!decision.allowed) return; // the server refused (and released) the job; nothing was clicked
    run.phase = 'after_submit';
    run.guard(); // a warning may have appeared while the server decided
    const click = await host.realClick('submit');
    if (!click.ok) {
      run.fail(click.code, click.message);
      return;
    }
    const accepted = await page.waitFor(() => {
      // An image edit closes its prompt box once Flow takes it (seen 11/12); everything else clears it.
      if (spec.kind === 'edit_image' && page.onDetailPage() !== null && !page.hasComposer()) return true;
      try {
        return page.composerText() === '';
      } catch {
        return false;
      }
    }, ACCEPT_TIMEOUT_MS);
    if (accepted && spec.handoff === true) {
      // Keep the tile this submit made: a collect pass takes the result from it, whatever tiles come after.
      const characters = spec.ingredients.filter((ref) => ref.character).map((ref) => ref.title);
      const prompts = promptForms(spec.prompt, characters);
      const tile = await page.waitFor(() => page.renderingTileFor(prompts, heldTiles()), TILE_TIMEOUT_MS, 200);
      if (tile) trackTile(spec.job_id, tile, prompts);
      else console.info('[Scenewright] no rendering tile labelled with the prompt after the submit; its result will be matched by prompt', spec.job_id);
    }
    host.send({ type: 'job.submitted', job_id: spec.job_id, accepted: accepted === true });
    // A hand-off job ends here: it renders in Flow while the tab moves on, and a collect pass takes its result.
    if (!accepted || spec.handoff === true) return;
    if (spec.kind === 'edit_image') await page.backToGrid(spec.flow_project_url);
    if ((await watchForResult(run, known, failures)) === 'timeout') {
      run.fail('TIMEOUT', `No result within ${spec.timeout_s}s; it may still appear in Flow`);
    }
  } catch (error) {
    const failure = failureFor(error, run.phase);
    if (failure) run.fail(failure.code, failure.message);
  }
}

/**
 * The outcome of a submitted job is unknown (the extension or server
 * restarted). Look for its result among cards that were not there before the
 * click; never submit again.
 */
export async function reconcileClickJob(page: FlowPage, host: DriverHost, spec: ClickJobSpec, known: readonly string[]): Promise<void> {
  const run = new JobRun(page, host, spec);
  try {
    await ensureProjectGrid(page, spec.flow_project_url);
    run.guard();
    await page.setAgentPanel(false);
    if ((await watchForResult(run, known, page.failureTexts())) === 'timeout') {
      run.fail('RECONCILE_NOT_FOUND', 'No result for this job in Flow; it was not resubmitted. Check Flow and retry manually if needed.');
    }
  } catch (error) {
    if (error instanceof Stopped) return;
    const failure = failureFor(error, 'after_submit');
    if (failure) run.fail(failure.code === 'DOWNLOAD_FAILED' ? 'RECONCILE_NOT_FOUND' : failure.code, failure.message);
  }
}
