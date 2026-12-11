// Scans the extension's manifest and code for anything the project rules
// forbid. Run by the extension tests and by its build. Self-contained so Node
// can run it directly: `node tools/constraint-scanner.ts [extension dir]`.
//
// Text patterns run on the code with comments removed; the rest walks the
// TypeScript syntax tree, so that string concatenation, template strings,
// bracket access and aliases cannot hide a forbidden call.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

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

// `alarms` only restarts a stopped service worker so it reconnects to the server; it reads nothing.
const ALLOWED_PERMISSIONS = new Set(['alarms', 'debugger', 'downloads', 'notifications', 'storage']);
const ALLOWED_HOSTS = new Set(['https://flow.google.com/*', 'http://127.0.0.1/*']);
const ALLOWED_CDP = new Set(['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent']);
const CDP_METHOD =
  /^(Accessibility|Animation|Audits|Browser|CSS|CacheStorage|Console|DOM|DOMDebugger|DOMSnapshot|DOMStorage|Debugger|DeviceOrientation|Emulation|Fetch|HeadlessExperimental|HeapProfiler|IO|IndexedDB|Input|Inspector|LayerTree|Log|Media|Memory|Network|Overlay|Page|Performance|Profiler|Runtime|Schema|Security|ServiceWorker|Storage|SystemInfo|Target|Tethering|Tracing|WebAudio|WebAuthn)\.[a-z]\w*$/;
/** The one file allowed to touch chrome.debugger. */
const DEBUGGER_FILE = /(^|\/)src\/background\/cdp-input\.ts$/;
/**
 * The one page-code file that may call `fetch`, for `blob:` URLs of the Flow
 * page only (bytes the page already holds, such as a voice preview): it checks
 * the URL before the call, so no request leaves the browser.
 */
const BLOB_READER_FILE = /(^|\/)src\/content\/blob-reader\.ts$/;
/** Code that runs inside the Flow page: it never talks to the network itself (it asks the background). */
const PAGE_CODE = /(^|\/)src\/(content|flow)\//;
const SOURCE_FILE = /\.(m?[jt]sx?|c[jt]s|html)$/;
/**
 * The toolbar popup page, an extension page that never runs inside Flow. It
 * may load its own bundle with one external script tag; any other script tag,
 * inline code included, is still a violation.
 */
const POPUP_PAGE = /^(src\/popup|dist)\/popup\.html$/;
const POPUP_SCRIPT_TAG = /<script src="popup\.js"><\/script>/;
/** Google hosts the extension must never call from code (Flow is driven through its UI only). */
const GOOGLE_HOST = /google(apis|usercontent)?\.com|labs\.google|aisandbox-pa/i;
const NETWORK_GLOBALS = new Set(['fetch', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'EventSource']);
const HEADER_NAME = /^(referer|referrer|cookie|set-cookie)$/i;
/** Network APIs whose URL the scanner checks at the call site, so they may only be called directly. */
const DIRECT_ONLY = new Set(['fetch', 'XMLHttpRequest']);
/** Names of the global object: a computed member of one could be any global, `fetch` included. */
const GLOBAL_OBJECTS = new Set(['globalThis', 'self', 'window']);
/** Reflect methods that read or call a member by name, which would hide a network call from the call-site check. */
const REFLECT_ACCESS = new Set(['get', 'apply', 'construct', 'getOwnPropertyDescriptor']);

