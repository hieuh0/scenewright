// Scans the extension's manifest and code for anything the project rules
// forbid. Run by the extension tests and by its build. Self-contained so Node
// can run it directly: `node tools/constraint-scanner.ts [extension dir]`.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Violation {
  rule: string;
  where: string;
  detail: string;
}

/** Rule ids, one per constraint the scanner can check statically. */
export const RULES = {
  isolatedWorld: 'content scripts stay in the isolated world (no MAIN world, no script injection)',
  recaptcha: 'never read, wrap, replace or reload reCAPTCHA',
  requestTampering: 'no header changes, no declarativeNetRequest or webRequest',
  flowRpc: 'never call Flow batchexecute RPCs directly',
  debuggerInput: 'chrome.debugger only with Input.dispatchMouseEvent / Input.dispatchKeyEvent on the Flow tab',
  debuggerBar: 'never hide Chrome’s debugging infobar',
  permissions: 'only the permissions and hosts the drivers need',
} as const;
type RuleId = keyof typeof RULES;

const ALLOWED_PERMISSIONS = new Set(['debugger', 'downloads', 'notifications', 'storage']);
const ALLOWED_HOSTS = new Set(['https://flow.google.com/*', 'http://127.0.0.1/*']);
const ALLOWED_CDP = new Set(['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent']);
const CDP_DOMAINS =
  /^(Accessibility|Animation|Audits|Browser|CSS|CacheStorage|Console|DOM|DOMDebugger|DOMSnapshot|DOMStorage|Debugger|DeviceOrientation|Emulation|Fetch|HeadlessExperimental|HeapProfiler|IO|IndexedDB|Input|Inspector|LayerTree|Log|Media|Memory|Network|Overlay|Page|Performance|Profiler|Runtime|Schema|Security|ServiceWorker|Storage|SystemInfo|Target|Tethering|Tracing|WebAudio|WebAuthn)\.[a-z]\w*$/;
/** The one file allowed to call chrome.debugger.sendCommand. */
const DEBUGGER_FILE = /(^|\/)background\/cdp-input\.ts$/;

