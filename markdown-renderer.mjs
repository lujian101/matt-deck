import path from 'node:path';
import MarkdownIt from 'markdown-it';
import Token from 'markdown-it/lib/token.mjs';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdownLanguage from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import scss from 'highlight.js/lib/languages/scss';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { fileInside, SAFE_TEXT_EXTENSIONS } from './catalog.mjs';
import { t } from './public/i18n.mjs';

const HIGHLIGHT_LANGUAGES = {
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  dockerfile,
  go,
  ini,
  java,
  javascript,
  json,
  markdown: markdownLanguage,
  python,
  rust,
  scss,
  sql,
  typescript,
  xml,
  yaml,
};

for (const [name, language] of Object.entries(HIGHLIGHT_LANGUAGES)) {
  hljs.registerLanguage(name, language);
}
hljs.registerAliases(['shell', 'console'], { languageName: 'bash' });

const REFERENCE_CACHE_TTL_MS = 15_000;
const REFERENCE_CACHE_MAX = 1000;
const MAX_REFERENCE_LOOKUPS = 40;
const MAX_REFERENCE_LENGTH = 240;
const REFERENCE_CACHE = new Map();

const REFERENCE_EXCLUSIONS = new Set([
  'node.js',
  'vue.js',
  'react.js',
  'next.js',
  'nuxt.js',
  'angular.js',
  'express.js',
  'three.js',
  'd3.js',
  'moment.js',
  'chart.js',
  'and/or',
  'yes/no',
  'on/off',
  'true/false',
]);

// Path candidates: Windows drive paths, UNC paths, POSIX absolute paths,
// relative paths with at least one separator, and bare filenames.
const REFERENCE_PATTERN = /[A-Za-z]:[\\/](?:[A-Za-z0-9_.~@-]+(?:[\\/][A-Za-z0-9_.~@-]+)*)?|\\\\[A-Za-z0-9_.~@-]+(?:\\[A-Za-z0-9_.~@-]+)+|\\[A-Za-z0-9_.~@-]+(?:\\[A-Za-z0-9_.~@-]+)+|\/\/[A-Za-z0-9_.~@-]+(?:\/[A-Za-z0-9_.~@-]+)*|\/[A-Za-z0-9_.~@-]+(?:\/[A-Za-z0-9_.~@-]+)+|(?:(?:\.{1,2}|[A-Za-z0-9_.~@-]+)[\\/])+[A-Za-z0-9_.~@-]+|[A-Za-z0-9_.~@-]+\.[A-Za-z0-9]+/g;
const BOUNDARY_CHAR = /^[A-Za-z0-9_.~@/\\-]$/;
const TRAILING_LINK_PUNCTUATION = /[。，、；：！？…）】》」』〉〕］｝]/u;

function escapeHtml(value) {
  return markdown.utils.escapeHtml(String(value ?? ''));
}

function highlightCode(code, language) {
  if (!language) return escapeHtml(code);
  return hljs.highlight(code, { language, ignoreIllegals: true }).value;
}

const markdown = new MarkdownIt({
  html: false,
  linkify: true,
  highlight(code, langName) {
    const language = langName && hljs.getLanguage(langName.toLowerCase()) ? langName.toLowerCase() : '';
    return language ? highlightCode(code, language) : '';
  },
});

const defaultLink = markdown.renderer.rules.link_open ?? ((tokens, index, options, env, renderer) => renderer.renderToken(tokens, index, options));
markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  // Reference links are already finalized; leave their attributes untouched.
  if (token.attrGet('data-doc') !== null) return defaultLink(tokens, index, options, env, renderer);
  const href = token.attrGet('href');
  if (env.project && href && !/^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) {
    const [file, hash] = href.split('#');
    let decoded;
    try { decoded = decodeURIComponent(file); } catch { decoded = file; }
    if (decoded && /\.md$/i.test(decoded)) {
      const relative = path.posix.normalize(path.posix.join(path.posix.dirname(env.file), String(decoded).replaceAll('\\', '/')));
      token.attrSet('href', '#');
      token.attrSet('data-doc', relative);
      if (hash) token.attrSet('data-anchor', hash);
    } else if (!file && hash) {
      token.attrSet('data-anchor', hash);
    }
  } else if (/^https?:/i.test(href ?? '')) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noreferrer noopener');
  }
  return defaultLink(tokens, index, options, env, renderer);
};

markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);

