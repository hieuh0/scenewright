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
  });

  it('passes on a clean fixture', () => {
    expect(scanExtension(fixture({ 'src/content/a.ts': "document.querySelector('[aria-label=\"Start generation\"]');" }))).toEqual([]);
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
  ];

  it.each(cases)('fails on %s', (_name, files, manifest, rule) => {
    expect(rulesOf(fixture(files, manifest))).toContain(rule);
  });

  it('allows the two Input commands in the debugger wrapper', () => {
    const root = fixture({
      'src/background/cdp-input.ts': "const ok = ['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent']; api.sendCommand(t, method, p);",
    });
    expect(scanExtension(root)).toEqual([]);
  });
});
