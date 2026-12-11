import { ServerMessageSchema, type ExtensionMessage, type ServerMessage } from '@scenewright/shared';

const MIN_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
const HEARTBEAT_MS = 20_000;

export interface ServerLinkEvents {
  onOpen(): void;
  onMessage(message: ServerMessage): void;
  onClose(): void;
}

/**
 * WebSocket to the local Scenewright server (127.0.0.1 only), reconnecting
 * with backoff. Messages sent while closed are dropped on purpose: the server
 * reconciles any job whose outcome it did not hear about.
 */
export class ServerLink {
  private socket: WebSocket | null = null;
  private backoff = MIN_BACKOFF_MS;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly url: string,
    private readonly events: ServerLinkEvents,
    private readonly heartbeatPayload: () => ExtensionMessage | null,
  ) {
    if (!/^ws:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error(`Server URL must be ws://127.0.0.1:<port>/...: ${url}`);
  }

  get open(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  connect(): void {
    if (this.socket || this.retry) return;
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.onopen = () => {
      this.backoff = MIN_BACKOFF_MS;
      // Something goes out every interval, work or not: Chrome keeps a service
      // worker alive while its WebSocket carries traffic, and stops an idle one,
      // which would close this link until a Flow tab happened to wake it.
      this.heartbeat = setInterval(() => {
        this.send(this.heartbeatPayload() ?? { type: 'keepalive' });
      }, HEARTBEAT_MS);
      this.events.onOpen();
    };
    socket.onmessage = (event: MessageEvent<string>) => {
      let data: unknown;
      try {
        data = JSON.parse(String(event.data));
      } catch {
        return;
      }
      const parsed = ServerMessageSchema.safeParse(data);
      if (parsed.success) this.events.onMessage(parsed.data);
    };
    socket.onclose = () => {
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      this.socket = null;
      this.events.onClose();
      this.retry = setTimeout(() => {
        this.retry = null;
        this.connect();
      }, this.backoff);
      this.backoff = Math.min(MAX_BACKOFF_MS, this.backoff * 2);
    };
    socket.onerror = () => socket.close();
  }

  send(message: ExtensionMessage): boolean {
    if (!this.open || !this.socket) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }
}