/**
 * Slug for a heading label under the historical rule; a label that cleans down
 * to nothing (pure symbols) still needs a non-empty id, so it falls back to
 * `section`.
 */
export function headingSlug(label) {
  const slug = String(label ?? '').toLowerCase().trim()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');
  return slug || 'section';
}

/**
 * Assign every heading its final id and collect the h2–h4 outline in one pass
 * before rendering, so `toc` entries and the emitted HTML share the exact same
 * token attributes. Duplicate slugs get `-1`, `-2` suffixes; the counter lives
 * per call — never at module level — so separate and concurrent renders of
 * different documents cannot contaminate each other.
 */
function assignHeadingIds(tokens) {
  const counts = new Map();
  const toc = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== 'heading_open') continue;
    const text = String(tokens[index + 1]?.content ?? '');
    const base = headingSlug(text);
    const seen = counts.get(base) ?? 0;
    const id = seen === 0 ? base : `${base}-${seen}`;
    counts.set(base, seen + 1);
    token.attrSet('id', id);
    const level = Number(token.tag.slice(1));
    if (level >= 2 && level <= 4) toc.push({ level, text, id });
  }
  return toc;
}

markdown.renderer.rules.heading_open = (tokens, index, options, env, renderer) => {
  // Pre-assigned ids from assignHeadingIds win; the fallback keeps ad-hoc
  // renders consistent with the historical slug rule.
  if (tokens[index].attrGet('id') === null) {
    tokens[index].attrSet('id', headingSlug(tokens[index + 1]?.content ?? ''));
  }
  return renderer.renderToken(tokens, index, options);
};

markdown.renderer.rules.fence = (tokens, index, options, env) => {
  const token = tokens[index];
  const info = token.info ? markdown.utils.unescapeAll(token.info).trim() : '';
  const langName = info ? info.split(/\s+/)[0] : '';
  const language = langName && hljs.getLanguage(langName.toLowerCase()) ? langName.toLowerCase() : '';
  const highlighted = language ? highlightCode(token.content, language) : escapeHtml(token.content);
  const langLabel = langName ? escapeHtml(langName) : escapeHtml(t('backend.codePlain', undefined, env.locale));
  const copyLabel = escapeHtml(t('backend.codeCopy', undefined, env.locale));
  const codeClass = langName ? ` class="language-${escapeHtml(langName)}"` : '';
  return '<div class="code-block"><div class="code-block-bar"><span class="code-lang">'
    + langLabel
    + '</span><button type="button" class="code-copy" data-copy-code="true">'
    + copyLabel
    + '</button></div><pre class="hljs"><code'
    + codeClass
    + '>'
    + highlighted
    + '</code></pre></div>\n';
};

export function clearReferenceCache() {
  REFERENCE_CACHE.clear();
}

function purgeExpired(now) {
  for (const [key, entry] of REFERENCE_CACHE) {
    if (entry.expiresAt <= now) REFERENCE_CACHE.delete(key);
  }
}

function readReferenceCache(key, now) {
  purgeExpired(now);
  const entry = REFERENCE_CACHE.get(key);
  return entry ? { hit: true, result: entry.result } : { hit: false };
}

function writeReferenceCache(key, result, now) {
  purgeExpired(now);
  REFERENCE_CACHE.delete(key);
  REFERENCE_CACHE.set(key, { expiresAt: now + REFERENCE_CACHE_TTL_MS, result });
  while (REFERENCE_CACHE.size > REFERENCE_CACHE_MAX) {
    REFERENCE_CACHE.delete(REFERENCE_CACHE.keys().next().value);
  }
}

function splitLineSuffix(raw) {
  const match = /:(\d+)$/.exec(raw);
  if (!match) return { filePart: raw, line: '' };
  return { filePart: raw.slice(0, -match[0].length), line: match[1] };
}

function isAbsoluteReference(filePart) {
  return path.posix.isAbsolute(filePart) || /^[a-zA-Z]:[\\/]/.test(filePart) || filePart.startsWith('//');
}

function supportedExtension(ext) {
  return ext === '.md' || SAFE_TEXT_EXTENSIONS.has(ext);
}

function isBoundaryChar(char) {
  return Boolean(char) && BOUNDARY_CHAR.test(char);
}

// A trailing sentence period (`See routes.mjs.`) belongs to the prose, while a
// period followed by more path characters (`routes.mjs.bak`) does not.
function continuesToken(text, index) {
  const char = text[index] ?? '';
  if (!char) return false;
  if (/^[A-Za-z0-9_~@/\\-]$/.test(char)) return true;
  if (char === '.') return /^[A-Za-z0-9_~@/\\-]$/.test(text[index + 1] ?? '');
  return false;
}

