const $ = (id) => document.getElementById(id);
const fields = ['prompt', 'textbox', 'submit', 'settings', 'runLabel'];
chrome.storage.local.get(fields, (v) => fields.forEach((f) => v[f] && ($(f).value = v[f])));
const save = () => chrome.storage.local.set(Object.fromEntries(fields.map((f) => [f, $(f).value])));

async function send(msg) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url?.startsWith('https://flow.google.com/')) return ($('out').textContent = 'Mở tab flow.google.com trước.');
  $('out').textContent = 'Đang chạy...';
  chrome.tabs.sendMessage(tab.id, msg, (r) => ($('out').textContent = JSON.stringify(r ?? chrome.runtime.lastError?.message, null, 1)));
}

$('probe').onclick = () => send({ type: 'probe', params: {} });
$('probeSettings').onclick = () => send({ type: 'probe', params: { settings: true } });
$('generate').onclick = () => {
  save();
  if (!$('prompt').value.trim() || !$('textbox').value || !$('submit').value) return ($('out').textContent = 'Điền đủ 3 ô.');
  $('generate').disabled = true; // one click per popup open
  send({ type: 'generate', params: { prompt: $('prompt').value, textboxPattern: $('textbox').value, submitPattern: $('submit').value, settings: $('settings').value.split('\n').map((x) => x.trim()).filter(Boolean), runLabel: $('runLabel').value || 'run' } });
};
