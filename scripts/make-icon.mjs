import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Design coordinates stay in a 256-unit space shared by every raster size and the SVG favicon. */
export const DESIGN_SIZE = 256;
/** The app icon is kept at 512px so electron-builder can convert it to macOS icns. */
export const ICON_SIZE = 512;
export const TRAY_TEMPLATE_SIZE = 16;
export const TRAY_TEMPLATE_2X_SIZE = 32;

// Brand geometry in the 256-unit design space, shared by the raster icon and the SVG favicon.
const GEOMETRY = Object.freeze({
  radius: 56,
  outerDiamond: 88,
  innerDiamond: 46,
  centerDiamond: 22,
  rimWidth: 2.5,
});

const BACKGROUND_TOP = [31, 42, 78];
const BACKGROUND_BOTTOM = [10, 14, 25];
const MARK_START = [138, 134, 255];
const MARK_END = [79, 216, 232];
const RIM_COLOR = [170, 188, 255];

const clamp01 = value => Math.min(1, Math.max(0, value));
const mix = (a, b, t) => a + (b - a) * t;
const mixColor = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const over = (base, color, alpha) => mixColor(base, color, clamp01(alpha));

/** Signed distance to a rounded rectangle centred on the origin (negative inside). */
function roundedRectDistance(x, y, width, height, radius) {
  const qx = Math.abs(x) - (width / 2 - radius);
  const qy = Math.abs(y) - (height / 2 - radius);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  return outside + Math.min(Math.max(qx, qy), 0) - radius;
}

/**
 * Colour of one sample at 256-unit design coordinates, shared by every output
 * size so the same mark scales cleanly. Returns { rgb, alpha } with straight
 * (non-premultiplied) channels in 0-255.
 */
function sampleDesignPoint(designX, designY) {
  const half = DESIGN_SIZE / 2;
  const px = designX - half;
  const py = designY - half;

  const edge = roundedRectDistance(px, py, DESIGN_SIZE, DESIGN_SIZE, GEOMETRY.radius);
  if (edge > 0) return { rgb: [0, 0, 0], alpha: 0 };

  const bgT = clamp01((designX + designY) / (DESIGN_SIZE * 2));
  let rgb = mixColor(BACKGROUND_TOP, BACKGROUND_BOTTOM, bgT);

  // Soft accent glows give the tile depth without busying the 16px silhouette.
  const glowA = clamp01(1 - Math.hypot(designX - 66, designY - 44) / 150) * 0.2;
  rgb = over(rgb, MARK_START, glowA);
  const glowB = clamp01(1 - Math.hypot(designX - 218, designY - 226) / 128) * 0.12;
  rgb = over(rgb, MARK_END, glowB);

  const rim = edge >= -GEOMETRY.rimWidth ? (1 - Math.abs(edge + GEOMETRY.rimWidth / 2) / (GEOMETRY.rimWidth / 2)) * 0.24 : 0;
  if (rim > 0) rgb = over(rgb, RIM_COLOR, rim);

  // Soft drop shadow under the mark.
  const shadowDistance = Math.abs(px) + Math.abs(py + 6);
  const shadowAlpha = clamp01((112 - shadowDistance) / 20) * 0.34;
  if (shadowAlpha > 0) rgb = over(rgb, [4, 6, 14], shadowAlpha);

  if (isMarkPoint(px, py)) {
    const markT = clamp01((px + py + DESIGN_SIZE) / (DESIGN_SIZE * 2));
    rgb = mixColor(MARK_START, MARK_END, markT);
  }

  return { rgb, alpha: 1 };
}

/** Whether a design-space point falls on the diamond ring or centre used by every icon output. */
function isMarkPoint(px, py) {
  const diamond = Math.abs(px) + Math.abs(py);
  const ring = diamond <= GEOMETRY.outerDiamond && diamond >= GEOMETRY.innerDiamond;
  const core = diamond <= GEOMETRY.centerDiamond;
  return ring || core;
}

function isTemplateMarkPoint(designX, designY) {
  const half = DESIGN_SIZE / 2;
  return isMarkPoint(designX - half, designY - half);
}

function encodePng(size, raw) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderPngFromSamples(size, sampleAt) {
  const supersample = 4;
  const scale = DESIGN_SIZE / size;
  const samples = supersample * supersample;
  const raw = Buffer.alloc((size * 4 + 1) * size);

  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < supersample; sy += 1) {
        for (let sx = 0; sx < supersample; sx += 1) {
          const designX = (x + (sx + 0.5) / supersample) * scale;
          const designY = (y + (sy + 0.5) / supersample) * scale;
          const { rgb, alpha } = sampleAt(designX, designY);
          r += rgb[0] * alpha;
          g += rgb[1] * alpha;
          b += rgb[2] * alpha;
          a += alpha;
        }
      }
      const offset = row + 1 + x * 4;
      if (a > 0) {
        raw[offset] = Math.round(r / a);
        raw[offset + 1] = Math.round(g / a);
        raw[offset + 2] = Math.round(b / a);
        raw[offset + 3] = Math.round((a / samples) * 255);
      }
    }
  }

  return encodePng(size, raw);
}