/**
 * Find path and filename candidates in a plain text token. Only high-confidence
 * forms are recognized: paths with a separator, and bare filenames with a
 * supported preview extension. Links inside code or existing links are never
 * passed here.
 */
export function findReferences(text) {
  const source = String(text ?? '');
  const matches = [];
  REFERENCE_PATTERN.lastIndex = 0;
  let match;
  while ((match = REFERENCE_PATTERN.exec(source))) {
    let raw = match[0];
    let start = match.index;
    let end = start + raw.length;

    if (raw.includes('/') || raw.includes('\\')) {
      // A sentence-ending period belongs to the prose, not the path.
      while (raw.length > 1 && raw.endsWith('.') && !raw.endsWith('..')) {
        raw = raw.slice(0, -1);
        end -= 1;
      }
    }

    const suffix = /^:(\d+)/.exec(source.slice(end));
    if (suffix) {
      if (!continuesToken(source, end + suffix[0].length)) {
        raw += suffix[0];
        end += suffix[0].length;
      }
    }

    const before = start > 0 ? source[start - 1] : '';
    if (isBoundaryChar(before) || continuesToken(source, end)) continue;
    if (source.slice(Math.max(0, start - 3), start).endsWith('://')) continue;
    if (raw.length > MAX_REFERENCE_LENGTH) continue;

    const { filePart, line } = splitLineSuffix(raw);
    const hasSeparator = raw.includes('/') || raw.includes('\\');
    const ext = path.posix.extname(filePart).toLowerCase();

    if (!hasSeparator) {
      if (!supportedExtension(ext)) continue;
      const stem = path.posix.basename(filePart).slice(0, -ext.length);
      if (!/[A-Za-z]/.test(stem)) continue;
    }

    if (REFERENCE_EXCLUSIONS.has(filePart.toLowerCase())) continue;

    matches.push({ raw, start, end, filePart, line, ext });
  }
  return matches;
}

function resolveRelativeCandidates(context, filePart) {
  const docDir = path.posix.dirname(String(context.file || '.').replaceAll('\\', '/'));
  const fromDoc = path.posix.normalize(path.posix.join(docDir, filePart));
  const fromRoot = path.posix.normalize(filePart);
  const candidates = [];
  for (const rel of [fromDoc, fromRoot]) {
    if (!rel || rel === '.' || rel.startsWith('..') || path.posix.isAbsolute(rel)) continue;
    if (!supportedExtension(path.posix.extname(rel).toLowerCase())) continue;
    if (!candidates.includes(rel)) candidates.push(rel);
  }
  return candidates;
}

async function lookupCandidates(context, candidates, lookup) {
  for (const rel of candidates) {
    try {
      const options = { allowText: true };
      if (Array.isArray(context.allowedLinks) && context.allowedLinks.length) options.allowedLinks = context.allowedLinks;
      await lookup(context.root, rel, options);
      return { rel, isMarkdown: /\.md$/i.test(rel) };
    } catch {
      // Any failure (missing, sensitive, unsupported, outside, oversized) means "not previewable".
    }
  }
  return null;
}

function stripHrefPunctuation(href, suffix) {
  let result = href;
  let rest = suffix;
  while (rest) {
    const char = rest.slice(-1);
    rest = rest.slice(0, -1);
    const encoded = encodeURIComponent(char);
    for (const candidate of [encoded, encoded.toLowerCase(), encodeURI(char), char]) {
      if (result.endsWith(candidate)) {
        result = result.slice(0, -candidate.length);
        break;
      }
    }
  }
  return result;
}

/**
 * Linkify can treat bare filenames whose extension is a TLD (`README.md`,
 * `main.rs`, `run.sh`) as `http://…` links, and can swallow trailing CJK
 * punctuation into the URL. Fold those back before reference detection.
 */
