/** Watch chrome.downloads for the file Flow's Download menu starts. */

export interface DownloadsApi {
  onCreated: { addListener(cb: (item: { id: number }) => void): void; removeListener(cb: (item: { id: number }) => void): void };
  onChanged: {
    addListener(cb: (delta: DownloadDelta) => void): void;
    removeListener(cb: (delta: DownloadDelta) => void): void;
  };
  search(query: { id: number }): Promise<{ id: number; filename: string; state: string; error?: string }[]>;
}

export interface DownloadDelta {
  id: number;
  state?: { current?: string };
  error?: { current?: string };
}

export type DownloadOutcome = { ok: true; path: string } | { ok: false; error: string };

/**
 * One expected download at a time (the queue runs one job at a time). `begin`
 * starts listening before the menu is pressed; `wait` resolves with the
 * absolute path Chrome saved the first new download to.
 */
export class DownloadWatcher {
  private created: number | null = null;
  private listening = false;
  private readonly onCreated = (item: { id: number }) => {
    if (this.created === null) this.created = item.id;
  };

  constructor(private readonly api: DownloadsApi) {}

  begin(): void {
    this.created = null;
    if (!this.listening) {
      this.api.onCreated.addListener(this.onCreated);
      this.listening = true;
    }
  }

  private stop(): void {
    if (this.listening) this.api.onCreated.removeListener(this.onCreated);
    this.listening = false;
  }

  async wait(timeoutMs: number): Promise<DownloadOutcome> {
    const deadline = Date.now() + timeoutMs;
    try {
      while (this.created === null) {
        if (Date.now() >= deadline) return { ok: false, error: 'Chrome started no download' };
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      const id = this.created;
      for (;;) {
        const [item] = await this.api.search({ id });
        if (!item) return { ok: false, error: 'download disappeared' };
        if (item.state === 'complete') return { ok: true, path: item.filename };
        if (item.state === 'interrupted') return { ok: false, error: `download interrupted: ${item.error ?? 'unknown'}` };
        if (Date.now() >= deadline) return { ok: false, error: 'download did not finish in time' };
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    } finally {
      this.stop();
    }
  }
}
