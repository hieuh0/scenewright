import { describe, expect, it } from 'vitest';
import { SETTLE_MS, bringTabToFront, type TabFrontApi } from '../src/background/tab-front.js';

function fake(tab: { active: boolean; windowId: number }, state = 'normal') {
  const calls: string[] = [];
  const api: TabFrontApi = {
    getTab: () => Promise.resolve(tab),
    activate: (tabId) => {
      calls.push(`activate:${tabId}`);
      return Promise.resolve();
    },
    windowState: () => Promise.resolve(state),
    sleep: (ms) => {
      calls.push(`sleep:${ms}`);
      return Promise.resolve();
    },
  };
  return { api, calls };
}

describe('bringing the Flow tab to the front before real input', () => {
  it('leaves a tab that is already shown alone', async () => {
    const { api, calls } = fake({ active: true, windowId: 1 });
    expect(await bringTabToFront(api, 7)).toEqual({ ok: true, activated: false });
    expect(calls).toEqual([]);
  });

  it('shows a background tab and lets it repaint before input', async () => {
    const { api, calls } = fake({ active: false, windowId: 1 });
    expect(await bringTabToFront(api, 7)).toEqual({ ok: true, activated: true });
    expect(calls).toEqual(['activate:7', `sleep:${SETTLE_MS}`]);
  });

  it('reports a minimized window instead of raising it', async () => {
    const { api, calls } = fake({ active: false, windowId: 1 }, 'minimized');
    const outcome = await bringTabToFront(api, 7);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? '' : outcome.message).toContain('minimized');
    expect(calls).toEqual([]);
  });
});
