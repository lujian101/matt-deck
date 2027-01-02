import { classifyGitHubHttpError, formatGitHubHttpError } from './skills-upstream.mjs';
import { renderMarkdown } from './markdown-renderer.mjs';
import { getLocale, normalizeLocale, t } from './public/i18n.mjs';

export const APP_UPDATE_REPO = 'lujian101/matt-deck';
export const APP_RELEASES_API_URL = `https://api.github.com/repos/${APP_UPDATE_REPO}/releases/latest`;
export const APP_RELEASES_PAGE_URL = `https://github.com/${APP_UPDATE_REPO}/releases`;
export const APP_RELEASES_LATEST_PAGE_URL = `${APP_RELEASES_PAGE_URL}/latest`;

export const ALLOWED_GITHUB_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const SHA256_LINE_PATTERN = /^([0-9a-fA-F]{64})\s+\*?([^\r\n]+)$/;
const HEADING_PATTERN = /^(#{1,6})\s+(.*)$/;
const SHA_HEADING_PATTERN = /^sha[- ]?256\b/i;

/**
 * Validate that a URL uses HTTPS and points exclusively to an official GitHub
 * API, release page, or release-asset CDN host.
 */
export function isAllowedGitHubUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_GITHUB_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Parse a SemVer 2.0.0 version string (with optional leading `v`).
 * Returns null when the input is not a valid semantic version.
 */
export function parseSemver(raw) {
  const match = String(raw ?? '').trim().match(SEMVER_PATTERN);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  const prerelease = match[4]
    ? match[4].split('.').map(part => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return {
    major,
    minor,
    patch,
    prerelease,
    build: match[5] ?? '',
    version: `${major}.${minor}.${patch}${match[4] ? '-' + match[4] : ''}`,
  };
}

/**
 * Compare two SemVer strings according to SemVer 2.0.0 precedence rules.
 * Returns -1 when a < b, 0 when equal, 1 when a > b, or null if either is invalid.
 */
export function compareSemver(a, b) {
  const left = typeof a === 'object' && a !== null && Number.isInteger(a.major) ? a : parseSemver(a);
  const right = typeof b === 'object' && b !== null && Number.isInteger(b.major) ? b : parseSemver(b);
  if (!left || !right) return null;
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  const lp = left.prerelease;
  const rp = right.prerelease;
  if (!lp.length && !rp.length) return 0;
  if (!lp.length) return 1;
  if (!rp.length) return -1;
  const count = Math.max(lp.length, rp.length);
  for (let i = 0; i < count; i += 1) {
    if (i >= lp.length) return -1;
    if (i >= rp.length) return 1;
    const li = lp[i];
    const ri = rp[i];
    if (li === ri) continue;
    const lNum = typeof li === 'number';
    const rNum = typeof ri === 'number';
    if (lNum && rNum) return li < ri ? -1 : 1;
    if (lNum !== rNum) return lNum ? -1 : 1;
    return li < ri ? -1 : 1;
  }
  return 0;
}

/** Return true only when both versions are valid SemVer and latest > current. */
export function isNewerVersion(currentVersion, latestVersion) {
  const cmp = compareSemver(currentVersion, latestVersion);
  return cmp !== null && cmp < 0;
}

/**
 * Normalize an asset or checksum filename for resilient matching: strips
 * directory prefixes (`dist/`, `./`, backslashes), lowercases, and collapses
 * whitespace runs into dots (GitHub rewrites spaces in uploaded asset names to dots).
 */
export function normalizeAssetKey(name) {
  const raw = String(name ?? '').trim().replace(/^['"`]+|['"`]+$/g, '');
  const base = raw.split(/[\\/]/).pop() ?? '';
  return base.trim().replace(/\s+/g, '.').toLowerCase();
}

/**
 * Parse `sha256sum` lines (`<64-hex>  [*]<filename>`) from plain text or a
 * Markdown release body. Returns a Map keyed by `normalizeAssetKey(filename)`.
 */
export function parseSha256Checksums(text) {
  const result = new Map();
  const lines = String(text ?? '').split(/\r?\n/);
  for (const line of lines) {
    const cleaned = line.trim().replace(/^[-*]\s+/, '').replace(/`/g, '');
    const match = cleaned.match(SHA256_LINE_PATTERN);
    if (!match) continue;
    const sha256 = match[1].toLowerCase();
    const rawName = match[2].trim();
    const key = normalizeAssetKey(rawName);
    if (!key) continue;
    if (!result.has(key)) result.set(key, { sha256, rawName });
  }
  return result;
}

/**
 * Resolve the expected SHA-256 hex digest for a release asset.
 * Prefers the dedicated `SHA256SUMS.txt` asset and falls back to the Release body
 * (keeping compatibility with existing releases such as `v0.1.0`).
 */
export function resolveAssetChecksum({ assetName, checksumText = '', releaseBody = '' } = {}) {
  const key = normalizeAssetKey(assetName);
  if (!key) return { sha256: null, source: null };
  if (checksumText) {
    const fromFile = parseSha256Checksums(checksumText).get(key);
    if (fromFile) return { sha256: fromFile.sha256, source: 'checksum-file' };
  }
  if (releaseBody) {
    const fromBody = parseSha256Checksums(releaseBody).get(key);
    if (fromBody) return { sha256: fromBody.sha256, source: 'release-body' };
  }
  return { sha256: null, source: null };
}

/** Return the `SHA256SUMS.txt` asset descriptor when present and hosted on GitHub. */
export function findChecksumAsset(assets) {
  if (!Array.isArray(assets)) return null;
  for (const asset of assets) {
    if (!asset || typeof asset.name !== 'string') continue;
    if (asset.name.trim().toLowerCase() !== 'sha256sums.txt') continue;
    if (!isAllowedGitHubUrl(asset.browser_download_url)) continue;
    return {
      name: asset.name,
      url: asset.browser_download_url,
      size: Number.isFinite(asset.size) ? asset.size : null,
    };
  }
  return null;
}

function toAssetDescriptor(asset, kind) {
  return {
    name: asset.name,
    url: asset.browser_download_url,
    size: Number.isFinite(asset.size) ? asset.size : null,
    kind,
  };
}

/**
 * Pick the best installer or package asset for the target platform, arch, and
 * install form. Only assets hosted on official GitHub download domains qualify.
 */
export function selectReleaseAsset(assets, { platform = process.platform, arch = process.arch, installKind } = {}) {
  const valid = (Array.isArray(assets) ? assets : []).filter(
    asset => asset && typeof asset.name === 'string' && isAllowedGitHubUrl(asset.browser_download_url),
  );
  if (!valid.length) return null;

  if (platform === 'win32') {
    if (installKind === 'portable') {
      const exact = valid.find(a => /-win\.zip$/i.test(a.name))
        ?? valid.find(a => /\.zip$/i.test(a.name));
      return exact ? toAssetDescriptor(exact, 'windows-portable') : null;
    }
    const nsis = valid.find(a => /setup.*\.exe$/i.test(a.name))
      ?? valid.find(a => /\.exe$/i.test(a.name));
    return nsis ? toAssetDescriptor(nsis, 'windows-nsis') : null;
  }

  if (platform === 'darwin') {
    if (arch === 'arm64') {
      const armDmg = valid.find(a => /arm64.*\.dmg$/i.test(a.name));
      return armDmg ? toAssetDescriptor(armDmg, 'macos-dmg') : null;
    }
    const x64Dmg = valid.find(a => /x64.*\.dmg$/i.test(a.name))
      ?? valid.find(a => /\.dmg$/i.test(a.name) && !/arm64/i.test(a.name));
    return x64Dmg ? toAssetDescriptor(x64Dmg, 'macos-dmg') : null;
  }

  if (platform === 'linux') {
    if (installKind === 'appimage') {
      const appImage = valid.find(a => /\.AppImage$/i.test(a.name));
      return appImage ? toAssetDescriptor(appImage, 'linux-appimage') : null;
    }
    const deb = valid.find(a => /\.deb$/i.test(a.name));
    if (deb) return toAssetDescriptor(deb, 'linux-deb');
    const appImage = valid.find(a => /\.AppImage$/i.test(a.name));
    return appImage ? toAssetDescriptor(appImage, 'linux-appimage') : null;
  }

  return null;
}

/**
 * Remove any `SHA-256 checksums` section (from its heading up to the next
 * heading of the same or higher level, or EOF) so release notes inside the
 * app stay concise and readable.
 */
export function cleanReleaseNotes(body) {
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let skippingLevel = 0;
  for (const line of lines) {
    const heading = line.match(HEADING_PATTERN);
    if (heading) {
      const level = heading[1].length;
      const title = heading[2].trim();
      if (skippingLevel > 0) {
        if (level <= skippingLevel) skippingLevel = 0;
        else continue;
      }
      if (SHA_HEADING_PATTERN.test(title)) {
        skippingLevel = level;
        continue;
      }
    }
    if (skippingLevel > 0) continue;
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function normalizeToken(token) {
  return String(token ?? '').trim();
}

/**
 * Query GitHub's latest published official release (drafts and prereleases are
 * excluded by the endpoint and double-checked here), match the platform asset,
 * and safely render the release notes via the shared Markdown renderer.
 */
export async function checkLatestRelease({
  currentVersion = '0.0.0',
  platform = process.platform,
  arch = process.arch,
  installKind,
  fetchImpl = (...args) => fetch(...args),
  token = process.env.GITHUB_TOKEN,
  locale,
  now = () => Date.now(),
  timeoutMs = 15_000,
} = {}) {
  const resolvedLocale = normalizeLocale(locale) || getLocale();
  const checkedAt = new Date(now()).toISOString();
  const tokenValue = normalizeToken(token);
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `matt-deck/${currentVersion}`,
    ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}),
  };

  const controller = new AbortController();
  const timer = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;
  timer?.unref?.();

  let response;
  try {
    response = await fetchImpl(APP_RELEASES_API_URL, { headers, signal: controller.signal });
  } catch (error) {
    return {
      ok: false,
      currentVersion,
      releaseUrl: APP_RELEASES_PAGE_URL,
      error: error?.name === 'AbortError'
        ? t('backend.upstream.unreachable', undefined, resolvedLocale)
        : (error?.message ? String(error.message) : t('backend.upstream.unreachable', undefined, resolvedLocale)),
      checkedAt,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!response?.ok) {
    const errorInfo = await classifyGitHubHttpError(response, { hasToken: Boolean(tokenValue) });
    return {
      ok: false,
      currentVersion,
      releaseUrl: APP_RELEASES_PAGE_URL,
      error: formatGitHubHttpError(errorInfo, resolvedLocale),
      errorInfo,
      checkedAt,
    };
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    return {
      ok: false,
      currentVersion,
      releaseUrl: APP_RELEASES_PAGE_URL,
      error: error?.message ? String(error.message) : t('backend.upstream.unreachable', undefined, resolvedLocale),
      checkedAt,
    };
  }

  if (!payload || typeof payload !== 'object' || payload.draft === true || payload.prerelease === true) {
    return {
      ok: true,
      currentVersion,
      latestVersion: currentVersion,
      tagName: null,
      releaseName: null,
      publishedAt: null,
      releaseUrl: APP_RELEASES_PAGE_URL,
      updateAvailable: false,
      notesMarkdown: '',
      notesHtml: '',
      rawBody: '',
      asset: null,
      checksumAsset: null,
      checkedAt,
    };
  }

  const tagName = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : '';
  const parsedLatest = parseSemver(tagName);
  const latestVersion = parsedLatest ? parsedLatest.version : tagName.replace(/^v/i, '');
  const updateAvailable = Boolean(parsedLatest) && isNewerVersion(currentVersion, parsedLatest);
  const releaseUrl = isAllowedGitHubUrl(payload.html_url) ? payload.html_url : APP_RELEASES_LATEST_PAGE_URL;
  const rawBody = typeof payload.body === 'string' ? payload.body : '';
  const notesMarkdown = cleanReleaseNotes(rawBody);
  const rendered = notesMarkdown ? await renderMarkdown(notesMarkdown, {}, resolvedLocale) : { html: '' };
  const assets = Array.isArray(payload.assets) ? payload.assets : [];

  return {
    ok: true,
    currentVersion,
    latestVersion,
    tagName: tagName || null,
    releaseName: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : (tagName || latestVersion),
    publishedAt: typeof payload.published_at === 'string' ? payload.published_at : null,
    releaseUrl,
    updateAvailable,
    notesMarkdown,
    notesHtml: rendered.html,
    rawBody,
    asset: selectReleaseAsset(assets, { platform, arch, installKind }),
    checksumAsset: findChecksumAsset(assets),
    checkedAt,
  };
}
