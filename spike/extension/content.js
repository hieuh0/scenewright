// Isolated-world content script. Reads and clicks visible controls only:
// it never touches reCAPTCHA, page globals, or network requests.
const RESTRICTION = /unusual activity|hoạt động bất thường|reCAPTCHA|extensions? that modify|tiện ích.{0,30}(sửa|thay đổi)|captcha/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (event, data = {}) =>
  chrome.runtime.sendMessage({ type: 'log', entry: { event, url: location.href, ...data } });

const visible = (el) => {
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
};
const nameOf = (el) =>
  (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.value || '')
    .replace(/\s+/g, ' ').trim().slice(0, 80);

function controls() {
  const sel = 'button, [role="button"], textarea, input, [contenteditable="true"], [role="textbox"], [role="tab"], [role="combobox"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="option"], [role="switch"], [role="slider"]';
  return [...document.querySelectorAll(sel)].filter(visible).map((el, i) => ({
    i,
    tag: el.tagName.toLowerCase(),
    role: el.getAttribute('role') || '',
    name: nameOf(el),
    disabled: el.disabled || el.getAttribute('aria-disabled') === 'true',
    checked: el.getAttribute('aria-checked') || el.getAttribute('aria-selected') || el.getAttribute('aria-pressed') || '',
  }));
}

function restriction() {
  const m = document.body.innerText.match(RESTRICTION);
  return m ? document.body.innerText.slice(Math.max(0, m.index - 120), m.index + 200).replace(/\s+/g, ' ') : null;
}

function findByName(selector, pattern) {
  const re = new RegExp(pattern, 'i');
  return [...document.querySelectorAll(selector)].filter((el) => visible(el) && re.test(nameOf(el)));
}

function typeInto(el, text) {
  el.focus();
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    document.execCommand('selectAll', false);
    document.execCommand('insertText', false, text);
  }
}

// The full event sequence a mouse press produces, for buttons that listen to
// pointer or mouse events rather than click alone.
function pressLikeMouse(el) {
  const r = el.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, composed: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, button: 0 };
  el.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
  el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
  el.focus?.();
  el.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerType: 'mouse', isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mouseup', at));
  el.dispatchEvent(new MouseEvent('click', at));
}

const ANY_CONTROL = 'button, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="option"], [role="switch"]';

function images() {
  return [...document.images].filter((im) => im.naturalWidth >= 200).map((im) => ({
    src: im.currentSrc.slice(0, 120), alt: (im.alt || '').slice(0, 60), w: im.naturalWidth, h: im.naturalHeight,
  }));
}

// The settings panel is open when its mode radios (Image / Video) are visible.
const panelOpen = () => findByName('[role="radio"]', '(^|\\s)(Image|Video)$').length > 0;

async function openSettings() {
  const t = findByName('button, [role="button"]', '^Settings trigger$');
  if (t.length !== 1) return null;
  if (!panelOpen()) {
    pressLikeMouse(t[0]);
    await sleep(1200);
  }
  return panelOpen() ? t[0] : null;
}

async function closeSettings(trigger) {
  if (!panelOpen()) return true;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
  await sleep(600);
  if (panelOpen() && trigger) { pressLikeMouse(trigger); await sleep(800); }
  return !panelOpen();
}

async function probe({ settings = false } = {}) {
  let trigger = null;
  if (settings) trigger = await openSettings();
  const list = controls();
  const blocked = restriction();
  if (settings) await closeSettings(trigger);
  const event = settings ? 'probe-settings' : 'probe';
  await log(event, { summary: `${list.length} controls, restriction=${!!blocked}`, restriction: blocked, controls: list, images: images().slice(0, 8) });
  return { count: list.length, restriction: blocked };
}

// Presses each named setting in order inside the settings panel.
async function applySettings(patterns) {
  if (!patterns?.length) return { ok: true, applied: [] };
  const trigger = await openSettings();
  if (!trigger) return { ok: false, reason: 'settings panel did not open' };
  const applied = [];
  for (const pat of patterns) {
    const hits = findByName(ANY_CONTROL, pat).filter((el) => el !== trigger);
    if (hits.length < 1) { await closeSettings(trigger); return { ok: false, reason: `setting not found: ${pat}`, applied }; }
    pressLikeMouse(hits[0]);
    await sleep(700);
    applied.push(`${nameOf(hits[0])}=${hits[0].getAttribute('aria-checked')}`);
  }
  const closed = await closeSettings(trigger);
  if (!closed) return { ok: false, reason: 'settings panel stayed open', applied };
  const label = nameOf(findByName('button, [role="button"]', '^Settings trigger$')[0] || document.body).slice(0, 80);
  return { ok: true, applied, triggerText: (findByName('button, [role="button"]', '^Settings trigger$')[0]?.innerText || '').replace(/\s+/g, ' ').trim(), label };
}

