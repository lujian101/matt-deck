import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_LOCALE,
  MESSAGES,
  SUPPORTED_LOCALES,
  compareStrings,
  createI18n,
  extractPlaceholders,
  flattenMessages,
  formatDate,
  getLocale,
  normalizeLocale,
  resolveLocale,
  setLocale,
  t,
  toggleLocale,
} from '../public/i18n.mjs';
import { createRouter } from '../routes.mjs';

const publicRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const tempDirs = [];

afterEach(async () => {
  while (tempDirs.length) {
    await fs.rm(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('i18n locale resolution and interpolation', () => {
  it('resolves preferred locale over system locale and defaults non-zh systems to en', () => {
    assert.deepEqual(SUPPORTED_LOCALES, ['en', 'zh-CN']);
    assert.equal(DEFAULT_LOCALE, 'en');

    // Explicit preference wins over system locale.
    assert.equal(resolveLocale({ preferred: 'en', systemLocale: 'zh-CN' }), 'en');
    assert.equal(resolveLocale({ preferred: 'en-US', systemLocale: 'zh-TW' }), 'en');
    assert.equal(resolveLocale({ preferred: 'zh-CN', systemLocale: 'en-US' }), 'zh-CN');
    assert.equal(resolveLocale({ preferred: 'zh-TW', systemLocale: 'ja-JP' }), 'zh-CN');

    // System locale fallback when preference is empty or invalid.
    assert.equal(resolveLocale({ preferred: '', systemLocale: 'zh-CN' }), 'zh-CN');
    assert.equal(resolveLocale({ preferred: 'fr-FR', systemLocale: 'zh-HK' }), 'zh-CN');
    assert.equal(resolveLocale({ preferred: undefined, systemLocale: 'zh' }), 'zh-CN');
    assert.equal(resolveLocale({ preferred: undefined, systemLocale: 'zh_SG' }), 'zh-CN');
    assert.equal(resolveLocale({ preferred: undefined, systemLocale: 'en-US' }), 'en');
    assert.equal(resolveLocale({ preferred: undefined, systemLocale: 'ja-JP' }), 'en');
    assert.equal(resolveLocale({ preferred: undefined, systemLocale: 'fr-FR' }), 'en');
    assert.equal(resolveLocale({ preferred: undefined, systemLocale: '' }), 'en');
    assert.equal(resolveLocale({}), 'en');
    assert.equal(normalizeLocale('zh-Hant'), 'zh-CN');
    assert.equal(normalizeLocale('de-DE'), '');
  });

  it('toggles between zh-CN and en', () => {
    assert.equal(toggleLocale('zh-CN'), 'en');
    assert.equal(toggleLocale('en'), 'zh-CN');
    assert.equal(toggleLocale('fr'), 'zh-CN');
  });

  it('interpolates placeholders and falls back cleanly', () => {
    const prev = getLocale();
    try {
      setLocale('zh-CN');
      assert.equal(t('topbar.languageSwitchTitle', { target: 'English' }), '切换语言：English');
      assert.equal(t('topbar.languageSwitchTitle', { target: 'English' }, 'en'), 'Switch language: English');
      assert.equal(t('topbar.languageSwitchTitle', {}), '切换语言：{target}');
      assert.equal(t('topbar.languageSwitchTitle', { target: null }), '切换语言：');
      assert.equal(t('missing.nonexistent.key'), 'missing.nonexistent.key');

      const scoped = createI18n('en');
      assert.equal(scoped.getLocale(), 'en');
      assert.equal(scoped.t('app.title'), 'Matt Deck');
      scoped.setLocale('zh-CN');
      assert.equal(scoped.t('app.title'), 'Matt 工作台');
    } finally {
      setLocale(prev);
    }
  });

  it('formats dates and sorts strings according to active locale', () => {
    const date = new Date(Date.UTC(2026, 11, 21, 12, 0, 0));
    const zh = formatDate(date, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }, 'zh-CN');
    const en = formatDate(date, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }, 'en');
    assert.match(zh, /2026/);
    assert.match(en, /2026/);
    assert.equal(formatDate('not-a-date', undefined, 'en'), 'not-a-date');
    assert.ok(compareStrings('a', 'b', 'en') < 0);
    assert.ok(compareStrings('item-2', 'item-10', 'en') < 0);
  });
});

describe('bilingual dictionary integrity', () => {
  it('keeps en and zh-CN keys, placeholders, and non-empty strings 100% aligned', () => {
    const enMap = flattenMessages(MESSAGES.en);
    const zhMap = flattenMessages(MESSAGES['zh-CN']);

    const enKeys = [...enMap.keys()].sort();
    const zhKeys = [...zhMap.keys()].sort();
    const missingInZh = enKeys.filter(key => !zhMap.has(key));
    const missingInEn = zhKeys.filter(key => !enMap.has(key));

    assert.deepEqual(missingInZh, [], `Keys missing in zh-CN: ${missingInZh.join(', ')}`);
    assert.deepEqual(missingInEn, [], `Keys missing in en: ${missingInEn.join(', ')}`);
    assert.ok(enKeys.length > 0, 'dictionary must not be empty');

    for (const key of enKeys) {
      const enVal = enMap.get(key);
      const zhVal = zhMap.get(key);
      assert.equal(typeof enVal, 'string', `en.${key} must be a string`);
      assert.equal(typeof zhVal, 'string', `zh-CN.${key} must be a string`);
      assert.ok(enVal.trim().length > 0, `en.${key} must not be empty`);
      assert.ok(zhVal.trim().length > 0, `zh-CN.${key} must not be empty`);
      assert.deepEqual(
        extractPlaceholders(enVal),
        extractPlaceholders(zhVal),
        `Placeholders mismatch for key ${key}`,
      );
    }
  });
});

describe('i18n asset whitelist', () => {
  it('serves /i18n.mjs and locale modules from routes.mjs', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'matt-deck-i18n-')));
    tempDirs.push(root);
    const configPath = path.join(root, 'deck.json');
    await fs.writeFile(configPath, JSON.stringify({ projects: [], handoffs: [] }), 'utf8');
    const route = createRouter({ configPath, appRoot: root, defaultProjectsEnv: '', assetRoot: publicRoot });

    for (const pathname of ['/i18n.mjs', '/locales/en.mjs', '/locales/zh-CN.mjs']) {
      const res = await route({ method: 'GET', pathname });
      assert.equal(res.status, 200, pathname);
      assert.match(res.headers['Content-Type'], /text\/javascript/);
    }
  });

  it('resolves every data-i18n binding in index.html in both locales without leftover placeholders', async () => {
    const html = await fs.readFile(path.join(publicRoot, 'index.html'), 'utf8');
    const keys = [...html.matchAll(/data-i18n(?:-aria|-title)?="([^"]+)"/g)].map(match => match[1]);
    assert.ok(keys.length >= 15, 'static skeleton exposes its translatable chrome');
    for (const locale of SUPPORTED_LOCALES) {
      for (const key of keys) {
        const value = t(key, undefined, locale);
        assert.notEqual(value, key, `${locale} must define ${key}`);
        assert.ok(value.trim().length > 0, `${locale}.${key} must not be empty`);
        assert.ok(!/\{[a-zA-Z0-9_]+\}/.test(value), `${locale}.${key} must not leave unresolved placeholders`);
      }
    }
  });
});