/** Render the 512x512 RGBA icon with 4x4 supersampling for clean small-size edges. */
export function renderIconPng(size = ICON_SIZE) {
  return renderPngFromSamples(size, sampleDesignPoint);
}

/**
 * Render a macOS menu bar template image: pure black with coverage in alpha so
 * the system tints it for light and dark menu bars.
 */
export function renderTrayTemplatePng(size = TRAY_TEMPLATE_SIZE) {
  return renderPngFromSamples(size, (designX, designY) => ({
    rgb: [0, 0, 0],
    alpha: isTemplateMarkPoint(designX, designY) ? 1 : 0,
  }));
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, crc]);
}

const hex = color => '#' + color.map(value => Math.round(value).toString(16).padStart(2, '0')).join('');

/** Vector favicon mirroring the raster icon so tabs match the tray and desktop shortcut. */
export function renderFaviconSvg() {
  const half = DESIGN_SIZE / 2;
  const outer = GEOMETRY.outerDiamond;
  const inner = GEOMETRY.innerDiamond;
  const core = GEOMETRY.centerDiamond;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" role="img" aria-label="Matt 工作台">',
    '<defs>',
    `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${hex(BACKGROUND_TOP)}"/><stop offset="1" stop-color="${hex(BACKGROUND_BOTTOM)}"/></linearGradient>`,
    `<linearGradient id="mark" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${DESIGN_SIZE}" y2="${DESIGN_SIZE}"><stop offset="0" stop-color="${hex(MARK_START)}"/><stop offset="1" stop-color="${hex(MARK_END)}"/></linearGradient>`,
    '</defs>',
    `<rect width="${DESIGN_SIZE}" height="${DESIGN_SIZE}" rx="${GEOMETRY.radius}" fill="url(#bg)"/>`,
    `<rect x="${GEOMETRY.rimWidth}" y="${GEOMETRY.rimWidth}" width="${DESIGN_SIZE - GEOMETRY.rimWidth * 2}" height="${DESIGN_SIZE - GEOMETRY.rimWidth * 2}" rx="${GEOMETRY.radius - GEOMETRY.rimWidth}" fill="none" stroke="${hex(RIM_COLOR)}" stroke-opacity=".24" stroke-width="${GEOMETRY.rimWidth}"/>`,
    `<path d="M${half} ${half - outer}L${half + outer} ${half}L${half} ${half + outer}L${half - outer} ${half}Z M${half} ${half - inner}L${half + inner} ${half}L${half} ${half + inner}L${half - inner} ${half}Z" fill="url(#mark)" fill-rule="evenodd"/>`,
    `<path d="M${half} ${half - core}L${half + core} ${half}L${half} ${half + core}L${half - core} ${half}Z" fill="url(#mark)"/>`,
    '</svg>',
    '',
  ].join('\n');
}

/** Write the raster app icon, macOS tray templates and vector favicon into their tracked locations. */
function writeIconAssets() {
  const iconTarget = path.join(root, 'build', 'icon.png');
  const trayTemplateTarget = path.join(root, 'build', 'trayTemplate.png');
  const trayTemplate2xTarget = path.join(root, 'build', 'trayTemplate@2x.png');
  const faviconTarget = path.join(root, 'public', 'favicon.svg');
  fs.mkdirSync(path.dirname(iconTarget), { recursive: true });
  fs.mkdirSync(path.dirname(faviconTarget), { recursive: true });
  fs.writeFileSync(iconTarget, renderIconPng());
  fs.writeFileSync(trayTemplateTarget, renderTrayTemplatePng(TRAY_TEMPLATE_SIZE));
  fs.writeFileSync(trayTemplate2xTarget, renderTrayTemplatePng(TRAY_TEMPLATE_2X_SIZE));
  fs.writeFileSync(faviconTarget, renderFaviconSvg(), 'utf8');
  return { iconTarget, trayTemplateTarget, trayTemplate2xTarget, faviconTarget };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { iconTarget, trayTemplateTarget, trayTemplate2xTarget, faviconTarget } = writeIconAssets();
  console.log('icon written: ' + iconTarget);
  console.log('macOS tray template written: ' + trayTemplateTarget);
  console.log('macOS tray template written: ' + trayTemplate2xTarget);
  console.log('favicon written: ' + faviconTarget);
}
