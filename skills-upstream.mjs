import crypto from 'node:crypto';
import { getLocale, normalizeLocale, t } from './public/i18n.mjs';

export const UPSTREAM_REPO = 'mattpocock/skills';
const TREE_URL = 'https://api.github.com/repos/mattpocock/skills/git/trees/main?recursive=1';
const COMMIT_URL = 'https://api.github.com/repos/mattpocock/skills/commits/main?per_page=1';
const SKILL_PATH_PATTERN = /^skills\/(engineering|productivity|misc|in-progress)\/([^/]+)\/SKILL\.md$/;
const DEFAULT_TTL_MS = 15 * 60 * 1000;

/**
 * Git blob object id for raw content: SHA-1 over `blob <byteLength>\0<content>`.
 * Matches `git hash-object` output so local files compare directly against
 * the blob shas returned by the GitHub git tree API.
 */
export function gitBlobSha(content) {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
  const header = Buffer.from('blob ' + buffer.length + '\0', 'utf8');
  return crypto.createHash('sha1').update(Buffer.concat([header, buffer])).digest('hex');
}

/**
 * Comparison shas must ignore line-ending style: upstream blobs are always
 * LF, while Windows sync tools rewrite skill copies to CRLF. Normalising to
 * LF before hashing keeps byte-identical-comparison semantics for content
 * and avoids flagging every synced skill as locally modified.
 */