const SOURCE_PATTERNS: { rule: RuleId; pattern: RegExp; detail: string; sourceOnly?: boolean }[] = [
  { rule: 'isolatedWorld', pattern: /world\s*:\s*['"`]MAIN['"`]/, detail: 'MAIN world injection' },
  { rule: 'isolatedWorld', pattern: /chrome\.scripting|\bexecuteScript\b|registerContentScripts/, detail: 'script injection API' },
  { rule: 'isolatedWorld', pattern: /createElement\(\s*['"`]script['"`]/i, detail: 'script tag injection' },
  { rule: 'isolatedWorld', pattern: /\bwrappedJSObject\b|\bexportFunction\(/, detail: 'page-script access' },
  // Our own code never builds code at run time. (zod's bundled eval probe is harmless: MV3's CSP blocks it.)
  { rule: 'isolatedWorld', pattern: /\beval\(|new Function\(/, detail: 'dynamic code', sourceOnly: true },
  { rule: 'recaptcha', pattern: /grecaptcha|recaptcha\/(api|enterprise)|recaptcha__|(gstatic|google)\.com\/recaptcha/i, detail: 'reCAPTCHA script or object' },
  { rule: 'requestTampering', pattern: /declarativeNetRequest|\bwebRequest\b|chrome\.cookies|\bsetRequestHeader\(/, detail: 'request modification API' },
  { rule: 'requestTampering', pattern: /['"`]?(Referer|Origin|Cookie)['"`]?\s*:\s*['"`]/, detail: 'hand-written request header' },
  { rule: 'flowRpc', pattern: /batchexecute|LabsAiSandbox|\/_\/[A-Z]\w+Ui\/data|\bf\.req\b/, detail: 'Flow RPC endpoint' },
  { rule: 'flowRpc', pattern: /fetch\(\s*['"`]https:\/\/(flow|labs|aisandbox-pa)\.google/, detail: 'direct request to Flow' },
  { rule: 'debuggerBar', pattern: /silent-debugger-extension-api/, detail: 'flag that hides the debugging bar' },
  { rule: 'debuggerInput', pattern: /debugger\.attach\(\s*\{\s*(targetId|extensionId)/, detail: 'debugger attached to a non-tab target' },
];

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(m?[jt]s|html)$/.test(name)) out.push(path);
  }
  return out;
}

function scanManifest(root: string, violations: Violation[]): void {
  const path = join(root, 'manifest.json');
  const add = (rule: RuleId, detail: string) => violations.push({ rule: RULES[rule], where: 'manifest.json', detail });
  if (!existsSync(path)) {
    add('permissions', 'manifest.json is missing');
    return;
  }
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const scripts = (manifest.content_scripts ?? []) as { world?: string; matches?: string[] }[];
  for (const script of scripts) {
    if (script.world === 'MAIN') add('isolatedWorld', 'content script declared in the MAIN world');
    for (const match of script.matches ?? []) if (match !== 'https://flow.google.com/*') add('permissions', `content script matches ${match}`);
  }
  for (const permission of (manifest.permissions ?? []) as string[]) {
    if (/declarativeNetRequest|webRequest|cookies/.test(permission)) add('requestTampering', `permission ${permission}`);
    else if (permission === 'scripting') add('isolatedWorld', 'permission scripting');
    else if (!ALLOWED_PERMISSIONS.has(permission)) add('permissions', `permission ${permission}`);
  }
  for (const host of [...((manifest.host_permissions ?? []) as string[]), ...((manifest.optional_host_permissions ?? []) as string[])]) {
    if (!ALLOWED_HOSTS.has(host)) add('permissions', `host permission ${host}`);
  }
  if ('declarative_net_request' in manifest) add('requestTampering', 'declarative_net_request rules');
  if ('web_accessible_resources' in manifest) add('isolatedWorld', 'web_accessible_resources lets pages load extension files');
  if ('externally_connectable' in manifest) add('permissions', 'externally_connectable');
  if ('optional_permissions' in manifest) add('permissions', 'optional_permissions');
}

function scanSource(file: string, root: string, violations: Violation[]): void {
  const where = relative(root, file);
  const source = readFileSync(file, 'utf8');
  const add = (rule: RuleId, detail: string) => violations.push({ rule: RULES[rule], where, detail });
  const isBundle = where.startsWith('dist');
  for (const { rule, pattern, detail, sourceOnly } of SOURCE_PATTERNS) {
    if (pattern.test(source) && !(sourceOnly && isBundle)) add(rule, detail);
  }
  for (const match of source.matchAll(/['"`]([A-Z][A-Za-z]+\.[a-z]\w*)['"`]/g)) {
    const method = match[1] ?? '';
    if (CDP_DOMAINS.test(method) && !ALLOWED_CDP.has(method)) add('debuggerInput', `CDP method ${method}`);
  }
  if (/\.sendCommand\(/.test(source) && !isBundle && !DEBUGGER_FILE.test(where.replace(/\\/g, '/'))) {
    add('debuggerInput', 'chrome.debugger.sendCommand outside background/cdp-input.ts');
  }
}

/**
 * Check an extension directory: its manifest, its sources under `src/`, and
 * the built bundle under `dist/` when present.
 */
export function scanExtension(root: string): Violation[] {
  const violations: Violation[] = [];
  scanManifest(root, violations);
  if (existsSync(join(root, 'dist', 'manifest.json'))) {
    const built: Violation[] = [];
    scanManifest(join(root, 'dist'), built);
    violations.push(...built.map((v) => ({ ...v, where: 'dist/manifest.json' })));
  }
  for (const file of [...walk(join(root, 'src')), ...walk(join(root, 'dist'))]) scanSource(file, root, violations);
  return violations;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === self) {
  const root = resolve(process.argv[2] ?? join(self, '..', '..'));
  const violations = scanExtension(root);
  if (violations.length) {
    console.error(`FAIL: ${violations.length} constraint violation(s)`);
    for (const v of violations) console.error(`- ${v.where}: ${v.detail} [${v.rule}]`);
    process.exit(1);
  }
  console.log('PASS: the extension respects every constraint the scanner checks');
}
