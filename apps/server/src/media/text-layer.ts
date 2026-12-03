import sharp from 'sharp';

/**
 * Text is rendered to transparent PNG layers with sharp (SVG through librsvg
 * and fontconfig), then composited by ffmpeg's `overlay` filter. ffmpeg's own
 * `drawtext` and `subtitles` filters need libfreetype/libass, which common
 * builds (Homebrew ffmpeg 8+) omit, so they are not relied on.
 */
export type TextAnchor = 'start' | 'middle' | 'end';

export interface TextLine {
  text: string;
  x: number;
  /** Baseline position. */
  y: number;
  anchor: TextAnchor;
  fontSize: number;
  fill: string;
  stroke?: string;
  strokeWidth?: number;
  bold?: boolean;
  /** Soft drop shadow offset in pixels. */
  shadow?: number;
}

const FONT_STACK = 'Arial, Helvetica, Liberation Sans, DejaVu Sans, sans-serif';
const COLOR = /^#[0-9a-fA-F]{6}$/;

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function checkColor(color: string): string {
  if (!COLOR.test(color)) throw new Error(`Invalid colour ${color}; use #RRGGBB`);
  return color;
}

function lineSvg(line: TextLine): string {
  const common = [
    `x="${Math.round(line.x)}"`,
    `y="${Math.round(line.y)}"`,
    `text-anchor="${line.anchor}"`,
    `font-family="${FONT_STACK}"`,
    `font-size="${Math.max(1, Math.round(line.fontSize))}"`,
    `font-weight="${line.bold === false ? 'normal' : 'bold'}"`,
  ].join(' ');
  const text = escapeXml(line.text);
  const parts: string[] = [];
  if (line.shadow) {
    const d = Math.round(line.shadow);
    parts.push(
      `<text ${common} transform="translate(${d} ${d})" fill="#000000" fill-opacity="0.6">${text}</text>`,
    );
  }
  const stroke = line.stroke
    ? ` stroke="${checkColor(line.stroke)}" stroke-width="${line.strokeWidth ?? 2}" stroke-linejoin="round" paint-order="stroke"`
    : '';
  parts.push(`<text ${common} fill="${checkColor(line.fill)}"${stroke}>${text}</text>`);
  return parts.join('');
}

/** SVG markup for a full-frame transparent layer holding the given lines. */
export function textLayerSvg(width: number, height: number, lines: readonly TextLine[]): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${lines.map(lineSvg).join('')}</svg>`;
}

/** Render a full-frame transparent PNG with the given lines. */
export async function renderTextLayer(
  width: number,
  height: number,
  lines: readonly TextLine[],
  outputPath: string,
): Promise<void> {
  await sharp(Buffer.from(textLayerSvg(width, height, lines)))
    .resize(width, height)
    .png()
    .toFile(outputPath);
}
