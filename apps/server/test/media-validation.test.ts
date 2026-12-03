import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { imageSizeFromBuffer, readImageInfo } from '../src/media/image-size.js';
import { VideoValidationError, expectedVideoSize, validateVideo } from '../src/media/video-check.js';
import { OutputStoreError, storeDownloadedFile } from '../src/queue/output-store.js';
import { writePng } from './queue-helpers.js';

let dir: string;
let valid: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-media-'));
  valid = join(dir, 'clip.mp4');
  // A tiny real 9:16 clip: 1 second, 360x640, with an audio track.
  execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=360x640:rate=24:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-shortest',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', valid,
  ]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('validateVideo (ffprobe + full decode)', () => {
  it('accepts a valid clip of the expected size and duration', async () => {
    const info = await validateVideo(valid, { width: 360, height: 640, duration_s: 1 });
    expect(info).toMatchObject({ width: 360, height: 640, has_audio: true });
  });

  it('rejects a clip with the wrong size or duration', async () => {
    await expect(validateVideo(valid, { width: 720, height: 1280, duration_s: 1 })).rejects.toThrow(/Expected 720x1280/);
    await expect(validateVideo(valid, { width: 360, height: 640, duration_s: 8 })).rejects.toThrow(/Expected 8s/);
  });

  it('rejects a corrupt file', async () => {
    const corrupt = join(dir, 'corrupt.mp4');
    const bytes = readFileSync(valid);
    // Keep the container header, scramble the media data.
    for (let i = Math.floor(bytes.length / 4); i < bytes.length - 64; i += 7) bytes[i] = (bytes[i] ?? 0) ^ 0xa5;
    writeFileSync(corrupt, bytes);
    await expect(validateVideo(corrupt)).rejects.toBeInstanceOf(VideoValidationError);
    const garbage = join(dir, 'garbage.mp4');
    writeFileSync(garbage, Buffer.from('not a video at all'));
    await expect(validateVideo(garbage)).rejects.toThrow(/ffprobe could not read/);
  });

  it('computes Flow output sizes', () => {
    expect(expectedVideoSize('720p', '9:16')).toEqual({ width: 720, height: 1280 });
    expect(expectedVideoSize('360p', '16:9')).toEqual({ width: 640, height: 360 });
  });
});

describe('image headers', () => {
  it('reads PNG, JPEG and WebP sizes', async () => {
    expect(await readImageInfo(writePng(join(dir, 'a.png'), 768, 1376))).toEqual({ format: 'png', width: 768, height: 1376 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x05, 0x60, 0x03, 0x00, 0x03]);
    expect(imageSizeFromBuffer(jpeg)).toEqual({ format: 'jpeg', width: 768, height: 1376 });
    const webp = Buffer.alloc(30);
    webp.write('RIFF', 0, 'ascii');
    webp.write('WEBPVP8X', 8, 'ascii');
    webp.writeUIntLE(1375, 24, 3);
    webp.writeUIntLE(767, 27, 3);
    expect(imageSizeFromBuffer(webp)).toEqual({ format: 'webp', width: 1376, height: 768 });
    writeFileSync(join(dir, 'b.png'), 'nope');
    await expect(readImageInfo(join(dir, 'b.png'))).rejects.toThrow(/Not a PNG/);
  });
});

describe('storeDownloadedFile', () => {
  it('copies only media files from the allowed download folders', async () => {
    const downloads = join(dir, 'dl');
    const out = join(dir, 'out');
    execFileSync('mkdir', ['-p', downloads]);
    const src = writePng(join(downloads, 'x.png'), 10, 20);
    const stored = await storeDownloadedFile({ sourcePath: src, downloadRoots: [downloads], destinationDir: out, baseName: 'image-1' });
    expect(stored).toBe(join(out, 'image-1.png'));
    // Same content again is fine; different content under the same name is not.
    await expect(storeDownloadedFile({ sourcePath: src, downloadRoots: [downloads], destinationDir: out, baseName: 'image-1' })).resolves.toBe(stored);
    const other = writePng(join(downloads, 'y.png'), 30, 40);
    await expect(storeDownloadedFile({ sourcePath: other, downloadRoots: [downloads], destinationDir: out, baseName: 'image-1' })).rejects.toThrow(/different file/);
    await expect(storeDownloadedFile({ sourcePath: valid, downloadRoots: [downloads], destinationDir: out, baseName: 'v' })).rejects.toThrow(/outside the allowed/);
    await expect(storeDownloadedFile({ sourcePath: 'x.png', downloadRoots: [downloads], destinationDir: out, baseName: 'v' })).rejects.toBeInstanceOf(OutputStoreError);
    writeFileSync(join(downloads, 'run.sh'), 'echo');
    await expect(storeDownloadedFile({ sourcePath: join(downloads, 'run.sh'), downloadRoots: [downloads], destinationDir: out, baseName: 'v' })).rejects.toThrow(/Unexpected download type/);
  });
});
