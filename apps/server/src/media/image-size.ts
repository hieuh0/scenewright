import { open } from 'node:fs/promises';

export interface ImageInfo {
  format: 'png' | 'jpeg' | 'webp';
  width: number;
  height: number;
}

function pngSize(buf: Buffer): ImageInfo | null {
  const signature = '89504e470d0a1a0a';
  if (buf.length < 24 || buf.subarray(0, 8).toString('hex') !== signature) return null;
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  return { format: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function jpegSize(buf: Buffer): ImageInfo | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) return null;
    const marker = buf[offset + 1] ?? 0;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xff) {
      offset += marker === 0xff ? 1 : 2;
      continue;
    }
    const length = buf.readUInt16BE(offset + 2);
    // Start-of-frame markers carry the size; C4 (DHT), C8 (JPG) and CC (DAC) do not.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { format: 'jpeg', height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

function webpSize(buf: Buffer): ImageInfo | null {
  if (buf.length < 30 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    return { format: 'webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return { format: 'webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    return { format: 'webp', width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  return null;
}

/** Parse the pixel size from an image header (PNG, JPEG or WebP). */
export function imageSizeFromBuffer(buf: Buffer): ImageInfo | null {
  return pngSize(buf) ?? jpegSize(buf) ?? webpSize(buf);
}

/** Read an image file's format and size; throws when it is not a supported image. */
export async function readImageInfo(path: string): Promise<ImageInfo> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    // JPEG frames can sit behind large EXIF blocks; read up to 1 MiB of header.
    const buf = Buffer.alloc(Math.min(size, 1024 * 1024));
    await handle.read(buf, 0, buf.length, 0);
    const info = imageSizeFromBuffer(buf);
    if (!info || info.width <= 0 || info.height <= 0) throw new Error(`Not a PNG, JPEG or WebP image: ${path}`);
    return info;
  } finally {
    await handle.close();
  }
}
