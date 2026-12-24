import { en } from './locales/en.mjs';
import { zhCN } from './locales/zh-CN.mjs';

export const SUPPORTED_LOCALES = ['en', 'zh-CN'];
export const DEFAULT_LOCALE = 'en';
export const LOCALE_STORAGE_KEY = 'matt-locale';

export const MESSAGES = Object.freeze({
  en,
  'zh-CN': zhCN,
});

/**
 * Normalize a BCP-47 language tag to a supported locale code, or '' if unsupported.
 */
export function normalizeLocale(raw) {
  const value = String(raw ?? '').trim().toLowerCase().replace(/_/g, '-');
  if (!value) return '';
  if (value === 'zh' || value.startsWith('zh-')) return 'zh-CN';
  if (value === 'en' || value.startsWith('en-')) return 'en';
  return '';
}

/**
 * Resolve active locale: explicit user preference > system locale (`zh*` -> `zh-CN`) > `en`.
 */
export function resolveLocale({ preferred, systemLocale } = {}) {
  const explicit = normalizeLocale(preferred);
  if (explicit) return explicit;
  const detected = String(systemLocale ?? '').trim().toLowerCase().replace(/_/g, '-');
  if (detected === 'zh' || detected.startsWith('zh-')) return 'zh-CN';
  return DEFAULT_LOCALE;
}

/**
 * Read the runtime's preferred language safely in both browsers and Node.js.
 */
export function detectSystemLocale() {
  try {
    const nav = globalThis.navigator;
    if (nav) {
      if (Array.isArray(nav.languages) && nav.languages.length) {
        const first = String(nav.languages[0] ?? '').trim();
        if (first) return first;
      }
      if (typeof nav.language === 'string' && nav.language.trim()) return nav.language.trim();
    }
  } catch {}
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function toggleLocale(current) {
  return normalizeLocale(current) === 'zh-CN' ? 'en' : 'zh-CN';
}

/**
 * Flatten a nested dictionary object into dot-delimited keys mapped to string values.
 */
export function flattenMessages(tree, prefix = '', out = new Map()) {
  if (!tree || typeof tree !== 'object' || Array.isArray(tree)) return out;
  for (const [key, value] of Object.entries(tree)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattenMessages(value, fullKey, out);
    } else {
      out.set(fullKey, value);
    }
  }
  return out;
}

/**
 * Extract sorted unique `{name}` interpolation placeholders from a message string.
 */
export function extractPlaceholders(text) {
  const names = new Set();
  const str = String(text ?? '');
  for (const match of str.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
    names.add(match[1]);
  }
  return [...names].sort();
}

const FLATTENED = Object.freeze({
  en: flattenMessages(en),
  'zh-CN': flattenMessages(zhCN),
});

let activeLocale = resolveLocale({ systemLocale: detectSystemLocale() });

export function getLocale() {
  return activeLocale;
}

export function setLocale(locale) {
  activeLocale = resolveLocale({ preferred: locale });
  return activeLocale;
}

function interpolate(template, params) {
  if (!params || typeof params !== 'object') return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
    const value = params[name];
    return value === null || value === undefined ? '' : String(value);
  });
}

function lookup(locale, key) {
  const table = FLATTENED[locale];
  if (table && table.has(key)) return table.get(key);
  return undefined;
}

/**
 * Translate a dot-delimited key using the given or active locale, falling back to `en` then raw key.
 */
export function t(key, params = undefined, locale = activeLocale) {
  const resolved = normalizeLocale(locale) || activeLocale || DEFAULT_LOCALE;
  const raw = lookup(resolved, key) ?? lookup(DEFAULT_LOCALE, key);
  if (typeof raw !== 'string') return String(key);
  return interpolate(raw, params);
}

export function formatDate(value, options = { year: 'numeric', month: '2-digit', day: '2-digit' }, locale = activeLocale) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value ?? '');
  const resolved = normalizeLocale(locale) || activeLocale || DEFAULT_LOCALE;
  return new Intl.DateTimeFormat(resolved, options).format(date);
}

export function formatDateTime(value, options = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }, locale = activeLocale) {
  return formatDate(value, options, locale);
}

export function compareStrings(a, b, locale = activeLocale) {
  const resolved = normalizeLocale(locale) || activeLocale || DEFAULT_LOCALE;
  return String(a ?? '').localeCompare(String(b ?? ''), resolved, { numeric: true });
}

export function createI18n(initialLocale) {
  let current = resolveLocale({ preferred: initialLocale, systemLocale: detectSystemLocale() });
  return {
    getLocale: () => current,
    setLocale: next => {
      current = resolveLocale({ preferred: next });
      return current;
    },
    t: (key, params) => t(key, params, current),
    formatDate: (value, options) => formatDate(value, options, current),
    formatDateTime: (value, options) => formatDateTime(value, options, current),
    compareStrings: (a, b) => compareStrings(a, b, current),
  };
}