function normalizeLinkifyTokens(tokens) {
  for (const token of tokens) {
    if (token.type !== 'inline' || !Array.isArray(token.children)) continue;
    const children = token.children;
    const next = [];
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child.type !== 'link_open' || child.markup !== 'linkify' || child.info !== 'auto') {
        next.push(child);
        continue;
      }
      let j = i + 1;
      while (j < children.length && children[j].type !== 'link_close') j += 1;
      if (j >= children.length) { next.push(child); continue; }
      const inner = children.slice(i + 1, j);
      if (!inner.length || !inner.every(part => part.type === 'text')) {
        for (let k = i; k <= j; k += 1) next.push(children[k]);
        i = j;
        continue;
      }
      const text = inner.map(part => part.content).join('');
      const punctIndex = text.search(TRAILING_LINK_PUNCTUATION);
      const suffix = punctIndex >= 0 ? text.slice(punctIndex) : '';
      const coreText = punctIndex >= 0 ? text.slice(0, punctIndex) : text;
      const refs = findReferences(coreText);
      const isBareReference = refs.length === 1
        && refs[0].start === 0
        && refs[0].end === coreText.length
        && refs[0].raw === coreText
        && !coreText.includes('/')
        && !coreText.includes('\\');
      if (isBareReference) {
        const textToken = new Token('text', '', 0);
        textToken.content = text;
        next.push(textToken);
        i = j;
        continue;
      }
      if (suffix) {
        const href = child.attrGet('href') ?? '';
        child.attrSet('href', stripHrefPunctuation(href, suffix));
        const coreToken = new Token('text', '', 0);
        coreToken.content = coreText;
        const suffixToken = new Token('text', '', 0);
        suffixToken.content = suffix;
        next.push(child, coreToken, children[j], suffixToken);
      } else {
        next.push(child);
        for (const part of inner) next.push(part);
        next.push(children[j]);
      }
      i = j;
    }
    token.children = next;
  }
}

function collectTextCandidates(tokens) {
  const candidates = new Set();
  let inHeading = false;
  for (const token of tokens) {
    if (token.type === 'heading_open') { inHeading = true; continue; }
    if (token.type === 'heading_close') { inHeading = false; continue; }
    if (token.type !== 'inline' || inHeading || !Array.isArray(token.children)) continue;
    let linkDepth = 0;
    for (const child of token.children) {
      if (child.type === 'link_open') { linkDepth += 1; continue; }
      if (child.type === 'link_close') { linkDepth = Math.max(0, linkDepth - 1); continue; }
      if (child.type !== 'text' || linkDepth > 0) continue;
      for (const ref of findReferences(child.content)) candidates.add(ref.raw);
    }
  }
  return [...candidates];
}