async function saveNewestImage(before, name) {
  const fresh = [...document.images].filter((im) => im.naturalWidth >= 200 && !before.has(im.currentSrc));
  if (!fresh.length) return { ok: false, reason: 'no new image element' };
  const im = fresh.sort((a, b) => b.naturalWidth * b.naturalHeight - a.naturalWidth * a.naturalHeight)[0];
  const meta = { w: im.naturalWidth, h: im.naturalHeight, src: im.currentSrc.slice(0, 120) };
  try {
    const blob = await (await fetch(im.currentSrc)).blob();
    const b64 = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
    const res = await chrome.runtime.sendMessage({ type: 'upload', name, mime: blob.type, b64 });
    return { ...meta, via: 'content', ...res };
  } catch (e) {
    const res = await chrome.runtime.sendMessage({ type: 'fetch-upload', name, url: im.currentSrc });
    return { ...meta, via: 'background', contentError: String(e), ...res };
  }
}

async function generate({ prompt, textboxPattern, submitPattern, settings = [], runLabel = 'run' }) {
  const before = restriction();
  if (before) {
    await log('stopped', { summary: 'restriction visible before submit', restriction: before });
    return { ok: false, reason: 'restriction', text: before };
  }
  const set = await applySettings(settings);
  await log('settings', { summary: JSON.stringify(set) });
  if (!set.ok) return { ok: false, reason: set.reason };
  const boxes = findByName('textarea, [contenteditable="true"], [role="textbox"], input[type="text"]', textboxPattern);
  if (boxes.length !== 1) {
    await log('stopped', { summary: `textbox matches=${boxes.length}`, candidates: boxes.map(nameOf) });
    return { ok: false, reason: `textbox matches=${boxes.length}` };
  }
  typeInto(boxes[0], prompt);
  await sleep(3000);
  let buttons = findByName('button, [role="button"]', submitPattern).filter(
    (b) => !(b.disabled || b.getAttribute('aria-disabled') === 'true'),
  );
  const candidateCount = buttons.length;
  if (buttons.length > 1) {
    // Result cards can carry buttons with the same name; keep the one beside the prompt box.
    const b0 = boxes[0].getBoundingClientRect();
    const dist = (b) => { const r = b.getBoundingClientRect(); return Math.hypot(r.x - b0.right, r.y - b0.bottom); };
    buttons = [buttons.sort((a, b) => dist(a) - dist(b))[0]];
  }
  if (buttons.length !== 1) {
    await log('stopped', { summary: `submit matches=${buttons.length}`, candidates: buttons.map(nameOf) });
    return { ok: false, reason: `submit matches=${buttons.length}` };
  }
  const imgsBefore = document.images.length;
  const srcBefore = new Set([...document.images].map((im) => im.currentSrc));
  const box = boxes[0];
  if (panelOpen()) {
    await log('stopped', { summary: 'settings panel open right before submit; not pressing' });
    return { ok: false, reason: 'settings panel open' };
  }
  const r = buttons[0].getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  const onTop = hit === buttons[0] || buttons[0].contains(hit);
  if (!onTop) {
    await log('stopped', { summary: `submit button is covered by <${hit?.tagName?.toLowerCase()}> "${hit ? nameOf(hit) : ''}"; not pressing` });
    return { ok: false, reason: 'submit button covered' };
  }
  // Single submit, never retried. Flow ignores script-made events, so the press goes
  // through the background's debugger click.
  const click = await chrome.runtime.sendMessage({ type: 'real-click', x: r.x + r.width / 2, y: r.y + r.height / 2 });
  await log('submitted', { summary: `real click "${nameOf(buttons[0])}" at ${Math.round(r.x)},${Math.round(r.y)}; candidates=${candidateCount}; click=${JSON.stringify(click)}` });
  if (!click?.ok) return { ok: false, reason: `real click failed: ${click?.error}` };
  await sleep(5000);
  const accepted = !(box.innerText || '').trim();
  await log(accepted ? 'accepted' : 'not-accepted', { summary: accepted ? 'prompt box cleared: Flow took the job' : 'prompt still in box 5s after the click' });
  if (!accepted) return { ok: false, reason: 'click not accepted' };
  // Flow keeps the prompt in the box after a submit, so success is judged only by a new image.
  for (let t = 0; t < 120; t += 3) {
    await sleep(3000);
    const r = restriction();
    if (r) {
      await log('restricted', { summary: `restriction after ${t + 3}s`, restriction: r });
      return { ok: false, reason: 'restriction', text: r };
    }
    if (document.images.length > imgsBefore) {
      await sleep(8000);
      const late = restriction();
      const saved = late ? null : await saveNewestImage(srcBefore, `${runLabel}-${Date.now()}`);
      await log('result', { summary: `new images=${document.images.length - imgsBefore} after ${t + 3}s`, restriction: late, saved });
      return { ok: !late, images: document.images.length - imgsBefore, restriction: late, saved };
    }
  }
  await log('timeout', { summary: 'no new image or restriction within 120s' });
  return { ok: false, reason: 'timeout' };
}

chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (msg?.type === 'probe') probe(msg.params).then(sendResponse);
  else if (msg?.type === 'generate') generate(msg.params).then(sendResponse);
  else return false;
  return true;
});

// Spike-only hook so a browser operator can start a run without opening the popup.
window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== 'https://flow.google.com' || e.data?.sw !== 'generate') return;
  generate(e.data.params).then((r) => log('hook-done', { summary: JSON.stringify(r).slice(0, 300) }));
});
