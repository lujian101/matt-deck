import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import { ICON_SIZE, renderFaviconSvg, renderIconPng, renderTrayTemplatePng, TRAY_TEMPLATE_2X_SIZE, TRAY_TEMPLATE_SIZE } from '../scripts/make-icon.mjs';

function decodeRgbaPng(png) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const chunks = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT') chunks.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const stride = width * 4 + 1;
  return { width, height, pixel: (x, y) => { const i = y * stride + 1 + x * 4; return [raw[i], raw[i + 1], raw[i + 2], raw[i + 3]]; } };
}

test('make-icon renders a detailed 512px RGBA icon and a matching vector favicon', async () => {
  const png = renderIconPng();
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature');
  assert.equal(ICON_SIZE, 512, 'macOS icns conversion requires at least 512px');
  assert.equal(png.readUInt32BE(16), ICON_SIZE, 'icon width');
  assert.equal(png.readUInt32BE(20), ICON_SIZE, 'icon height');
  assert.equal(png[24], 8, '8-bit depth');
  assert.equal(png[25], 6, 'RGBA colour type');
  assert.ok(png.length > 5000, 'the gradient icon carries real pixel detail rather than the old flat glyph');

  const small = renderIconPng(16);
  assert.equal(small.readUInt32BE(16), 16);
  assert.equal(small.readUInt32BE(20), 16);

  const svg = renderFaviconSvg();
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 256 256"/);
  assert.match(svg, /<linearGradient id="bg"/);
  assert.match(svg, /<linearGradient id="mark"/);
  assert.match(svg, /fill-rule="evenodd"/, 'the hollow diamond ring survives in the favicon');
  assert.ok(!svg.includes('href='), 'the favicon stays self-contained without external links');

  const trackedSvg = await fs.readFile(new URL('../public/favicon.svg', import.meta.url), 'utf8');
  assert.equal(trackedSvg.replace(/\r\n?/g, '\n'), svg, 'the tracked favicon matches the generator output');
  const trackedPng = await fs.readFile(new URL('../build/icon.png', import.meta.url));
  assert.equal(trackedPng.readUInt32BE(16), ICON_SIZE, 'the tracked app icon was regenerated at 512px');
  assert.equal(trackedPng.readUInt32BE(20), ICON_SIZE);
  assert.ok(trackedPng.length > 5000);
});

test('make-icon renders monochrome macOS tray template icons at 1x and 2x', async () => {
  for (const [size, name] of [[TRAY_TEMPLATE_SIZE, 'trayTemplate.png'], [TRAY_TEMPLATE_2X_SIZE, 'trayTemplate@2x.png']]) {
    const png = renderTrayTemplatePng(size);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${name} PNG signature`);
    assert.equal(png.readUInt32BE(16), size, `${name} width`);
    assert.equal(png.readUInt32BE(20), size, `${name} height`);
    assert.equal(png[24], 8);
    assert.equal(png[25], 6, 'RGBA colour type');

    const { width, height, pixel } = decodeRgbaPng(png);
    assert.equal(width, size);
    assert.equal(height, size);
    assert.deepEqual(pixel(0, 0).slice(3), [0], 'the rounded corner stays transparent');
    const center = pixel(Math.floor(size / 2), Math.floor(size / 2));
    assert.ok(center[3] > 128, 'the diamond centre carries solid coverage');
    let maxAlpha = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const [r, g, b, a] = pixel(x, y);
        maxAlpha = Math.max(maxAlpha, a);
        assert.deepEqual([r, g, b], [0, 0, 0], 'template images must stay pure black with alpha only');
      }
    }
    assert.ok(maxAlpha >= 200, 'the mark has opaque pixels, not just a faint ghost');

    const tracked = await fs.readFile(new URL(`../build/${name}`, import.meta.url));
    assert.deepEqual(tracked, png, `the tracked ${name} matches the generator output`);
  }
});
