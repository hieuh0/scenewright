// The toolbar popup: reads the background's status once a second and shows it.
// All text goes in through textContent; the popup never talks to the server or Flow.
import type { PopupStatus } from '../background/status.js';
import type { PopupActionResponse, PopupRequest } from '../runtime-messages.js';
import { viewFor } from './view-model.js';

const POLL_MS = 1000;
const COPIED_MS = 1500;

const $ = <T extends HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`popup.html has no #${id}`);
  return el as T;
};

const root = document.querySelector<HTMLElement>('.popup');
const el = {
  pillText: $('pill-text'),
  headline: $('headline'),
  body: $('body'),
  detail: $('detail'),
  command: $('command'),
  commandLabel: $('command-label'),
  commandText: $('command-text'),
  copy: $<HTMLButtonElement>('copy'),
  flowRow: $('flow-row'),
  flowHint: $('flow-hint'),
  flow: $<HTMLButtonElement>('flow'),
  dashboard: $<HTMLButtonElement>('dashboard'),
  error: $('error'),
  portForm: $<HTMLFormElement>('port-form'),
  port: $<HTMLInputElement>('port'),
  portSave: $<HTMLButtonElement>('port-save'),
  portHint: $('port-hint'),
  version: $('version'),
};

let portEdited = false;

function send<T>(request: PopupRequest): Promise<T> {
  return chrome.runtime.sendMessage<PopupRequest, T>(request);
}

function setText(node: HTMLElement, text: string | null): void {
  node.hidden = !text;
  node.textContent = text ?? '';
}

function render(status: PopupStatus): void {
  const view = viewFor(status);
  if (root) root.dataset.tone = view.tone;
  el.pillText.textContent = view.pill;
  el.headline.textContent = view.headline;
  el.body.textContent = view.body;
  setText(el.detail, view.detail);

  el.command.hidden = !view.command;
  el.commandLabel.textContent = view.command?.label ?? '';
  el.commandText.textContent = view.command?.text ?? '';

  el.flowRow.hidden = !view.flow;
  el.flow.textContent = view.flow?.label ?? '';
  el.flowHint.textContent = view.flow?.hint ?? '';
  el.dashboard.hidden = !view.dashboard;

  if (!portEdited && document.activeElement !== el.port) el.port.value = String(status.port);
  // "0.1.0+<build id>": the build id is for bug reports, so it waits in the tooltip.
  el.version.textContent = `v${status.version.split('+')[0]}`;
  el.version.title = `Version ${status.version}`;
}

function showError(message: string | null): void {
  setText(el.error, message);
}

async function refresh(): Promise<void> {
  try {
    render(await send<PopupStatus>({ kind: 'popup-status' }));
  } catch {
    // The background is restarting (for example right after a port change).
  }
}

async function act(request: PopupRequest, closeAfter: boolean): Promise<void> {
  showError(null);
  const outcome = await send<PopupActionResponse>(request).catch((error: unknown) => ({ ok: false as const, error: String(error) }));
  if (!outcome.ok) showError(outcome.error);
  else if (closeAfter) window.close();
}

el.flow.addEventListener('click', () => void act({ kind: 'popup-show-flow' }, true));
el.dashboard.addEventListener('click', () => void act({ kind: 'popup-open-dashboard' }, true));

el.copy.addEventListener('click', () => {
  const text = el.commandText.textContent ?? '';
  void navigator.clipboard.writeText(text).then(
    () => {
      el.copy.textContent = 'Copied';
      el.copy.dataset.done = 'true';
      setTimeout(() => {
        el.copy.textContent = 'Copy';
        delete el.copy.dataset.done;
      }, COPIED_MS);
    },
    () => showError('Could not copy. Select the command and copy it by hand.'),
  );
});

function setPortHint(text: string, isError: boolean): void {
  el.portHint.textContent = text;
  el.portHint.dataset.error = String(isError);
  el.port.setAttribute('aria-invalid', String(isError));
}

el.port.addEventListener('input', () => {
  portEdited = true;
  setPortHint('Saving reloads the extension.', false);
});

el.portForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const port = Number(el.port.value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    setPortHint('Use a port between 1024 and 65535.', true);
    el.port.focus();
    return;
  }
  el.portSave.disabled = true;
  void send<PopupActionResponse>({ kind: 'popup-set-port', port })
    .then((outcome) => {
      if (outcome.ok) {
        portEdited = false;
        setPortHint('Saved. Reconnecting…', false);
      } else setPortHint(outcome.error, true);
    })
    .catch(() => setPortHint('Saved. Reconnecting…', false))
    .finally(() => {
      el.portSave.disabled = false;
    });
});

void refresh();
setInterval(() => void refresh(), POLL_MS);
