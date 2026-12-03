// Forwards log entries from the content script to the local spike server.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'log') return false;
  fetch('http://127.0.0.1:8200/log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(msg.entry),
  })
    .then(() => sendResponse({ ok: true }))
    .catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});

// Saves a generated image to the local spike server (127.0.0.1 only).
async function upload(name, mime, bytes) {
  const res = await fetch(`http://127.0.0.1:8200/upload?name=${encodeURIComponent(name)}&mime=${encodeURIComponent(mime || '')}`, {
    method: 'POST', body: bytes,
  });
  return res.json();
}
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'upload') {
    const bytes = Uint8Array.from(atob(msg.b64), (c) => c.charCodeAt(0));
    upload(msg.name, msg.mime, bytes).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'fetch-upload') {
    fetch(msg.url)
      .then(async (r) => upload(msg.name, r.headers.get('content-type'), new Uint8Array(await r.arrayBuffer())))
      .then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  return false;
});

// Real mouse click on the Flow tab. Uses only Input.dispatchMouseEvent and detaches
// right after, so Chrome shows its "is debugging this browser" bar while it runs.
const ALLOWED_CDP = new Set(['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent']);
async function cdp(target, method, params) {
  if (!ALLOWED_CDP.has(method)) throw new Error(`CDP method not allowed: ${method}`);
  return chrome.debugger.sendCommand(target, method, params);
}
async function realClick(tabId, x, y) {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  try {
    await cdp(target, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp(target, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp(target, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== 'real-click') return false;
  const tab = sender.tab;
  if (!tab?.url?.startsWith('https://flow.google.com/')) { sendResponse({ ok: false, error: 'not a Flow tab' }); return false; }
  realClick(tab.id, msg.x, msg.y).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});
