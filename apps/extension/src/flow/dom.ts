/** Small DOM helpers for an isolated-world content script: read and press visible controls only. */

export const CONTROL_SELECTOR =
  'button, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="option"], [role="switch"], a[href]';
export const TEXTBOX_SELECTOR = 'textarea, [contenteditable="true"], [role="textbox"], input[type="text"], input:not([type])';

export function isVisible(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  return !style || (style.visibility !== 'hidden' && style.display !== 'none');
}

/** Accessible name as Flow exposes it: aria-label, placeholder, then visible text. */
export function nameOf(el: Element): string {
  const raw =
    el.getAttribute('aria-label') ||
    el.getAttribute('placeholder') ||
    (el as HTMLElement).innerText ||
    el.textContent ||
    (el as HTMLInputElement).value ||
    '';
  return raw.replace(/\s+/g, ' ').trim();
}

export function textOf(el: Element | null | undefined): string {
  if (!el) return '';
  return ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
}

export function findAll(root: ParentNode, selector: string, pattern: RegExp): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(selector)].filter((el) => isVisible(el) && pattern.test(nameOf(el)));
}

export function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
}

export function isChecked(el: Element): boolean {
  return ['aria-checked', 'aria-selected', 'aria-pressed'].some((attr) => el.getAttribute(attr) === 'true');
}

/**
 * Press a non-generation control (settings, menus, pickers) with the full
 * pointer and mouse sequence. Flow ignores script events for Generate, which
 * therefore always goes through a real debugger click instead.
 */
export function press(el: HTMLElement): void {
  const rect = el.getBoundingClientRect();
  const at = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: rect.x + rect.width / 2,
    clientY: rect.y + rect.height / 2,
    button: 0,
  };
  const view = el.ownerDocument.defaultView;
  const Pointer = view?.PointerEvent ?? view?.MouseEvent ?? MouseEvent;
  el.dispatchEvent(new Pointer('pointerdown', { ...at, buttons: 1 }));
  el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
  el.focus?.();
  el.dispatchEvent(new Pointer('pointerup', at));
  el.dispatchEvent(new MouseEvent('mouseup', at));
  el.click();
}

/** Replace the content of a textbox the way typing would (input events fire). */
export function typeInto(el: HTMLElement, text: string): void {
  el.focus();
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  const doc = el.ownerDocument;
  const selection = doc.getSelection();
  if (selection) {
    const range = doc.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  // execCommand keeps the editor's own state in sync; fall back to a plain edit.
  const inserted = typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, text);
  if (!inserted || textOf(el) !== text.replace(/\s+/g, ' ').trim()) {
    el.textContent = text;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  }
}

/** Type text at the end of an editable box, keeping what it holds (mention chips included). */
export function appendInto(el: HTMLElement, text: string): void {
  el.focus();
  const doc = el.ownerDocument;
  const selection = doc.getSelection();
  if (selection) {
    const range = doc.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  const inserted = typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, text);
  if (!inserted) {
    // Into the last paragraph, never into a mention chip.
    const paragraphs = el.querySelectorAll('p');
    (paragraphs[paragraphs.length - 1] ?? el).append(doc.createTextNode(text));
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  }
}

export function boxText(el: HTMLElement): string {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value.replace(/\s+/g, ' ').trim();
  return textOf(el);
}
