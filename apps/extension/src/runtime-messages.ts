import type { ExtensionMessage, ServerMessage } from '@scenewright/shared';
import type { PageRect } from './flow/flow-page.js';
import type { SelfCheckReport } from './flow/self-check.js';

/** Content script -> background. */
export type ContentRequest =
  | { kind: 'to-server'; message: ExtensionMessage }
  | { kind: 'submit-intent'; message: Extract<ExtensionMessage, { type: 'job.submit_intent' }> }
  | { kind: 'send-intent'; message: Extract<ExtensionMessage, { type: 'batch.send_intent' }> }
  | { kind: 'real-click'; target: 'submit' }
  | { kind: 'real-key'; key: 'Enter' }
  | { kind: 'download-begin' }
  | { kind: 'download-wait'; timeout_ms: number }
  | { kind: 'fetch-upload'; url: string };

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

export type SelfCheckResponse = { ok: true; report: SelfCheckReport } | { ok: false; error: string };

export type LocateResponse =
  | { ok: true; rect: PageRect; viewport: { width: number; height: number } }
  | { ok: false; error: string };

export type FetchUploadResponse = { ok: true; base64: string } | { ok: false; error: string };

export function isRunnable(message: ServerMessage): message is RunnableMessage {
  return ['job.assign', 'job.reconcile', 'batch.assign', 'batch.reconcile', 'batch.download'].includes(message.type);
}
