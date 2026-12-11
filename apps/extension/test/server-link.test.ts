import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionMessage } from '@scenewright/shared';
import { ServerLink } from '../src/background/server-link.js';

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
}

function openLink(payload: () => ExtensionMessage | null): FakeSocket {
  const link = new ServerLink('ws://127.0.0.1:8787/ws/extension', { onOpen: () => undefined, onMessage: () => undefined, onClose: () => undefined }, payload);
  link.connect();
  const socket = FakeSocket.last as FakeSocket;
  socket.open();
  return socket;
}

describe('server link', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('sends a keepalive while idle so Chrome does not stop the worker', () => {
    const socket = openLink(() => null);
    vi.advanceTimersByTime(20_000);
    expect(socket.sent).toEqual([{ type: 'keepalive' }]);
    vi.advanceTimersByTime(20_000);
    expect(socket.sent).toHaveLength(2);
  });

  it('sends the work heartbeat instead while it holds work', () => {
    const beat: ExtensionMessage = { type: 'heartbeat', job_id: 'j1', batch_id: null, collect_id: null };
    const socket = openLink(() => beat);
    vi.advanceTimersByTime(20_000);
    expect(socket.sent).toEqual([beat]);
  });
});
