import { describe, expect, it } from 'vitest';
import { ALLOWED_CDP_METHODS, guardInput, pressEnter, withInputDebugger, type DebuggerApi, type InputMethod } from '../src/background/cdp-input.js';
import { DownloadWatcher, type DownloadDelta, type DownloadItemInfo, type DownloadsApi } from '../src/background/downloads.js';
import { planHumanClick, runClickPlan } from '../src/background/human-mouse.js';

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

class FakeDebugger implements DebuggerApi {
  readonly calls: string[] = [];
  private listeners: ((source: { tabId?: number }, reason: string) => void)[] = [];
  cancelAfterCommands = Infinity;
  attachError: Error | null = null;
  readonly onDetach = {
    addListener: (cb: (source: { tabId?: number }, reason: string) => void) => this.listeners.push(cb),
    removeListener: (cb: (source: { tabId?: number }, reason: string) => void) => {
      this.listeners = this.listeners.filter((l) => l !== cb);
    },
  };
  attach(target: { tabId: number }): Promise<void> {
    this.calls.push(`attach:${target.tabId}`);
    return this.attachError ? Promise.reject(this.attachError) : Promise.resolve();
  }
  detach(target: { tabId: number }): Promise<void> {
    this.calls.push(`detach:${target.tabId}`);
    return Promise.resolve();
  }
  sendCommand(target: { tabId: number }, method: string): Promise<unknown> {
    this.calls.push(method);
    if (this.calls.filter((c) => c.startsWith('Input.')).length >= this.cancelAfterCommands) {
      for (const l of this.listeners) l({ tabId: target.tabId }, 'canceled_by_user');
    }
    return Promise.resolve(undefined);
  }
}

const FLOW_TAB = { id: 7, url: 'https://flow.google.com/project/72da1ed2-b6c8-4b31-aae9-fecaf509cf67' };
const noSleep = () => Promise.resolve();

describe('human-like click plan', () => {
  it('moves through 3 to 6 points and presses off-center inside the button with a random hold', () => {
    const rect = { x: 700, y: 700, width: 40, height: 32 };
    const counts = new Set<number>();
    for (let seed = 1; seed < 200; seed += 1) {
      const plan = planHumanClick(rect, { width: 1280, height: 800 }, seed % 2 ? null : { x: 10, y: 10 }, seeded(seed));
      counts.add(plan.path.length);
      expect(plan.path.length).toBeGreaterThanOrEqual(3);
      expect(plan.path.length).toBeLessThanOrEqual(6);
      expect(plan.path.at(-1)).toEqual(plan.target);
      expect(plan.target.x).toBeGreaterThanOrEqual(rect.x + rect.width * 0.2 - 0.1);
      expect(plan.target.x).toBeLessThanOrEqual(rect.x + rect.width * 0.8 + 0.1);
      expect(plan.target.y).toBeGreaterThanOrEqual(rect.y + rect.height * 0.25 - 0.1);
      expect(plan.target.y).toBeLessThanOrEqual(rect.y + rect.height * 0.75 + 0.1);
      expect(plan.target).not.toEqual({ x: 720, y: 716 });
      expect(plan.holdMs).toBeGreaterThanOrEqual(60);
      expect(plan.holdMs).toBeLessThanOrEqual(160);
    }
    expect([...counts].sort()).toEqual([3, 4, 5, 6]);
  });

  it('plays the plan with mouse events only: moves, press, release', async () => {
    const sent: { method: InputMethod; type: unknown }[] = [];
    const plan = planHumanClick({ x: 0, y: 0, width: 50, height: 20 }, { width: 800, height: 600 }, null, seeded(3));
    await runClickPlan((method, params) => {
      sent.push({ method, type: params.type });
      return Promise.resolve();
    }, plan, noSleep);
    expect(new Set(sent.map((s) => s.method))).toEqual(new Set(['Input.dispatchMouseEvent']));
    expect(sent.map((s) => s.type)).toEqual([...plan.path.map(() => 'mouseMoved'), 'mousePressed', 'mouseReleased']);
  });
});

