// Builds the MV3 extension into dist/: background service worker, content
// script and toolbar popup as self-contained IIFE bundles (content scripts
// cannot be ES modules), the popup page, the manifest, and generated icons. Then runs the constraint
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
  ['popup', 'src/popup/main.ts'],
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
const bundles = ['background.js', 'content.js', 'popup.js'].map((file) => join(outDir, file));
const buildId = createHash('sha256')
  .update(bundles.map((file) => readFileSync(file, 'utf8')).join('\0'))
  .update(readFileSync(join(root, 'manifest.json')))
  .digest('hex')
  .slice(0, 12);
for (const file of bundles) writeFileSync(file, readFileSync(file, 'utf8').replaceAll(BUILD_PLACEHOLDER, buildId));

copyFileSync(join(root, 'manifest.json'), join(outDir, 'manifest.json'));
for (const file of ['popup.html', 'popup.css']) copyFileSync(join(root, 'src', 'popup', file), join(outDir, file));

/** An RGBA PNG of `size` pixels whose colour at (x, y) is `pixel(x, y)` as [r, g, b, a]. */
function png(size, pixel) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y += 1) {
    const row = y * (1 + size * 4);
    for (let x = 0; x < size; x += 1) raw.set(pixel(x, y), row + 1 + x * 4);
  }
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

/**
 * The Scenewright mark: a white play triangle on a rounded square with a
 * blue-to-violet gradient. Drawn with 4x4 supersampling so edges stay smooth
 * at 16 px.
 */
function markIcon(size) {
  const FROM = [59, 130, 246];
  const TO = [109, 74, 255];
  const RADIUS = 0.23;
  // Play triangle, nudged right so it looks centred.
  const [ax, ay, bx, by, cx, cy] = [0.385, 0.27, 0.385, 0.73, 0.775, 0.5];
  const inSquare = (u, v) => {
    const dx = Math.max(Math.abs(u - 0.5) - (0.5 - RADIUS), 0);
    const dy = Math.max(Math.abs(v - 0.5) - (0.5 - RADIUS), 0);
    return dx * dx + dy * dy <= RADIUS * RADIUS;
  };
  const side = (px, py, qx, qy, u, v) => (qx - px) * (v - py) - (qy - py) * (u - px);
  const inTriangle = (u, v) => {
    const s1 = side(ax, ay, bx, by, u, v);
    const s2 = side(bx, by, cx, cy, u, v);
    const s3 = side(cx, cy, ax, ay, u, v);
    return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
  };
  const N = 4;
  return png(size, (x, y) => {
    let cover = 0;
    let white = 0;
    for (let i = 0; i < N; i += 1) {
      for (let j = 0; j < N; j += 1) {
        const u = (x + (i + 0.5) / N) / size;
        const v = (y + (j + 0.5) / N) / size;
        if (!inSquare(u, v)) continue;
        cover += 1;
        if (inTriangle(u, v)) white += 1;
      }
    }
    if (!cover) return [0, 0, 0, 0];
    const t = Math.min(1, Math.max(0, (x + y) / (2 * (size - 1))));
    const w = white / cover;
    const rgb = FROM.map((from, k) => Math.round((from + (TO[k] - from) * t) * (1 - w) + 255 * w));
    return [...rgb, Math.round((255 * cover) / (N * N))];
  });
}
for (const size of [16, 32, 48, 128]) writeFileSync(join(outDir, `icon-${size}.png`), markIcon(size));

const violations = scanExtension(root);
if (violations.length) {
  for (const v of violations) console.error(`- ${v.where}: ${v.detail} [${v.rule}]`);
  throw new Error(`${violations.length} constraint violation(s); see above`);
}
// Written last, after the scan: the server offers a build only once it is complete.
writeFileSync(join(outDir, 'build-id.txt'), `${buildId}\n`);
console.log('extension built to dist/ and passed the constraint scan');
