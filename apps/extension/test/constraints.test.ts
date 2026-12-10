import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { RULES, scanExtension } from '../tools/constraint-scanner.js';

const EXTENSION_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GOOD_MANIFEST = JSON.parse(readFileSync(join(EXTENSION_ROOT, 'manifest.json'), 'utf8')) as Record<string, unknown>;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A throwaway extension: the real manifest (optionally changed) plus source files. */
function fixture(files: Record<string, string>, manifest: Record<string, unknown> = GOOD_MANIFEST): string {
  const root = mkdtempSync(join(tmpdir(), 'sw-constraints-'));
  dirs.push(root);
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  return root;
}

const rulesOf = (root: string) => [...new Set(scanExtension(root).map((v) => v.rule))];

describe('constraint scanner', () => {
  it('passes on the Scenewright extension (manifest, sources and any built bundle)', () => {
    expect(scanExtension(EXTENSION_ROOT)).toEqual([]);
  }, 30_000); // parses about 500 kB of bundle; well under a second alone, slower while the other packages' tests load the machine

  it('lets the popup page load its own bundle with one script tag', () => {
    expect(scanExtension(fixture({ 'src/popup/popup.html': '<body><main></main><script src="popup.js"></script></body>' }))).toEqual([]);
  });

  it('passes on a clean fixture', () => {
    expect(scanExtension(fixture({ 'src/content/a.ts': "document.querySelector('[aria-label=\"Start generation\"]');" }))).toEqual([]);
    expect(scanExtension(fixture({ 'src/content/blob-reader.ts': 'export const read = (url: string) => fetch(url);' }))).toEqual([]);
  });

  const cases: [string, Record<string, string>, Record<string, unknown> | undefined, string][] = [
    ['MAIN world content script in the manifest', {}, { ...GOOD_MANIFEST, content_scripts: [{ matches: ['https://flow.google.com/*'], js: ['c.js'], world: 'MAIN' }] }, RULES.isolatedWorld],
    ['MAIN world injection in code', { 'src/a.ts': "chrome.scripting.executeScript({ target: { tabId: 1 }, world: 'MAIN', func: f });" }, undefined, RULES.isolatedWorld],
    ['script tag injection', { 'src/a.ts': "const s = document.createElement('script');" }, undefined, RULES.isolatedWorld],
    ['declarativeNetRequest permission', {}, { ...GOOD_MANIFEST, permissions: ['debugger', 'declarativeNetRequest'] }, RULES.requestTampering],
    ['webRequest blocking', { 'src/a.ts': "chrome.webRequest.onBeforeSendHeaders.addListener(f, { urls: ['<all_urls>'] }, ['blocking']);" }, undefined, RULES.requestTampering],
    ['header rewrite', { 'src/a.ts': "fetch(u, { headers: { 'Referer': 'https://flow.google.com/' } });" }, undefined, RULES.requestTampering],
    ['batchexecute call', { 'src/a.ts': "fetch('/_/LabsAiSandboxUi/data/batchexecute?rpcids=ogiZ0b');" }, undefined, RULES.flowRpc],
    ['reCAPTCHA access', { 'src/a.ts': "window.grecaptcha.enterprise.execute(key, { action: 'generate' });" }, undefined, RULES.recaptcha],
    ['reCAPTCHA script reload', { 'src/a.ts': "load('https://www.google.com/recaptcha/enterprise.js');" }, undefined, RULES.recaptcha],
    ['CDP method other than Input', { 'src/background/cdp-input.ts': "api.sendCommand(t, 'Runtime.evaluate', {});" }, undefined, RULES.debuggerInput],
    ['sendCommand outside the input wrapper', { 'src/background/main.ts': "chrome.debugger.sendCommand(t, method, p);" }, undefined, RULES.debuggerInput],
    ['silent debugger flag', { 'src/a.ts': "const flags = ['--silent-debugger-extension-api'];" }, undefined, RULES.debuggerBar],
    ['extra host permission', {}, { ...GOOD_MANIFEST, host_permissions: ['<all_urls>'] }, RULES.permissions],
    ['cookies permission', {}, { ...GOOD_MANIFEST, permissions: ['cookies'] }, RULES.requestTampering],
    // Bypasses: each one used to pass the scanner.
    ['concatenated CDP method through bracket access', { 'src/content/evil.ts': "chrome['debugger']['sendCommand']({ tabId: 1 }, 'Runtime' + '.evaluate', {});" }, undefined, RULES.debuggerInput],
    ['chrome.debugger.attach outside the input wrapper', { 'src/background/main.ts': "chrome.debugger.attach({ tabId }, '1.3');" }, undefined, RULES.debuggerInput],
    ['destructured chrome.debugger', { 'src/background/x.ts': 'const { debugger: d } = chrome; d.attach({ tabId: 1 }, "1.3");' }, undefined, RULES.debuggerInput],
    ['aliased chrome with a computed API name', { 'src/background/x.ts': "const c = chrome; c['debug' + 'ger'].attach({ tabId: 1 }, '1.3');" }, undefined, RULES.debuggerInput],
    ['computed CDP method in the input wrapper', { 'src/background/cdp-input.ts': "api.sendCommand(t, 'Input.' + name, p);" }, undefined, RULES.debuggerInput],
    ['variable CDP method in the input wrapper', { 'src/background/cdp-input.ts': 'api.sendCommand(t, method, p);' }, undefined, RULES.debuggerInput],
    ['Input method outside the allowlist', { 'src/background/cdp-input.ts': "api.sendCommand(t, 'Input.insertText', { text: 'x' });" }, undefined, RULES.debuggerInput],
    ['sendCommand taken without a direct call', { 'src/background/cdp-input.ts': "const run = api.sendCommand; run(t, 'Runtime.evaluate');" }, undefined, RULES.debuggerInput],
    ['template-string fetch to Flow', { 'src/background/x.ts': "fetch(`${'https://flow.google.com'}/x`);" }, undefined, RULES.flowRpc],
    ['fetch to Flow through a variable', { 'src/background/x.ts': "const base = 'https://labs.google/fx'; fetch(base + '/api/trpc');" }, undefined, RULES.flowRpc],
    ['XMLHttpRequest to Flow', { 'src/background/x.ts': "const x = new XMLHttpRequest(); x.open('POST', `https://flow.google.com/${path}`);" }, undefined, RULES.flowRpc],
    ['concatenated batchexecute', { 'src/background/x.ts': "const rpc = '/_/x/data/batch' + 'execute';" }, undefined, RULES.flowRpc],
    ['network request from the Flow page', { 'src/content/x.ts': "void fetch('/api/projects');" }, undefined, RULES.flowRpc],
    ['blob reading outside the blob reader', { 'src/content/x.ts': 'void fetch(url);' }, undefined, RULES.flowRpc],
    ['XMLHttpRequest in the blob reader', { 'src/content/blob-reader.ts': 'new XMLHttpRequest();' }, undefined, RULES.flowRpc],
    ['fetch aliased in the blob reader', { 'src/content/blob-reader.ts': 'const f = fetch; void f(url);' }, undefined, RULES.flowRpc],
    ['blob reader fetching a Google host', { 'src/content/blob-reader.ts': "void fetch('https://flow.google.com/_/x');" }, undefined, RULES.flowRpc],
    ['Headers.set Origin', { 'src/background/x.ts': "new Headers().set('Origin', origin);" }, undefined, RULES.requestTampering],
    ['Headers.append Cookie', { 'src/background/x.ts': "headers.append('Cookie', cookie);" }, undefined, RULES.requestTampering],
    ['header object with a variable Referer', { 'src/background/x.ts': 'fetch(u, { headers: { Referer: ref } });' }, undefined, RULES.requestTampering],
    ['lower-case origin header object', { 'src/background/x.ts': 'fetch(u, { headers: { origin } });' }, undefined, RULES.requestTampering],
    ['fetch referrer option', { 'src/background/x.ts': "fetch(u, { referrer: 'https://flow.google.com/' + p });" }, undefined, RULES.requestTampering],
    ['reCAPTCHA iframe query', { 'src/content/x.ts': 'document.querySelector(\'iframe[src*="recaptcha"]\');' }, undefined, RULES.recaptcha],
    ['concatenated reCAPTCHA name', { 'src/content/x.ts': "document.querySelector('iframe[title*=\"' + 're' + 'captcha' + '\"]');" }, undefined, RULES.recaptcha],
    ['reading into a frame', { 'src/content/x.ts': "frame.contentWindow.postMessage('x', '*');" }, undefined, RULES.recaptcha],
    ['insertAdjacentHTML with a script tag', { 'src/content/x.ts': "el.insertAdjacentHTML('beforeend', '<script src=\"x.js\"></script>');" }, undefined, RULES.isolatedWorld],
    ['innerHTML assignment', { 'src/content/x.ts': 'el.innerHTML = html;' }, undefined, RULES.isolatedWorld],
    ['document.write', { 'src/content/x.ts': 'document.write(markup);' }, undefined, RULES.isolatedWorld],
    ['MAIN world executeScript in a .tsx file', { 'src/ui/view.tsx': "chrome.scripting.executeScript({ target: { tabId: 1 }, world: 'MAIN', func: () => 1 });\nexport const View = () => <div />;" }, undefined, RULES.isolatedWorld],
    ['injection world from a variable in a .mjs file', { 'src/a.mjs': "const w = 'MA' + 'IN'; api.run({ world: w });" }, undefined, RULES.isolatedWorld],
    ['bracket access to chrome in a .cjs file', { 'src/b.cjs': "chrome['scripting'].executeScript({ target: { tabId: 1 } });" }, undefined, RULES.isolatedWorld],
    ['reCAPTCHA in a .jsx file', { 'src/c.jsx': "export const C = () => <div>{window.grecaptcha}</div>;" }, undefined, RULES.recaptcha],
    ['fetch aliased to a variable', { 'src/background/x.ts': "const f = fetch; f('https://labs.google/fx/api');" }, undefined, RULES.flowRpc],
    ['globalThis.fetch taken as a value', { 'src/background/x.ts': 'const f = globalThis.fetch; void f(url);' }, undefined, RULES.flowRpc],
    ['fetch taken with a computed name', { 'src/background/x.ts': "const f = self['fe' + 'tch']; void f(url);" }, undefined, RULES.flowRpc],
    ['fetch destructured from the global object', { 'src/background/x.ts': 'const { fetch: f } = globalThis; void f(url);' }, undefined, RULES.flowRpc],
    ['fetch called through .call', { 'src/background/x.ts': 'void fetch.call(null, url);' }, undefined, RULES.flowRpc],
    ['fetch passed as a value', { 'src/background/x.ts': 'register({ get: fetch });' }, undefined, RULES.flowRpc],
    ['XMLHttpRequest aliased', { 'src/background/x.ts': 'const X = XMLHttpRequest; new X();' }, undefined, RULES.flowRpc],
    ['self.fetch to a Flow host', { 'src/background/x.ts': "void self['fetch']('https://flow.google.com/x');" }, undefined, RULES.flowRpc],
    ['fetch called through a computed name built in a variable', { 'src/background/x.ts': "const n = 'fe' + 'tch'; (globalThis as any)[n]('https://labs.google/x');" }, undefined, RULES.flowRpc],
    ['fetch read with Reflect.get', { 'src/background/x.ts': "Reflect.get(globalThis, 'fetch')(url);" }, undefined, RULES.flowRpc],
    ['fetch name built for Reflect.get', { 'src/background/x.ts': "const k = 'fe' + 'tch'; Reflect.get(self, k)(url);" }, undefined, RULES.flowRpc],
    ['fetch called with Reflect.apply', { 'src/background/x.ts': 'Reflect.apply(fetch, undefined, [url]);' }, undefined, RULES.flowRpc],
    ['XMLHttpRequest built with Reflect.construct', { 'src/background/x.ts': 'Reflect.construct(XMLHttpRequest, []);' }, undefined, RULES.flowRpc],
    ['Reflect.get on the global object with a computed name', { 'src/background/x.ts': 'Reflect.get(globalThis, pick())(url);' }, undefined, RULES.flowRpc],
    ['global member found at run time', { 'src/background/x.ts': "const g = globalThis as any; g[Object.keys(g).find((k) => k.length === 5)](url);" }, undefined, RULES.flowRpc],
    ['window member with a variable name', { 'src/background/x.ts': 'let name = "x"; name = pick(); void window[name](url);' }, undefined, RULES.flowRpc],
    ['inline script in the popup page', { 'src/popup/popup.html': '<body><script src="popup.js"></script><script>alert(1)</script></body>' }, undefined, RULES.isolatedWorld],
    ['another script in the popup page', { 'src/popup/popup.html': '<body><script src="https://example.com/x.js"></script></body>' }, undefined, RULES.isolatedWorld],
    ['the popup script tag in another page', { 'src/other/popup.html': '<body><script src="popup.js"></script></body>' }, undefined, RULES.isolatedWorld],
  ];

  it.each(cases)('fails on %s', (_name, files, manifest, rule) => {
    expect(rulesOf(fixture(files, manifest))).toContain(rule);
  });

  it('allows the two Input commands, spelled as literals, in the debugger wrapper', () => {
    const root = fixture({
      'src/background/cdp-input.ts': [
        'export function chromeDebugger() { return chrome.debugger; }',
        "if (method === 'Input.dispatchMouseEvent') await api.sendCommand(target, 'Input.dispatchMouseEvent', params);",
        "else await api.sendCommand(target, 'Input.dispatchKeyEvent', params);",
      ].join('\n'),
    });
    expect(scanExtension(root)).toEqual([]);
  });

  it('allows direct fetch calls, fetch-typed members and wrappers that call fetch directly', () => {
    const root = fixture({
      'src/background/x.ts': [
        'interface Deps { fetch: typeof fetch }',
        'const deps: Deps = { fetch: (input, init) => fetch(input, init) };',
        "void deps.fetch('http://127.0.0.1:8787/selfcheck/next');",
        "void globalThis.fetch('http://127.0.0.1:8787/health');",
        "const key = 'scenewright' + 'Port'; void globalThis[key];",
        "void Reflect.get(settings, 'port');",
        'const x = new XMLHttpRequest();',
      ].join('\n'),
    });
    expect(scanExtension(root)).toEqual([]);
  });

  it('ignores forbidden words in comments', () => {
    const root = fixture({ 'src/content/a.ts': "// never touches reCAPTCHA or chrome.debugger\n/* no batchexecute */\nexport const a = 1;" });
    expect(scanExtension(root)).toEqual([]);
  });
});
