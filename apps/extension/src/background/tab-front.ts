/**
 * Real input goes only to a Flow tab that is shown. In a hidden tab Chrome
 * slows the page's timers (Flow's and the driver's) and a real key or click
 * may not reach the focused box: a project kept its default name and a Flow
 * Agent message was never sent that way (10/12). So the tab is brought to the
 * front of its window first; its window itself is never raised over other
 * apps, so a minimized window is reported instead.
 */

/** What this needs from Chrome (injectable for tests). */
export interface TabFrontApi {
  getTab(tabId: number): Promise<{ active: boolean; windowId: number }>;
  activate(tabId: number): Promise<void>;
  windowState(windowId: number): Promise<string | undefined>;
  sleep(ms: number): Promise<void>;
}

/** Time a tab just brought to the front gets to repaint before input reaches it. */
export const SETTLE_MS = 600;

export type FrontOutcome = { ok: true; activated: boolean } | { ok: false; message: string };

export async function bringTabToFront(api: TabFrontApi, tabId: number): Promise<FrontOutcome> {
  const tab = await api.getTab(tabId);
  if ((await api.windowState(tab.windowId)) === 'minimized') {
    return { ok: false, message: 'The Flow tab is hidden: its Chrome window is minimized. Show the window, then queue the work again.' };
  }
  if (tab.active) return { ok: true, activated: false };
  await api.activate(tabId);
  await api.sleep(SETTLE_MS);
  return { ok: true, activated: true };
}
