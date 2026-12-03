/**
 * The only place that talks to chrome.debugger. It may send exactly two CDP
 * commands, Input.dispatchMouseEvent and Input.dispatchKeyEvent, only to a
 * Flow tab, attached right before the input and detached right after. Chrome
 * shows its "is debugging this browser" bar meanwhile; nothing here hides it.
 */

export const ALLOWED_CDP_METHODS = ['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent'] as const;
export type InputMethod = (typeof ALLOWED_CDP_METHODS)[number];
export type SendInput = (method: InputMethod, params: Record<string, unknown>) => Promise<void>;

const FLOW_TAB = /^https:\/\/flow\.google\.com\//;
const PROTOCOL_VERSION = '1.3';

export interface DebuggerTarget {
  tabId: number;
}

/** The subset of chrome.debugger used here (injectable for tests). */
export interface DebuggerApi {
  attach(target: DebuggerTarget, version: string): Promise<void>;
  detach(target: DebuggerTarget): Promise<void>;
  sendCommand(target: DebuggerTarget, method: string, params?: object): Promise<unknown>;
  onDetach: {
    addListener(callback: (source: { tabId?: number }, reason: string) => void): void;
    removeListener(callback: (source: { tabId?: number }, reason: string) => void): void;
  };
}

/** Chrome's debugger API. Only this file may reference it (the constraint scanner checks). */
export function chromeDebugger(): DebuggerApi {
  return chrome.debugger;
}

export type InputOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'DEBUGGER_CANCELED' | 'DEBUGGER_FAILED'; message: string };

class CanceledByUser extends Error {}

/**
 * `send`, checking `allowed` (which throws to stop) before every input event,
 * so the input stops at the next event once the work is aborted or lost. For
 * a click this holds even halfway: a press is never followed by its release.
 * For a key it only narrows the window: Enter submits on keyDown, so once
 * keyDown is sent, withholding keyUp does not undo the submission.
 */
export function guardInput(send: SendInput, allowed: () => void): SendInput {
  return (method, params) => {
    allowed();
    return send(method, params);
  };
}

/**
 * Attach to the Flow tab, run `work` with an Input-only sender, and always
 * detach. If the user presses Cancel on Chrome's debugging bar, the work
 * stops and the outcome is DEBUGGER_CANCELED; the caller fails the job and
 * never retries.
 */
export async function withInputDebugger<T>(
  api: DebuggerApi,
  tab: { id: number; url: string },
  work: (send: SendInput) => Promise<T>,
): Promise<InputOutcome<T>> {
  if (!FLOW_TAB.test(tab.url)) {
    return { ok: false, code: 'DEBUGGER_FAILED', message: `Refusing to attach to a non-Flow tab: ${tab.url}` };
  }
  const target: DebuggerTarget = { tabId: tab.id };
  let canceled = false;
  const onDetach = (source: { tabId?: number }, reason: string) => {
    if (source.tabId === tab.id && reason === 'canceled_by_user') canceled = true;
  };
  try {
    await api.attach(target, PROTOCOL_VERSION);
  } catch (error) {
    return { ok: false, code: 'DEBUGGER_FAILED', message: `Could not attach the debugger: ${(error as Error).message}` };
  }
  api.onDetach.addListener(onDetach);
  // Each command is spelled out as a literal, so the constraint scanner can
  // prove that nothing but these two Input methods ever reaches the debugger.
  const send: SendInput = async (method, params) => {
    if (!ALLOWED_CDP_METHODS.includes(method)) throw new Error(`CDP method not allowed: ${String(method)}`);
    if (canceled) throw new CanceledByUser();
    if (method === 'Input.dispatchMouseEvent') await api.sendCommand(target, 'Input.dispatchMouseEvent', params);
    else await api.sendCommand(target, 'Input.dispatchKeyEvent', params);
  };
  try {
    const value = await work(send);
    if (canceled) return { ok: false, code: 'DEBUGGER_CANCELED', message: 'Cancelled on Chrome’s debugging bar' };
    return { ok: true, value };
  } catch (error) {
    if (canceled || error instanceof CanceledByUser) {
      return { ok: false, code: 'DEBUGGER_CANCELED', message: 'Cancelled on Chrome’s debugging bar' };
    }
    return { ok: false, code: 'DEBUGGER_FAILED', message: (error as Error).message };
  } finally {
    api.onDetach.removeListener(onDetach);
    if (!canceled) await api.detach(target).catch(() => undefined);
  }
}

/** A real Enter key press (keyDown with text, then keyUp after a short human delay). */
export async function pressEnter(send: SendInput, sleep: (ms: number) => Promise<void>, random: () => number): Promise<void> {
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, text: '\r', unmodifiedText: '\r' });
  await sleep(Math.round(50 + random() * 90));
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}