describe('Input-only debugger session', () => {
  it('attaches, sends only Input commands, and detaches right after', async () => {
    const api = new FakeDebugger();
    const outcome = await withInputDebugger(api, FLOW_TAB, async (send) => {
      await pressEnter(send, noSleep, () => 0.5);
      return 'done';
    });
    expect(outcome).toEqual({ ok: true, value: 'done' });
    expect(api.calls).toEqual(['attach:7', 'Input.dispatchKeyEvent', 'Input.dispatchKeyEvent', 'detach:7']);
  });

  it('rejects every other CDP method and still detaches', async () => {
    const api = new FakeDebugger();
    const outcome = await withInputDebugger(api, FLOW_TAB, async (send) => {
      await send('Runtime.evaluate' as InputMethod, { expression: '1' });
    });
    expect(outcome).toMatchObject({ ok: false, code: 'DEBUGGER_FAILED', message: 'CDP method not allowed: Runtime.evaluate' });
    expect(api.calls).toEqual(['attach:7', 'detach:7']);
    expect(ALLOWED_CDP_METHODS).toEqual(['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent']);
  });

  it('refuses tabs that are not Flow', async () => {
    const api = new FakeDebugger();
    const outcome = await withInputDebugger(api, { id: 1, url: 'https://example.com/' }, () => Promise.resolve());
    expect(outcome).toMatchObject({ ok: false, code: 'DEBUGGER_FAILED' });
    expect(api.calls).toEqual([]);
  });

  it('reports DEBUGGER_CANCELED when the user cancels on the infobar, and stops sending', async () => {
    const api = new FakeDebugger();
    api.cancelAfterCommands = 1;
    const plan = planHumanClick({ x: 0, y: 0, width: 50, height: 20 }, { width: 800, height: 600 }, null, seeded(9));
    const outcome = await withInputDebugger(api, FLOW_TAB, (send) => runClickPlan(send, plan, noSleep));
    expect(outcome).toMatchObject({ ok: false, code: 'DEBUGGER_CANCELED' });
    expect(api.calls.filter((c) => c.startsWith('Input.'))).toHaveLength(1);
    expect(api.calls).not.toContain('detach:7'); // Chrome already detached
  });

  it('reports an attach failure', async () => {
    const api = new FakeDebugger();
    api.attachError = new Error('Another debugger is already attached');
    expect(await withInputDebugger(api, FLOW_TAB, () => Promise.resolve())).toMatchObject({ ok: false, code: 'DEBUGGER_FAILED' });
  });
});

