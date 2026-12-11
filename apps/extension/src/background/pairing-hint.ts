import type { Connection } from './status.js';

/**
 * What the badge says when the server socket is closed. A browser cannot read
 * why a WebSocket upgrade was refused, so after a failed connect the
 * background asks the server whether it trusts this extension's id. That tells
 * "not paired" apart from "server not reachable".
 */
export interface DisconnectBadge {
  text: string;
  color: string;
  title: string;
  state: Extract<Connection, 'unreachable' | 'unpaired' | 'paired_elsewhere' | 'duplicate' | 'reconnecting'>;
}

export interface PairingHintDeps {
  baseUrl: string;
  /** This extension's own id (`chrome.runtime.id`). */
  extensionId: string;
  fetch: typeof fetch;
}

const PROBE_TIMEOUT_MS = 3000;

export const UNREACHABLE: DisconnectBadge = { text: 'OFF', color: '#5f6368', title: 'Scenewright server not reachable on 127.0.0.1', state: 'unreachable' };

function isPairingStatus(value: unknown): value is { paired: boolean; trusted: boolean; connected_elsewhere?: boolean } {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.paired === 'boolean' && typeof record.trusted === 'boolean';
}

export async function disconnectBadge(deps: PairingHintDeps): Promise<DisconnectBadge> {
  let status: unknown;
  try {
    const response = await deps.fetch(`${deps.baseUrl}/extension/pairing?id=${encodeURIComponent(deps.extensionId)}`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!response.ok) return UNREACHABLE;
    status = await response.json();
  } catch {
    return UNREACHABLE;
  }
  if (!isPairingStatus(status)) return UNREACHABLE;
  const command = `scenewright pair-extension ${deps.extensionId}`;
  if (!status.paired) return { text: 'PAIR', color: '#e37400', title: `Scenewright extension not paired — run ${command}`, state: 'unpaired' };
  if (!status.trusted) {
    return { text: 'PAIR', color: '#e37400', title: `The Scenewright server is paired with another extension — if this is Scenewright, run ${command}`, state: 'paired_elsewhere' };
  }
  if (status.connected_elsewhere === true) {
    return {
      text: '2X',
      color: '#d93025',
      title: 'Another Scenewright extension is already connected to the server — turn one of them off in chrome://extensions',
      state: 'duplicate',
    };
  }
  return { text: 'OFF', color: '#5f6368', title: 'Scenewright server reachable; reconnecting', state: 'reconnecting' };
}