const TEXT_PATTERNS: { rule: RuleId; pattern: RegExp; detail: string; sourceOnly?: boolean }[] = [
  { rule: 'isolatedWorld', pattern: /world\s*:\s*['"`]MAIN['"`]/, detail: 'MAIN world injection' },
  { rule: 'isolatedWorld', pattern: /chrome\.scripting|\bexecuteScript\b|registerContentScripts/, detail: 'script injection API' },
  { rule: 'isolatedWorld', pattern: /createElement\(\s*['"`]script['"`]/i, detail: 'script tag injection' },
  { rule: 'isolatedWorld', pattern: /<script/i, detail: 'script tag in markup' },
  { rule: 'isolatedWorld', pattern: /\binsertAdjacentHTML\b|\bdocument\s*\.\s*write(ln)?\b|\b(inner|outer)HTML\s*\+?=|\bcreateContextualFragment\b/, detail: 'HTML injection sink' },
  { rule: 'isolatedWorld', pattern: /\bwrappedJSObject\b|\bexportFunction\(/, detail: 'page-script access' },
  // Our own code never builds code at run time. (zod's bundled eval probe is harmless: MV3's CSP blocks it.)
  { rule: 'isolatedWorld', pattern: /\beval\(|new Function\(/, detail: 'dynamic code', sourceOnly: true },
  { rule: 'recaptcha', pattern: /recaptcha/i, detail: 'reCAPTCHA reference' },
  { rule: 'recaptcha', pattern: /\bcontent(Window|Document)\b/, detail: 'reading into a frame (reCAPTCHA lives in one)' },
  { rule: 'requestTampering', pattern: /declarativeNetRequest|\bwebRequest\b|chrome\.cookies|\bsetRequestHeader\(/, detail: 'request modification API' },
  { rule: 'requestTampering', pattern: /['"`]?(Referer|Origin|Cookie)['"`]?\s*:\s*['"`]/, detail: 'hand-written request header' },
  { rule: 'flowRpc', pattern: /batchexecute|LabsAiSandbox|\/_\/[A-Z]\w+Ui\/data|\bf\.req\b/i, detail: 'Flow RPC endpoint' },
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
    else if (SOURCE_FILE.test(name)) out.push(path);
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

function scriptKind(file: string): ts.ScriptKind {
  const ext = extname(file).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

const isStringy = (node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)
    ? unwrap(node.expression)
    : node;

/** A property's name when it is written statically (identifier, string or `['literal']`). */
function staticName(name: ts.PropertyName | ts.BindingName | undefined): string | null {
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || isStringy(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name) && isStringy(unwrap(name.expression))) return (unwrap(name.expression) as ts.StringLiteral).text;
  return null;
}

/**
 * The text an expression is known to contain: literals, template strings and
 * `+` concatenations, following local variables. Unknown parts count as empty.
 */
function staticText(node: ts.Expression, scope: Map<string, ts.Expression[]>, depth = 0): string {
  if (depth > 8) return '';
  const expr = unwrap(node);
  if (isStringy(expr)) return expr.text;
  if (ts.isTemplateExpression(expr)) {
    return expr.head.text + expr.templateSpans.map((span) => staticText(span.expression, scope, depth + 1) + span.literal.text).join('');
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return staticText(expr.left, scope, depth + 1) + staticText(expr.right, scope, depth + 1);
  }
  if (ts.isIdentifier(expr)) return (scope.get(expr.text) ?? []).map((init) => staticText(init, scope, depth + 1)).join(' ');
  if (ts.isNewExpression(expr) || ts.isCallExpression(expr)) {
    return (expr.arguments ?? []).map((arg) => staticText(arg, scope, depth + 1)).join(' ');
  }
  return '';
}

/**
 * The exact text of an expression when every part of it is known statically
 * (literals, templates and `+` of those, and variables whose every assignment
 * is such), else null.
 */
function staticKey(node: ts.Expression, scope: Map<string, ts.Expression[]>, depth = 0): string | null {
  if (depth > 8) return null;
  const expr = unwrap(node);
  if (isStringy(expr) || ts.isNumericLiteral(expr)) return expr.text;
  if (ts.isTemplateExpression(expr)) {
    let text = expr.head.text;
    for (const span of expr.templateSpans) {
      const part = staticKey(span.expression, scope, depth + 1);
      if (part === null) return null;
      text += part + span.literal.text;
    }
    return text;
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticKey(expr.left, scope, depth + 1);
    const right = left === null ? null : staticKey(expr.right, scope, depth + 1);
    return left === null || right === null ? null : left + right;
  }
  if (ts.isIdentifier(expr)) {
    // Only a single `const`: a `let` or `var` can be reassigned to anything later.
    const inits = scope.get(expr.text) ?? [];
    const init = inits.length === 1 ? inits[0] : undefined;
    const list = init?.parent.parent;
    if (!init || !list || !ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Const) === 0) return null;
    return staticKey(init, scope, depth + 1);
  }
  return null;
}

/** Is this expression the global object, directly or through a local alias (`const g = globalThis`)? */
function isGlobalObject(node: ts.Expression, scope: Map<string, ts.Expression[]>, depth = 0): boolean {
  const expr = unwrap(node);
  if (!ts.isIdentifier(expr) || depth > 8) return false;
  if (GLOBAL_OBJECTS.has(expr.text) && !scope.has(expr.text)) return true;
  return (scope.get(expr.text) ?? []).some((init) => isGlobalObject(init, scope, depth + 1));
}

function isConcatenation(node: ts.Node): node is ts.TemplateExpression | ts.BinaryExpression {
  return ts.isTemplateExpression(node) || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken);
}

/** Checks that need the syntax tree. */
function scanTree(source: ts.SourceFile, where: string, isBundle: boolean, add: (rule: RuleId, detail: string) => void): void {
  const debuggerFile = DEBUGGER_FILE.test(where);
  const pageCode = PAGE_CODE.test(where);
  const blobReader = BLOB_READER_FILE.test(where);
  const scope = new Map<string, ts.Expression[]>();
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      scope.set(node.name.text, [...(scope.get(node.name.text) ?? []), node.initializer]);
    }
    ts.forEachChild(node, collect);
  };
  collect(source);

  /** Checks on a string the code builds (a literal, or a whole concatenation or template). */
  const checkString = (text: string): void => {
    if (/recaptcha/i.test(text)) add('recaptcha', 'reCAPTCHA reference');
    if (/batchexecute/i.test(text)) add('flowRpc', 'Flow RPC endpoint');
    if (/<script/i.test(text)) add('isolatedWorld', 'script tag in markup');
    if (CDP_METHOD.test(text) && !ALLOWED_CDP.has(text)) add('debuggerInput', `CDP method ${text}`);
    if (HEADER_NAME.test(text) || text === 'Origin') add('requestTampering', `request header name ${text}`);
    if (!debuggerFile && !isBundle && (text === 'debugger' || text === 'sendCommand')) add('debuggerInput', `"${text}" referenced outside background/cdp-input.ts`);
  };

  /** A network call whose URL contains a Google host, however the URL is built. */
  const checkRequest = (api: string, url: ts.Expression | undefined): void => {
    if (url && GOOGLE_HOST.test(staticText(url, scope))) add('flowRpc', `direct ${api} request to a Google host`);
  };

  const visit = (node: ts.Node): void => {
    if (isStringy(node) && !isConcatenation(node.parent)) checkString(node.text);
    if (isConcatenation(node) && !isConcatenation(node.parent)) checkString(staticText(node, scope));

    if (ts.isIdentifier(node)) {
      const name = node.text;
      // chrome.debugger in any spelling (property, bracket, destructuring) lives in cdp-input.ts only.
      if (!debuggerFile && !isBundle && (name === 'debugger' || name === 'sendCommand')) {
        add('debuggerInput', `${name} referenced outside background/cdp-input.ts`);
      }
      // `chrome` is only ever read as chrome.<api>: no aliasing and no computed access that could hide an API.
      if (name === 'chrome' && !isBundle) {
        const parent = node.parent;
        const direct = (ts.isPropertyAccessExpression(parent) && parent.expression === node) || (ts.isQualifiedName(parent) && parent.left === node);
        if (!direct) add('debuggerInput', 'chrome used as a value or with computed access');
      }
      if (HEADER_NAME.test(name) && !ts.isPropertySignature(node.parent) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node && !isAssignedTo(node.parent))) {
        add('requestTampering', `request header ${name}`);
      }
    }

    // Header objects: `headers: { Origin: x }`, `new Headers({ ... })`, `headers.set('Origin', x)`.
    if (ts.isObjectLiteralExpression(node) && isHeaderContext(node)) {
      for (const property of node.properties) {
        const name = staticName(property.name);
        if (name && /^(origin|referer|referrer|cookie)$/i.test(name)) add('requestTampering', `request header ${name}`);
      }
    }
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const name = staticName(node.name);
      if (name === 'world' && !(ts.isPropertyAssignment(node) && isStringy(unwrap(node.initializer)) && (unwrap(node.initializer) as ts.StringLiteral).text === 'ISOLATED')) {
        add('isolatedWorld', 'script injection world other than ISOLATED');
      }
    }

    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      // A computed name is resolved like the alias check below does, so `x['fe' + 'tch'](url)` is checked as fetch.
      const method = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isElementAccessExpression(callee)
          ? staticText(callee.argumentExpression, scope)
          : ts.isIdentifier(callee)
            ? callee.text
            : null;
      if (method === 'sendCommand') {
        const arg = node.arguments[1];
        const literal = arg && isStringy(unwrap(arg)) ? (unwrap(arg) as ts.StringLiteral).text : null;
        if (!literal || !ALLOWED_CDP.has(literal)) add('debuggerInput', 'sendCommand method is not a literal Input.dispatchMouseEvent / Input.dispatchKeyEvent');
      }
      if (method === 'fetch') checkRequest('fetch', node.arguments[0]);
      if (method === 'sendBeacon') checkRequest('sendBeacon', node.arguments[0]);
      if (method === 'open' && node.arguments.length >= 2 && ts.isPropertyAccessExpression(callee)) {
        if (GOOGLE_HOST.test(staticText(node.arguments[1]!, scope))) add('flowRpc', 'direct XMLHttpRequest to a Google host');
      }
      // `Reflect.get(globalThis, 'fetch')(url)` or `Reflect.apply(fetch, …)` reach a network API without a checked call site.
      if (
        !isBundle &&
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(unwrap(callee.expression)) &&
        (unwrap(callee.expression) as ts.Identifier).text === 'Reflect' &&
        REFLECT_ACCESS.has(callee.name.text)
      ) {
        const [target, key] = node.arguments;
        // An argument names an API directly (`fetch`) or holds its name (`'fetch'`, a const built from it).
        const names = node.arguments.flatMap((arg) => (ts.isIdentifier(unwrap(arg)) ? [(unwrap(arg) as ts.Identifier).text, staticText(arg, scope)] : [staticText(arg, scope)]));
        const hidden = names.find((name) => DIRECT_ONLY.has(name));
        if (hidden) add('flowRpc', `${hidden} reached through Reflect.${callee.name.text}`);
        else if ((callee.name.text === 'get' || callee.name.text === 'getOwnPropertyDescriptor') && target && isGlobalObject(target, scope) && (!key || staticKey(key, scope) === null)) {
          add('flowRpc', `Reflect.${callee.name.text} on the global object with a computed name`);
        }
      }
      if ((method === 'set' || method === 'append') && node.arguments[0] && /^(origin|referer|referrer|cookie)$/i.test(staticText(node.arguments[0], scope))) {
        add('requestTampering', `request header ${staticText(node.arguments[0], scope)}`);
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && NETWORK_GLOBALS.has(node.expression.text)) {
      checkRequest(node.expression.text, node.arguments?.[0]);
    }
    // A sendCommand that is not called directly (`const s = api.sendCommand`, `.call`, `.bind`) hides its method.
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'sendCommand' && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
      add('debuggerInput', 'sendCommand used without a direct call');
    }
    // fetch / XMLHttpRequest are only ever called directly (`fetch(url)`, `x.fetch(url)`,
    // `new XMLHttpRequest()`), where the URL is checked. An alias (`const f = fetch`,
    // `globalThis.fetch` as a value, `self['fetch']`, `fetch.call`) would hide the URL.
    if (!isBundle && ts.isIdentifier(node) && DIRECT_ONLY.has(node.text) && !isNameOnly(node) && !isDirectUse(node)) {
      add('flowRpc', `${node.text} aliased or used without a direct call`);
    }
    if (!isBundle && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) {
      const name = ts.isPropertyAccessExpression(node) ? node.name.text : staticText(node.argumentExpression, scope);
      if (DIRECT_ONLY.has(name) && !isDirectUse(node)) add('flowRpc', `${name} aliased or used without a direct call`);
    }
    // A member of the global object whose name is not known statically could be fetch under any spelling.
    if (!isBundle && ts.isElementAccessExpression(node) && isGlobalObject(node.expression, scope) && staticKey(node.argumentExpression, scope) === null) {
      add('flowRpc', 'global object member with a computed name (the scanner cannot tell it is not fetch)');
    }
    // Page code reaches the network only through the background, so no request can carry Flow's cookies.
    // Except a direct `fetch(url)` in the blob reader, which only reads blob: URLs of the page.
    const blobRead = blobReader && ts.isIdentifier(node) && node.text === 'fetch' && ts.isCallExpression(node.parent) && node.parent.expression === node;
    if (pageCode && !isBundle && !blobRead && ts.isIdentifier(node) && NETWORK_GLOBALS.has(node.text)) {
      add('flowRpc', `${node.text} used in code running in the Flow page (ask the background instead)`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** Is this expression called or constructed right where it is written? */
function isDirectUse(node: ts.Expression): boolean {
  let child: ts.Node = node;
  let parent = node.parent;
  while (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) {
    child = parent;
    parent = parent.parent;
  }
  return (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === child;
}

/** An identifier that only names a member or a type query, never reads the global. */
function isNameOnly(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent)) return true;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node; // checked as a member access
  if (
    ts.isPropertyAssignment(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isMethodSignature(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent)
  ) {
    return parent.name === node;
  }
  return false;
}

function isAssignedTo(node: ts.Expression): boolean {
  const parent = node.parent;
  return ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
}

/** Is this object literal a set of request headers (`headers: {…}` or `new Headers({…})`)? */
function isHeaderContext(node: ts.ObjectLiteralExpression): boolean {
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent) && staticName(parent.name)?.toLowerCase() === 'headers') return true;
  return ts.isNewExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === 'Headers';
}

function scanSource(file: string, root: string, violations: Violation[]): void {
  const where = relative(root, file).replace(/\\/g, '/');
  const raw = readFileSync(file, 'utf8');
  const seen = new Set<string>();
  const add = (rule: RuleId, detail: string) => {
    const key = `${rule}\n${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push({ rule: RULES[rule], where, detail });
  };
  const isBundle = where.startsWith('dist/');
  let code = raw;
  if (POPUP_PAGE.test(where)) code = raw.replace(POPUP_SCRIPT_TAG, '');
  if (!file.endsWith('.html')) {
    const source = ts.createSourceFile(file, raw, ts.ScriptTarget.Latest, true, scriptKind(file));
    code = ts.createPrinter({ removeComments: true }).printFile(source);
    scanTree(source, where, isBundle, add);
  }
  for (const { rule, pattern, detail, sourceOnly } of TEXT_PATTERNS) {
    if (pattern.test(code) && !(sourceOnly && isBundle)) add(rule, detail);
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
