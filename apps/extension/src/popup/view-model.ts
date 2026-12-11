import type { QueuePause } from '@scenewright/shared';
import type { PopupStatus } from '../background/status.js';

/** The colour family of the status: drives the dot, the pill and the hero accent. */
export type Tone = 'ok' | 'busy' | 'warn' | 'danger' | 'off';

/** What the popup shows for one status, decided without touching the DOM. */
export interface PopupView {
  tone: Tone;
  /** Short state name in the header pill. */
  pill: string;
  headline: string;
  body: string;
  /** A terminal command the user runs to fix the state, shown with a Copy button. */
  command: { label: string; text: string } | null;
  /** Extra detail line (the prompt of the work, Flow's warning text). */
  detail: string | null;
  /** The Flow tab action, or null while not connected. */
  flow: { label: string; hint: string } | null;
  /** The server answers HTTP, so its dashboard can open. */
  dashboard: boolean;
}

const RESUME = 'Resume it from the dashboard or with “scenewright queue resume”.';

const REASONS: Record<NonNullable<QueuePause['reason']>, string> = {
  user: 'you paused it',
  unusual_activity: 'an unusual-activity warning',
  captcha: 'a captcha',
  extension_warning: 'a warning about browser extensions',
  agent_error: 'an Agent error',
};

const START_COMMAND = 'pnpm --filter @scenewright/server start';

function flowAction(status: PopupStatus): PopupView['flow'] {
  if (status.work_tab_id !== null) return { label: 'Show Flow tab', hint: 'Working in this tab' };
  if (status.flow_tab_open) return { label: 'Show Flow tab', hint: 'A Flow tab is open' };
  return { label: 'Open Flow', hint: 'Jobs run in a Flow project tab' };
}

export function viewFor(status: PopupStatus): PopupView {
  const pair = { label: 'Run once in your terminal', text: `scenewright pair-extension ${status.extension_id}` };
  const base = { command: null, detail: null, flow: null, dashboard: false };
  switch (status.connection) {
    case 'connecting':
      return { ...base, tone: 'off', pill: 'Connecting', headline: 'Connecting…', body: `Looking for the Scenewright server on port ${status.port}.` };
    case 'reconnecting':
      return { ...base, tone: 'off', pill: 'Reconnecting', headline: 'Reconnecting…', body: 'The server is up. The extension reconnects on its own in a few seconds.', dashboard: true };
    case 'unreachable':
      return {
        ...base,
        tone: 'off',
        pill: 'Offline',
        headline: 'Server not running',
        body: `Nothing answers on 127.0.0.1:${status.port}. Start the server, or change the port below if it runs elsewhere.`,
        command: { label: 'Start the server', text: START_COMMAND },
      };
    case 'unpaired':
      return { ...base, tone: 'warn', pill: 'Not paired', headline: 'Pair this browser', body: 'The server does not know this extension yet. Pair it once and this popup updates by itself.', command: pair, dashboard: true };
    case 'paired_elsewhere':
      return {
        ...base,
        tone: 'warn',
        pill: 'Not paired',
        headline: 'Paired with another extension',
        body: 'The server trusts a different Scenewright install. If this one is yours, pair it instead.',
        command: pair,
        dashboard: true,
      };
    case 'duplicate':
      return {
        ...base,
        tone: 'danger',
        pill: 'Conflict',
        headline: 'Two Scenewright extensions',
        body: 'Another Scenewright extension is already connected to the server, so this one is refused. Turn one of them off in chrome://extensions; the other one connects by itself.',
        dashboard: true,
      };
    case 'connected':
      break;
  }
  const connected = { ...base, flow: flowAction(status), dashboard: true };
  const pause = status.pause;
  if (pause?.paused) {
    if (pause.reason === 'user' || pause.reason === null) {
      return { ...connected, tone: 'warn', pill: 'Paused', headline: 'Queue paused', body: `No new jobs start while it is paused. ${RESUME}` };
    }
    return {
      ...connected,
      tone: 'danger',
      pill: 'Stopped',
      headline: 'Queue stopped',
      body: `Flow showed ${REASONS[pause.reason]}. Check the Flow tab yourself first. ${RESUME}`,
      detail: pause.detail,
    };
  }
  if (status.work) return { ...connected, tone: 'busy', pill: 'Working', headline: status.work.title, body: 'Leave the Flow tab open while Scenewright clicks in it.', detail: status.work.detail };
  return { ...connected, tone: 'ok', pill: 'Connected', headline: 'Ready', body: 'Connected to the server and waiting for jobs.' };
}
