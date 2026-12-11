import type { ExtensionMessage, JobErrorCode } from '@scenewright/shared';
import { FlowUiError, type Clock, type FlowPage } from '../flow/flow-page.js';
import type { RealClickTarget } from '../runtime-messages.js';

export type RealInputResult = { ok: true } | { ok: false; code: 'DEBUGGER_CANCELED' | 'DEBUGGER_FAILED'; message: string };
export type DownloadResult = { ok: true; path: string } | { ok: false; error: string };
export type Decision = { allowed: boolean; reason: string | null };

type SubmitIntent = Extract<ExtensionMessage, { type: 'job.submit_intent' }>;
type SendIntent = Extract<ExtensionMessage, { type: 'batch.send_intent' }>;

/**
 * What a driver needs from the rest of the extension. The content script
 * implements it with runtime messages to the background (server link,
 * debugger input, downloads); tests implement it in memory.
 */
export interface DriverHost {
  readonly clock: Clock;
  /** Fire-and-forget message to the server. */
  send(message: ExtensionMessage): void;
  /** Ask the server to record the submit intent; resolves with its decision. */
  submitIntent(message: SubmitIntent): Promise<Decision>;
  sendIntent(message: SendIntent): Promise<Decision>;
  /** Real click on Generate through chrome.debugger (positions computed after attach). */
  realClick(target: RealClickTarget): Promise<RealInputResult>;
  /** Real key press in the focused element through chrome.debugger. */
  realKey(key: 'Enter'): Promise<RealInputResult>;
  /** Run `start` (which opens Flow's download menu) and wait for Chrome to save that `media` file from Flow. */
  download(media: 'image' | 'video', start: () => Promise<void>, timeoutMs: number): Promise<DownloadResult>;
  /** Bytes of a local file served by the Scenewright server (upload jobs). */
  fetchUpload(url: string): Promise<ArrayBuffer>;
  isAborted(): boolean;
}

export class Aborted extends Error {
  override name = 'Aborted';
}

/** The work stopped on purpose (a warning was already reported, or the server said no). */
export class Stopped extends Error {
  override name = 'Stopped';
}

export class WrongProject extends Error {
  override name = 'WrongProject';
}

/** Stop the whole queue if Flow shows a warning; stop quietly if the server aborted the work. */
export function guard(page: FlowPage, host: DriverHost, ids: { job_id: string | null; batch_id: string | null }): void {
  if (host.isAborted()) throw new Aborted('aborted by the server');
  const restriction = page.restriction();
  if (restriction) {
    host.send({ type: 'warning', kind: restriction.kind, text: restriction.text, ...ids });
    throw new Stopped(`Flow warning: ${restriction.kind}`);
  }
}

export async function ensureProjectGrid(page: FlowPage, projectUrl: string): Promise<void> {
  if (!page.onProject(projectUrl)) throw new WrongProject(`Open ${projectUrl} in the Flow tab (now on ${page.href})`);
  // A tab that was just (re)loaded may not have rendered yet: wait, by looking only, for the prompt box.
  await page.waitFor(() => page.restriction() !== null || page.hasComposer(), 20_000, 500);
  await page.backToGrid(projectUrl);
  // A run that was stopped while typing a mention can leave the asset picker open over the page.
  if (!(await page.closePicker())) throw new FlowUiError('An asset picker is open and did not close');
  await page.showAllMedia();
}

/** Map an exception from a driver step to a failure code, or null when nothing should be reported. */
export function failureFor(error: unknown, phase: 'prepare' | 'after_submit'): { code: JobErrorCode; message: string } | null {
  if (error instanceof Aborted || error instanceof Stopped) return null;
  if (error instanceof WrongProject) return { code: 'WRONG_PROJECT', message: error.message };
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof FlowUiError && /^Asset "/.test(message)) return { code: 'ASSET_NOT_FOUND', message };
  return { code: phase === 'prepare' ? 'PREPARE_FAILED' : 'DOWNLOAD_FAILED', message };
}
