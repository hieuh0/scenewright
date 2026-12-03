import type { ExtensionMessage, SelfCheckReport, ServerMessage } from '@scenewright/shared';
import type { PageRect } from './flow/flow-page.js';

/** Content script -> background. */
export type ContentRequest =
  | { kind: 'to-server'; message: ExtensionMessage }
  | { kind: 'submit-intent'; message: Extract<ExtensionMessage, { type: 'job.submit_intent' }> }
  | { kind: 'send-intent'; message: Extract<ExtensionMessage, { type: 'batch.send_intent' }> }
  | { kind: 'real-click'; target: 'submit' }
  | { kind: 'real-key'; key: 'Enter' }
  | { kind: 'download-begin'; media: 'image' | 'video' }
  | { kind: 'download-wait'; timeout_ms: number }
  | { kind: 'fetch-upload'; url: string }
  /** Sent once when the content script starts, i.e. for every new Flow document. `doc` names that document. */
  | { kind: 'content-ready'; doc: string };

/** Work the background hands to the content script. */
export type RunnableMessage = Extract<
  ServerMessage,
  { type: 'job.assign' | 'job.reconcile' | 'batch.assign' | 'batch.reconcile' | 'batch.download' }
>;

/** Background -> content script. */
export type BackgroundRequest =
  | { kind: 'run'; message: RunnableMessage }
  | { kind: 'locate'; target: 'submit' }
  | { kind: 'selfcheck'; expected_project_url: string | null }
  | { kind: 'abort' };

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
