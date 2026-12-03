/** Watch chrome.downloads for the file Flow's Download menu starts. */

/** The fields of chrome.downloads.DownloadItem the watcher reads. */
export interface DownloadItemInfo {
  id: number;
  url?: string;
  finalUrl?: string;
  referrer?: string;
  mime?: string;
  startTime?: string;
  byExtensionId?: string;
}

export interface DownloadsApi {
  onCreated: { addListener(cb: (item: DownloadItemInfo) => void): void; removeListener(cb: (item: DownloadItemInfo) => void): void };
  onChanged: {
    addListener(cb: (delta: DownloadDelta) => void): void;
    removeListener(cb: (delta: DownloadDelta) => void): void;
  };
  search(query: { id: number }): Promise<{ id: number; filename: string; state: string; error?: string; mime?: string }[]>;
}

export interface DownloadDelta {
  id: number;
  state?: { current?: string };
  error?: { current?: string };
}

export type DownloadKind = 'image' | 'video';
export type DownloadOutcome = { ok: true; path: string } | { ok: false; error: string };

const FLOW_PAGE = /^https:\/\/flow\.google\.com\//;
/** Where Flow serves generated media from: its own origin (also as blob: URLs) and Google's media hosts. */
const FLOW_MEDIA_URL =
  /^(?:blob:)?https:\/\/(?:flow\.google\.com|labs\.google|storage\.googleapis\.com|[a-z0-9-]+\.googleusercontent\.com)(?:[/:?#]|$)/i;
const EXTENSIONS: Record<DownloadKind, RegExp> = {
  image: /\.(png|jpe?g|webp)$/i,
  video: /\.(mp4|webm|mov)$/i,
};
/** Chrome's start time and ours come from different clocks; allow a little skew. */
const CLOCK_SKEW_MS = 2000;

/** Is this new download the Flow result we asked for (and not something the user saved meanwhile)? */
export function isFlowDownload(item: DownloadItemInfo, kind: DownloadKind, startedAfter: number): boolean {
  if (item.byExtensionId) return false;
  if (item.startTime && Date.parse(item.startTime) < startedAfter - CLOCK_SKEW_MS) return false;
  const fromFlow = [item.url, item.finalUrl].some((url) => url !== undefined && FLOW_MEDIA_URL.test(url)) || FLOW_PAGE.test(item.referrer ?? '');
  if (!fromFlow) return false;
  const mime = item.mime ?? '';
  // An empty or generic type is settled by the file name once the download completes.
  return mime === '' || mime === 'application/octet-stream' || mime.startsWith(`${kind}/`);
}

interface Session {
  /** The run that expects the download. */
  owner: string;
  kind: DownloadKind;
  startedAfter: number;
  candidates: number[];
  /** Why the session ended before its download did (superseded or canceled), or null while it is live. */
  ended: string | null;
}

/**
 * One expected download at a time, owned by one run. `begin` starts
 * listening right before the Download menu is pressed; `wait` resolves with
 * the absolute path of the first download that matches: started after
 * `begin`, from Flow, of the expected media kind. Other downloads (the user
 * saving something meanwhile) are ignored.
 *
 * Each `begin` opens a session for its owner and ends any older one, and
 * `wait` only waits on its owner's session, so a run that was aborted can
 * neither reset nor take the download of the run after it. `cancel` ends the
 * live session at once, so an aborted run's wait returns promptly.
 */
export class DownloadWatcher {
  private session: Session | null = null;
  private listening = false;
  private readonly onCreated = (item: DownloadItemInfo) => {
    const session = this.session;
    if (session && isFlowDownload(item, session.kind, session.startedAfter)) session.candidates.push(item.id);
  };

  constructor(
    private readonly api: DownloadsApi,
    private readonly now: () => number = Date.now,
  ) {}

  begin(kind: DownloadKind, owner: string): void {
    if (this.session) this.session.ended = 'a newer download superseded this one';
    this.session = { owner, kind, startedAfter: this.now(), candidates: [], ended: null };
    if (!this.listening) {
      this.api.onCreated.addListener(this.onCreated);
      this.listening = true;
    }
  }

  /** End the live session (its run was aborted); its wait returns `reason`. */
  cancel(reason: string): void {
    if (!this.session) return;
    this.session.ended = reason;
    this.end(this.session);
  }

  private end(session: Session): void {
    if (this.session !== session) return;
    this.session = null;
    if (this.listening) this.api.onCreated.removeListener(this.onCreated);
    this.listening = false;
  }

  async wait(owner: string, timeoutMs: number): Promise<DownloadOutcome> {
    const session = this.session;
    if (!session || session.owner !== owner) return { ok: false, error: 'no download was started for this run' };
    const deadline = Date.now() + timeoutMs;
    let skipped = 0;
    try {
      for (;;) {
        if (session.ended) return { ok: false, error: session.ended };
        const id = session.candidates.shift();
        if (id === undefined) {
          if (Date.now() >= deadline) {
            return { ok: false, error: skipped ? 'Chrome saved no file of the expected type from Flow' : 'Chrome started no download from Flow' };
          }
          await new Promise((resolve) => setTimeout(resolve, 200));
          continue;
        }
        const outcome = await this.follow(session, id, deadline);
        if (outcome !== 'wrong-type') return outcome;
        skipped += 1;
      }
    } finally {
      this.end(session);
    }
  }

  /** Wait for one candidate to finish; a finished file of the wrong type is skipped. */
  private async follow(session: Session, id: number, deadline: number): Promise<DownloadOutcome | 'wrong-type'> {
    for (;;) {
      if (session.ended) return { ok: false, error: session.ended };
      const [item] = await this.api.search({ id });
      if (!item) return { ok: false, error: 'download disappeared' };
      if (item.state === 'complete') return EXTENSIONS[session.kind].test(item.filename) ? { ok: true, path: item.filename } : 'wrong-type';
      if (item.state === 'interrupted') return { ok: false, error: `download interrupted: ${item.error ?? 'unknown'}` };
      if (Date.now() >= deadline) return { ok: false, error: 'download did not finish in time' };
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}