export function normalizeEol(content) {
  return String(content ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export const UPSTREAM_RAW_BASE = 'https://raw.githubusercontent.com/mattpocock/skills/main/skills/';
const RATE_LIMIT_PATTERN = /rate\s*limit|too many requests|abuse detection|限流/i;

function normalizeToken(token) {
  return String(token ?? '').trim();
}

function authHeaders(token, base) {
  const value = normalizeToken(token);
  return value ? { ...base, Authorization: 'Bearer ' + value } : { ...base };
}

function responseHeader(response, name) {
  const headers = response?.headers;
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    return value === undefined ? null : value;
  }
  if (typeof headers === 'object') {
    const key = Object.keys(headers).find(entry => entry.toLowerCase() === name.toLowerCase());
    return key ? headers[key] : null;
  }
  return null;
}

async function readErrorBody(response) {
  try {
    if (typeof response?.text === 'function') return await response.text();
    if (typeof response?.json === 'function') {
      const payload = await response.json();
      return typeof payload === 'string' ? payload : JSON.stringify(payload ?? '');
    }
  } catch {}
  return '';
}

/**
 * Classify a failed GitHub HTTP response into structured error metadata.
 * 429, and 403 responses carrying an exhausted quota header or rate-limit
 * wording, are flagged as rate-limited (with an optional token hint when
 * unauthenticated).
 */
export async function classifyGitHubHttpError(response, { hasToken = false } = {}) {
  const status = Number(response?.status);
  const body = status === 403 || status === 429 ? await readErrorBody(response) : '';
  const remaining = responseHeader(response, 'x-ratelimit-remaining');
  const rateLimited = status === 429
    || (status === 403 && (String(remaining ?? '').trim() === '0' || RATE_LIMIT_PATTERN.test(body)));
  if (!rateLimited) return { status, rateLimited: false, reset: null, hasToken: Boolean(hasToken) };
  const reset = Number(responseHeader(response, 'x-ratelimit-reset'));
  return {
    status,
    rateLimited: true,
    reset: Number.isFinite(reset) && reset > 0 ? reset : null,
    hasToken: Boolean(hasToken),
  };
}

/** Format classified GitHub HTTP error metadata in the requested or active locale. */
export function formatGitHubHttpError(info, locale = getLocale()) {
  const resolved = normalizeLocale(locale) || getLocale();
  if (!info?.rateLimited) return t('backend.upstream.httpError', { status: info?.status }, resolved);
  const resetHint = info.reset
    ? t('backend.upstream.rateLimitReset', {
        time: new Date(info.reset * 1000).toLocaleString(resolved === 'zh-CN' ? 'zh-CN' : 'en-US', { hour12: false }),
      }, resolved)
    : '';
  const tokenHint = info.hasToken ? '' : t('backend.upstream.rateLimitTokenHint', undefined, resolved);
  return t('backend.upstream.rateLimited', { status: info.status }, resolved) + resetHint + tokenHint;
}

/**
 * Turn a failed GitHub HTTP response into a readable message in the requested
 * or active locale.
 */
export async function describeGitHubHttpError(response, { hasToken = false, locale } = {}) {
  return formatGitHubHttpError(await classifyGitHubHttpError(response, { hasToken }), locale);
}

/**
 * Fetch one upstream SKILL.md by its roster `skillPath` (e.g.
 * `engineering/triage`) and return the raw markdown. Throws on network or
 * HTTP errors so callers can surface a plain message.
 */
export async function fetchUpstreamSkillMarkdown(skillPath, fetchImpl = (...args) => fetch(...args), { locale } = {}) {
  const token = normalizeToken(process.env.GITHUB_TOKEN);
  const response = await fetchImpl(UPSTREAM_RAW_BASE + skillPath + '/SKILL.md', {
    headers: authHeaders(token, { Accept: 'text/plain' }),
  });
  if (!response.ok) throw new Error(await describeGitHubHttpError(response, { hasToken: Boolean(token), locale }));
  return response.text();
}

/**
 * Extract the Matt skill roster from a parsed GitHub git tree payload:
 * every `skills/<group>/<id>/SKILL.md` blob becomes `{ id, skillPath, sha }`.
 */
export function parseUpstreamTree(payload) {
  const entries = payload && Array.isArray(payload.tree) ? payload.tree : [];
  const skills = [];
  for (const entry of entries) {
    if (!entry || entry.type !== 'blob' || typeof entry.path !== 'string') continue;
    const match = entry.path.match(SKILL_PATH_PATTERN);
    if (!match) continue;
    skills.push({ id: match[2], skillPath: match[1] + '/' + match[2], sha: entry.sha ?? null });
  }
  skills.sort((a, b) => a.id.localeCompare(b.id));
  return skills;
}

/** Resolve `{ commit, committedAt }` from the latest-commit payload. Accepts
 * both the documented array shape and the single-object shape some proxies
 * return for `?per_page=1`. */
export function parseLatestCommit(payload) {
  const head = Array.isArray(payload) ? payload[0]
    : payload && typeof payload.sha === 'string' ? payload
      : null;
  if (!head || typeof head.sha !== 'string') return null;
  const date = head.commit?.committer?.date ?? head.commit?.author?.date ?? null;
  return { commit: head.sha, committedAt: date };
}

/**
 * Three-way state for one installed skill:
 *   current          — local content equals upstream;
 *   update-available — local equals the recorded baseline, upstream moved;
 *   local-modified   — local diverged from both baseline and upstream;
 *   unknown-baseline — no baseline recorded yet.
 * Returns null when either side of the comparison is missing.
 */
export function classifyState({ localSha, upstreamSha, baselineSha }) {
  if (!localSha || !upstreamSha) return null;
  if (localSha === upstreamSha) return 'current';
  if (!baselineSha) return 'unknown-baseline';
  if (localSha === baselineSha) return 'update-available';
  return 'local-modified';
}

/**
 * Cached upstream snapshot client. One refresh costs two GitHub API calls
 * (tree + latest commit); results are memoised for `ttlMs` and a last-good
 * snapshot is served when the network fails.
 */
export function createUpstreamClient({
  fetchImpl,
  ttlMs = DEFAULT_TTL_MS,
  now = () => Date.now(),
  token = process.env.GITHUB_TOKEN,
  locale,
  getLocale: getLocaleImpl,
} = {}) {
  const fetchFn = fetchImpl ?? ((...args) => fetch(...args));
  const tokenValue = normalizeToken(token);
  const requestHeaders = authHeaders(tokenValue, { Accept: 'application/vnd.github+json' });
  const activeLocale = () => normalizeLocale(typeof getLocaleImpl === 'function' ? getLocaleImpl() : locale) || getLocale();
  let cache = null;
  let inflight = null;

  async function fetchJson(url) {
    const response = await fetchFn(url, { headers: { ...requestHeaders } });
    if (!response.ok) {
      const info = await classifyGitHubHttpError(response, { hasToken: Boolean(tokenValue) });
      const error = new Error(formatGitHubHttpError(info, activeLocale()));
      error.httpInfo = info;
      throw error;
    }
    return response.json();
  }

  async function refresh() {
    const [treePayload, commitPayload] = await Promise.all([fetchJson(TREE_URL), fetchJson(COMMIT_URL)]);
    const skills = parseUpstreamTree(treePayload);
    if (!skills.length) throw new Error(t('backend.upstream.emptyTree', undefined, activeLocale()));
    const head = parseLatestCommit(commitPayload) ?? { commit: treePayload?.sha ?? null, committedAt: null };
    cache = { skills, commit: head.commit, committedAt: head.committedAt, fetchedAt: new Date(now()).toISOString() };
    return cache;
  }

  return async function getUpstreamSnapshot({ refresh: force = false } = {}) {
    if (!force && cache && now() - Date.parse(cache.fetchedAt) < ttlMs) {
      return { ok: true, ...cache };
    }
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const snapshot = await refresh();
        return { ok: true, ...snapshot };
      } catch (error) {
        // Re-format structured HTTP failures in the *current* locale so a
        // language switch never leaves a stale-language error beside the cache.
        const message = error?.httpInfo
          ? formatGitHubHttpError(error.httpInfo, activeLocale())
          : error.message;
        const errorInfo = error?.httpInfo ?? null;
        if (cache) return { ok: false, error: message, errorInfo, cache };
        return { ok: false, error: message, errorInfo };
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };
}

/**
 * Attach `state` to every installed skill in the catalog, comparing the
 * local file hash against the upstream snapshot and the recorded baseline.
 * Skills without a snapshot entry keep `state` undefined.
 */
export function attachSkillStates(skills, snapshotResult, baseline) {
  const snapshot = snapshotResult?.ok ? snapshotResult : snapshotResult?.cache ?? null;
  if (!snapshot) return skills;
  const upstreamById = new Map(snapshot.skills.map(item => [item.id, item]));
  const baselineSkills = baseline && typeof baseline === 'object' ? baseline.skills ?? {} : {};
  for (const skill of skills) {
    if (skill.presence !== 'installed' || !skill.sha) continue;
    const upstreamEntry = upstreamById.get(skill.id);
    skill.state = classifyState({
      localSha: skill.sha,
      upstreamSha: upstreamEntry?.sha ?? null,
      baselineSha: baselineSkills[skill.id] ?? null,
    });
  }
  return skills;
}

/** Summarise upstream reachability for the skills view header. */
export function upstreamSummary(result, baseline) {
  const snapshot = result?.ok ? result : result?.cache ?? null;
  return {
    reachable: Boolean(result?.ok),
    stale: !result?.ok && Boolean(result?.cache),
    error: result?.ok ? null : result?.error ?? null,
    commit: snapshot?.commit ?? null,
    committedAt: snapshot?.committedAt ?? null,
    fetchedAt: snapshot?.fetchedAt ?? null,
    baselineAt: baseline?.recordedAt ?? null,
    baselineCommit: baseline?.commit ?? null,
  };
}