describe('DownloadWatcher', () => {
  type Item = { filename: string; state: string };
  function fakeDownloads(items: Record<number, Item>) {
    let created: ((item: DownloadItemInfo) => void) | null = null;
    const api: DownloadsApi = {
      onCreated: { addListener: (cb) => (created = cb), removeListener: () => (created = null) },
      onChanged: { addListener: (_cb: (d: DownloadDelta) => void) => undefined, removeListener: () => undefined },
      search: ({ id }) => Promise.resolve(items[id] ? [{ id, ...items[id] }] : []),
    };
    return { api, create: (item: DownloadItemInfo) => created?.(item) };
  }
  const now = () => Date.parse('2026-12-04T01:00:00Z');
  const FLOW_BLOB = { url: 'blob:https://flow.google.com/6c1f0a2e-1111-4222-8333-444455556666', referrer: '', mime: 'image/png', startTime: '2026-12-04T01:00:01Z' };

  it('returns the path of the Flow download started after begin()', async () => {
    const fake = fakeDownloads({ 5: { filename: '/Users/me/Downloads/Owl_573dbed7.png', state: 'complete' } });
    const watcher = new DownloadWatcher(fake.api, now);
    watcher.begin('image', 'doc-1/run-1');
    fake.create({ id: 5, ...FLOW_BLOB });
    expect(await watcher.wait('doc-1/run-1', 2000)).toEqual({ ok: true, path: '/Users/me/Downloads/Owl_573dbed7.png' });
  });

  it('ignores downloads the user starts meanwhile and takes the Flow file', async () => {
    const fake = fakeDownloads({
      1: { filename: '/Users/me/Downloads/cat.png', state: 'complete' },
      2: { filename: '/Users/me/Downloads/old.png', state: 'complete' },
      3: { filename: '/Users/me/Downloads/by-extension.png', state: 'complete' },
      4: { filename: '/Users/me/Downloads/clip.mp4', state: 'complete' },
      5: { filename: '/Users/me/Downloads/Flow_result.mp4', state: 'complete' },
      9: { filename: '/Users/me/Downloads/Owl.png', state: 'complete' },
    });
    const watcher = new DownloadWatcher(fake.api, now);
    watcher.begin('image', 'doc-1/run-1');
    fake.create({ id: 1, url: 'https://example.com/cat.png', referrer: 'https://example.com/', mime: 'image/png', startTime: '2026-12-04T01:00:01Z' });
    fake.create({ id: 2, ...FLOW_BLOB, startTime: '2026-12-04T00:50:00Z' }); // started before the click
    fake.create({ id: 3, ...FLOW_BLOB, byExtensionId: 'b'.repeat(32) });
    fake.create({ id: 4, ...FLOW_BLOB, mime: 'video/mp4' }); // not the kind asked for
    fake.create({ id: 5, ...FLOW_BLOB, mime: 'application/octet-stream' }); // generic type, wrong extension: skipped at completion
    fake.create({ id: 9, url: 'https://lh3.googleusercontent.com/abc', referrer: 'https://flow.google.com/project/x', mime: 'image/png', startTime: '2026-12-04T01:00:02Z' });
    expect(await watcher.wait('doc-1/run-1', 2000)).toEqual({ ok: true, path: '/Users/me/Downloads/Owl.png' });
  });

  it('times out when Flow starts nothing and reports interruptions', async () => {
    const fake = fakeDownloads({ 1: { filename: '/Users/me/Downloads/cat.png', state: 'complete' } });
    const none = new DownloadWatcher(fake.api, now);
    none.begin('image', 'doc-1/run-1');
    fake.create({ id: 1, url: 'https://example.com/cat.png', mime: 'image/png' });
    expect(await none.wait('doc-1/run-1', 300)).toEqual({ ok: false, error: 'Chrome started no download from Flow' });
    const broken = fakeDownloads({ 6: { filename: '', state: 'interrupted' } });
    const watcher = new DownloadWatcher(broken.api, now);
    watcher.begin('video', 'doc-1/run-1');
    broken.create({ id: 6, ...FLOW_BLOB, mime: 'video/mp4' });
    expect(await watcher.wait('doc-1/run-1', 2000)).toMatchObject({ ok: false });
  });

  it('waits only on the download its own run began: a newer run supersedes it, and a cancel ends it at once', async () => {
    const fake = fakeDownloads({ 5: { filename: '/Users/me/Downloads/Owl.png', state: 'complete' } });
    const watcher = new DownloadWatcher(fake.api, now);
    watcher.begin('image', 'doc-1/run-1');
    const old = watcher.wait('doc-1/run-1', 5000);
    watcher.begin('image', 'doc-1/run-2'); // the next run of the same unit in the same page
    expect(await old).toEqual({ ok: false, error: 'a newer download superseded this one' });
    // The superseded run neither resets nor takes the newer run's download.
    expect(await watcher.wait('doc-1/run-1', 5000)).toEqual({ ok: false, error: 'no download was started for this run' });
    fake.create({ id: 5, ...FLOW_BLOB });
    expect(await watcher.wait('doc-1/run-2', 2000)).toEqual({ ok: true, path: '/Users/me/Downloads/Owl.png' });

    watcher.begin('video', 'doc-1/run-3');
    const aborted = watcher.wait('doc-1/run-3', 60_000);
    watcher.cancel('the run was aborted');
    expect(await aborted).toEqual({ ok: false, error: 'the run was aborted' });
  });
});

describe('real input for work that may be aborted', () => {
  it('checks before every input event, so an abort mid-click stops before the press', async () => {
    const api = new FakeDebugger();
    let aborted = false;
    const outcome = await withInputDebugger(api, FLOW_TAB, async (sendInput) => {
      const send = guardInput(sendInput, () => {
        if (aborted) throw new Error('aborted');
      });
      const plan = planHumanClick({ x: 700, y: 700, width: 40, height: 32 }, { width: 1280, height: 800 }, null, seeded(3));
      await runClickPlan(send, plan, () => {
        aborted = true; // the abort lands while the pointer is still moving
        return Promise.resolve();
      });
    });
    expect(outcome).toEqual({ ok: false, code: 'DEBUGGER_FAILED', message: 'aborted' });
    expect(api.calls.filter((c) => c.startsWith('Input.'))).toEqual(['Input.dispatchMouseEvent']); // one move, no press
    expect(api.calls.at(-1)).toBe('detach:7');
  });

  it('presses no Enter once the work is aborted', async () => {
    const api = new FakeDebugger();
    const outcome = await withInputDebugger(api, FLOW_TAB, (sendInput) =>
      pressEnter(
        guardInput(sendInput, () => {
          throw new Error('aborted');
        }),
        noSleep,
        seeded(1),
      ),
    );
    expect(outcome).toMatchObject({ ok: false, message: 'aborted' });
    expect(api.calls.filter((c) => c.startsWith('Input.'))).toEqual([]);
  });
});
