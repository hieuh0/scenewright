// Fails if the extension uses any mechanism the project rules forbid.
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../extension/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', dir)));
const problems = [];

for (const cs of manifest.content_scripts ?? []) if (cs.world === 'MAIN') problems.push('content script in MAIN world');
if (manifest.declarative_net_request) problems.push('declarative_net_request rules');
for (const p of ['declarativeNetRequest', 'webRequest', 'scripting', 'cookies'])
  if (manifest.permissions?.includes(p)) problems.push(`permission ${p}`);
if (manifest.web_accessible_resources) problems.push('web_accessible_resources');

for (const f of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
  const src = readFileSync(new URL(f, dir), 'utf8');
  if (/grecaptcha|recaptcha\/(api|enterprise)|batchexecute|\/_\/LabsAiSandbox/i.test(src)) problems.push(`${f}: touches reCAPTCHA or Flow RPC`);
  if (/Referer|Origin['"]?\s*:/.test(src)) problems.push(`${f}: sets request headers`);
  if (/createElement\(\s*['"]script/.test(src)) problems.push(`${f}: injects script tags`);
  for (const m of src.matchAll(/['"]([A-Z][A-Za-z]+\.[a-z][A-Za-z]+)['"]/g))
    if (/^(Runtime|Network|Fetch|Page|Emulation|Target|Debugger|Storage|Security)\./.test(m[1])) problems.push(`${f}: CDP method ${m[1]}`);
  if (/silent-debugger-extension-api/.test(src)) problems.push(`${f}: hides the debugger bar`);
}

if (problems.length) {
  console.error('FAIL\n- ' + problems.join('\n- '));
  process.exit(1);
}
console.log('PASS: extension respects all constraints');
