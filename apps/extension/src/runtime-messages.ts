import type { ExtensionMessage, SelfCheckReport, ServerMessage } from '@scenewright/shared';
import type { PageRect } from './flow/flow-page.js';

/** The unit of work a message is about: a click job or a Flow Agent batch. */
export type UnitIds = { job_id: string | null; batch_id: string | null };

/**
 * Content script -> background. `doc` names the sending document: the
 * background acts on a run's intents, real input and end only when that
 * document is the one running the unit (see WorkTracker.runs). `run` names
 * one run inside that document, so a run that was aborted cannot act for a
 * later run of the same unit in the same document.
 */
/**
 * What a real (debugger) click may press: Generate, and Flow's Download button,
 * which Chrome blocks after the first download of a page unless a real click
 * starts it ("automatic downloads", seen 04/12).
 */
export type RealClickTarget = 'submit' | 'download';

export type ContentRequest =
  | { kind: 'to-server'; doc: string; message: ExtensionMessage }
  | { kind: 'submit-intent'; doc: string; message: Extract<ExtensionMessage, { type: 'job.submit_intent' }> }
  | { kind: 'send-intent'; doc: string; message: Extract<ExtensionMessage, { type: 'batch.send_intent' }> }
  | { kind: 'real-click'; target: RealClickTarget; doc: string; ids: UnitIds; run: string }
  | { kind: 'real-key'; key: 'Enter'; doc: string; ids: UnitIds; run: string }
  | { kind: 'download-begin'; media: 'image' | 'video'; doc: string; ids: UnitIds; run: string }
  | { kind: 'download-wait'; timeout_ms: number; doc: string; ids: UnitIds; run: string }
  | { kind: 'fetch-upload'; url: string }
  /** Sent once when the content script starts, i.e. for every new Flow document. `doc` names that document. */
  | { kind: 'content-ready'; doc: string }
  /**
   * Sent periodically while a Flow tab is open. Chrome stops an idle MV3 service
   * worker, and a stopped worker's reconnect timer never fires; any message
   * starts it again, and it reconnects to the server on start.
   */
  | { kind: 'wake' };

/** Work the background hands to the content script. */
export type RunnableMessage = Extract<
  ServerMessage,
  { type: 'job.assign' | 'job.reconcile' | 'batch.assign' | 'batch.reconcile' | 'batch.download' }
>;

/** Background -> content script. */
export type BackgroundRequest =
  | { kind: 'run'; message: RunnableMessage }
  /** Where to click for run `run` of the named unit; refused unless that run is current and not aborted. */
  | { kind: 'locate'; target: RealClickTarget; ids: UnitIds; run: string }
  | { kind: 'selfcheck'; expected_project_url: string | null; open?: string[] }
  /** Stop the named unit's run; any later result from it is dropped. */
  | { kind: 'abort'; ids: UnitIds };

/** The content script's answer to `run`: it took the work, in document `doc`. */
export type RunResponse = { ok: true; doc: string };

export type SelfCheckResponse = { ok: true; report: SelfCheckReport } | { ok: false; error: string };

export type LocateResponse =
  | { ok: true; rect: PageRect; viewport: { width: number; height: number } }
  | { ok: false; error: string };

export type FetchUploadResponse = { ok: true; base64: string } | { ok: false; error: string };

export function isRunnable(message: ServerMessage): message is RunnableMessage {
  return ['job.assign', 'job.reconcile', 'batch.assign', 'batch.reconcile', 'batch.download'].includes(message.type);
}

export function unitIds(message: RunnableMessage): UnitIds {
  if (message.type === 'job.assign' || message.type === 'job.reconcile') return { job_id: message.job.job_id, batch_id: null };
  if (message.type === 'batch.download') return { job_id: null, batch_id: message.batch_id };
  return { job_id: null, batch_id: message.batch.batch_id };
}

/** The unit an extension message names (null fields when it names none). */
export function messageIds(message: ExtensionMessage): UnitIds {
  return {
    job_id: 'job_id' in message ? message.job_id : null,
    batch_id: 'batch_id' in message ? message.batch_id : null,
  };
}

/** Does `ids` name the unit `held`? A job by its job id, a batch by its batch id. */
export function sameUnit(held: UnitIds, ids: UnitIds): boolean {
  return (ids.job_id !== null && held.job_id === ids.job_id) || (ids.batch_id !== null && held.batch_id === ids.batch_id);
}