async function prepareReferences(tokens, env, { lookup = fileInside, now = () => Date.now() } = {}) {
  const refLinks = new Map();
  env.refLinks = refLinks;
  const raws = collectTextCandidates(tokens);
  if (!raws.length) return;

  const context = { root: env.root, file: env.file, project: env.project, allowedLinks: env.allowedLinks };
  const canLookup = typeof context.root === 'string' && context.root.trim() !== ''
    && typeof context.project === 'string' && context.project.trim() !== ''
    && context.project !== 'handoff';

  if (!canLookup) {
    for (const raw of raws) refLinks.set(raw, null);
    return;
  }

  const pending = [];
  const resolvedLookups = new Map();
  let lookups = 0;
  for (const raw of raws) {
    const { filePart } = splitLineSuffix(raw);
    const normalizedFilePart = filePart.replaceAll('\\', '/').trim().replace(/^['"`]+|['"`]+$/g, '');
    if (!normalizedFilePart || isAbsoluteReference(normalizedFilePart)) {
      refLinks.set(raw, null);
      continue;
    }
    const cacheKey = `${context.root}\u0000${context.file}\u0000${raw}`;
    const cached = readReferenceCache(cacheKey, now());
    if (cached.hit) {
      refLinks.set(raw, cached.result);
      continue;
    }
    const candidates = resolveRelativeCandidates(context, normalizedFilePart);
    if (!candidates.length) {
      refLinks.set(raw, null);
      writeReferenceCache(cacheKey, null, now());
      continue;
    }
    const lookupKey = candidates.join('\u0000');
    if (resolvedLookups.has(lookupKey)) {
      pending.push(resolvedLookups.get(lookupKey).then(result => {
        refLinks.set(raw, result);
        writeReferenceCache(cacheKey, result, now());
      }));
      continue;
    }
    if (lookups >= MAX_REFERENCE_LOOKUPS) {
      refLinks.set(raw, null);
      continue;
    }
    lookups += 1;
    const resolution = lookupCandidates(context, candidates, lookup);
    resolvedLookups.set(lookupKey, resolution);
    pending.push(resolution.then(result => {
      refLinks.set(raw, result);
      writeReferenceCache(cacheKey, result, now());
    }));
  }
  await Promise.all(pending);
}

function rewriteReferenceTokens(tokens, env) {
  const refLinks = env.refLinks;
  if (!refLinks?.size) return;
  let inHeading = false;
  for (const token of tokens) {
    if (token.type === 'heading_open') { inHeading = true; continue; }
    if (token.type === 'heading_close') { inHeading = false; continue; }
    if (token.type !== 'inline' || inHeading || !Array.isArray(token.children)) continue;
    const next = [];
    let linkDepth = 0;
    for (const child of token.children) {
      if (child.type === 'link_open') { linkDepth += 1; next.push(child); continue; }
      if (child.type === 'link_close') { linkDepth = Math.max(0, linkDepth - 1); next.push(child); continue; }
      if (child.type !== 'text' || linkDepth > 0) { next.push(child); continue; }
      const refs = findReferences(child.content);
      if (!refs.length) { next.push(child); continue; }
      let cursor = 0;
      for (const ref of refs) {
        if (ref.start > cursor) {
          const text = new Token('text', '', 0);
          text.content = child.content.slice(cursor, ref.start);
          next.push(text);
        }
        const result = refLinks.get(ref.raw);
        if (result) {
          const open = new Token('link_open', 'a', 1);
          open.attrSet('href', '#');
          open.attrSet('data-doc', result.rel);
          open.attrSet('data-project', env.project);
          open.attrSet('class', result.isMarkdown ? 'ref-link ref-doc' : 'ref-link ref-code');
          open.attrSet('title', ref.line ? `${result.rel}:${ref.line}` : result.rel);
          const text = new Token('text', '', 0);
          text.content = ref.raw;
          const close = new Token('link_close', 'a', -1);
          next.push(open, text, close);
        } else {
          const chip = new Token('code_inline', 'code', 0);
          chip.content = ref.raw;
          chip.attrJoin('class', 'path-chip');
          next.push(chip);
        }
        cursor = ref.end;
      }
      if (cursor < child.content.length) {
        const tail = new Token('text', '', 0);
        tail.content = child.content.slice(cursor);
        next.push(tail);
      }
    }
    token.children = next;
  }
}

/**
 * Render Markdown using the shared highlight/link/reference pipeline.
 * `context` is `{ project, file, root?, allowedLinks? }`; the returned `toc`
 * lists the h2–h4 headings with their final ids, guaranteed to match the ids
 * rendered into `html`.
 */
export async function renderMarkdown(content, context = {}, locale, options = {}) {
  const env = {
    project: context.project ?? null,
    file: context.file ?? '',
    root: context.root ?? null,
    allowedLinks: context.allowedLinks ?? null,
    locale,
    refLinks: new Map(),
  };
  const tokens = markdown.parse(String(content ?? ''), env);
  normalizeLinkifyTokens(tokens);
  await prepareReferences(tokens, env, options);
  rewriteReferenceTokens(tokens, env);
  const toc = assignHeadingIds(tokens);
  const html = markdown.renderer.render(tokens, markdown.options, env).replace(
    /<li>\[([ xX])\] /g,
    (_, flag) => flag === ' '
      ? '<li><span class="checkbox" aria-label="' + t('backend.errors.unchecked', undefined, locale) + '">□</span> '
      : '<li><span class="checkbox checked" aria-label="' + t('backend.errors.checked', undefined, locale) + '">✓</span> ',
  );
  return { html, toc };
}

export function renderPlainText(content) {
  return '<pre class="plain-text"><code>' + escapeHtml(content) + '</code></pre>';
}

/**
 * Render a JSON document view. Valid JSON is pretty-printed and highlighted
 * with the registered `json` language; malformed JSON keeps the original text
 * (still highlighted) so nothing hides a broken file. The shared `.code-block`
 * shell reuses the fenced-code markup (language label + copy button) and its
 * existing styles, including the copy handler wired to `data-copy-code`.
 */
export function renderJsonDocument(content, locale) {
  const text = String(content ?? '').replace(/^\uFEFF/, '');
  let pretty = null;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    pretty = null;
  }
  const langLabel = escapeHtml('JSON');
  const copyLabel = escapeHtml(t('backend.codeCopy', undefined, locale));
  return '<div class="code-block"><div class="code-block-bar"><span class="code-lang">'
    + langLabel
    + '</span><button type="button" class="code-copy" data-copy-code="true">'
    + copyLabel
    + '</button></div><pre class="hljs"><code class="language-json">'
    + highlightCode(pretty ?? text, 'json')
    + '</code></pre></div>\n';
}
