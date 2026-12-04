// Builds the MV3 extension into dist/: background service worker and content
// script as self-contained IIFE bundles (content scripts cannot be ES
// modules), the manifest, and a generated icon. Then runs the constraint
// scanner on the result and fails the build on any violation.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { build } from 'vite';
import { scanExtension } from '../tools/constraint-scanner.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'dist');
const BUILD_PLACEHOLDER = 'scenewright-build-placeholder';
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

for (const [name, entry] of [
  ['background', 'src/background/main.ts'],
  ['content', 'src/content/main.ts'],
]) {
  await build({
    configFile: false,
    root,
    logLevel: 'warn',
    build: {
      outDir,
      emptyOutDir: false,
      target: 'chrome120',
      minify: false,
      sourcemap: false,
      lib: { entry: join(root, entry), formats: ['iife'], name: `scenewright_${name}`, fileName: () => `${name}.js` },
    },
    define: { __SCENEWRIGHT_BUILD__: JSON.stringify(BUILD_PLACEHOLDER) },
  });
}

// The build id is a hash of what Chrome will load; the server compares it with
// the id a connected extension reports and asks an older one to reload itself.
const bundles = ['background.js', 'content.js'].map((file) => join(outDir, file));
const buildId = createHash('sha256')
  .update(bundles.map((file) => readFileSync(file, 'utf8')).join('\0'))
  .update(readFileSync(join(root, 'manifest.json')))
  .digest('hex')
  .slice(0, 12);
for (const file of bundles) writeFileSync(file, readFileSync(file, 'utf8').replaceAll(BUILD_PLACEHOLDER, buildId));

copyFileSync(join(root, 'manifest.json'), join(outDir, 'manifest.json'));

/** A plain 128x128 PNG icon (used by the pause notification). */
function icon(size, [r, g, b]) {
  const row = Buffer.alloc(1 + size * 4);
  for (let x = 0; x < size; x += 1) row.set([r, g, b, 255], 1 + x * 4);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function crc32(buf) {
  let crc = ~0;
  for (const byte of buf) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}
writeFileSync(join(outDir, 'icon-128.png'), icon(128, [26, 115, 232]));

const violations = scanExtension(root);
if (violations.length) {
  for (const v of violations) console.error(`- ${v.where}: ${v.detail} [${v.rule}]`);
  throw new Error(`${violations.length} constraint violation(s); see above`);
}
// Written last, after the scan: the server offers a build only once it is complete.
writeFileSync(join(outDir, 'build-id.txt'), `${buildId}\n`);
console.log('extension built to dist/ and passed the constraint scan');
