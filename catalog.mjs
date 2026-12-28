import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readTicketAssessment } from './ticket-assessment.mjs';
import { readFeatureCustomOverlays } from './ticket-overlay-protocol.mjs';

const markdownFile = /\.md$/i;
export const SAFE_TEXT_EXTENSIONS = new Set([
  '.txt', '.json', '.yml', '.yaml', '.toml', '.ini', '.csv',
  '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx',
  '.py', '.sh', '.bash', '.ps1', '.bat',
  '.css', '.scss', '.less', '.html', '.htm', '.xml', '.vue',
  '.go', '.rs', '.java', '.c', '.h', '.cpp', '.hpp', '.cs',
  '.sql', '.log',
]);
export const MAX_DOC_BYTES = 2 * 1024 * 1024;
const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.crt']);
const terminal = /^(resolved|closed|done|completed|accepted|完成|已完成|已验收)$/i;
const noWork = /^(cancelled|canceled|wontfix|out.of.scope|已取消|不实施)$/i;
const ready = /^(ready-for-agent|ready-for-human|ready|open|todo|待开始)$/i;
const active = /^(claimed|in.progress|doing|进行中|已认领)$/i;
const review = /^(awaiting[-_ ]human[-_ ]acceptance|needs[-_ ]human[-_ ]acceptance|pending[-_ ]acceptance|待人工验收)$/i;

const SKIP_WALK_DIRS = new Set([
  '.git', 'node_modules', 'build', 'deps', 'managed_components', 'archive',
  '.agentic-dev', '.agents', '.agents-ruler', '.claude', '.codex', '.opencode', '.zcode',
  '.venv', 'venv', '__pycache__', 'dist', 'out', 'target',
  'Library', 'Temp', 'Obj', 'Logs', 'UserSettings', 'Packages',
  '_archive', '_backup',
]);
const PROJECT_DOCS_SKIP_DIRS = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__',
  'dist', 'build', 'out', 'target', 'release',
  'Library', 'Temp', 'Obj', 'Logs', 'UserSettings', 'Packages',
  '.desktop-data', '_archive', '_backup',
]);
const PROJECT_DRAFT_DIRS = new Set(['.agentic-dev/drafts', '.agentic-dev/scratch']);
const DOMAIN_FILENAMES = new Set([
  'GLOSSARY.md', 'GLOSSARY-MAP.md', 'CONTEXT.md', 'CONTEXT-MAP.md', 'UBIQUITOUS_LANGUAGE.md',
]);
const ROLE_ALIASES = new Map([
  ['needs-triage', 'needs-triage'],
  ['待分流', 'needs-triage'],
  ['needs-info', 'needs-info'],
  ['待信息', 'needs-info'],
  ['ready-for-agent', 'ready-for-agent'],
  ['可实施', 'ready-for-agent'],
  ['ready-for-human', 'ready-for-human'],
  ['待人工', 'ready-for-human'],
  ['wontfix', 'wontfix'],
  ['不受理', 'wontfix'],
  ['resolved', 'resolved'],
  ['done', 'done'],
  ['已完成', 'done'],
  ['claimed', 'claimed'],
  ['in-progress', 'in-progress'],
  ['进行中', 'in-progress'],
]);
// Tracker, triage and domain config files probed by the config check.
export const CONFIG_CHECK_FILES = Object.freeze({
  tracker: 'docs/agents/issue-tracker.md',
  triage: 'docs/agents/triage-labels.md',
  domain: 'docs/agents/domain.md',
});
const ENTRY_RULE_FILES = Object.freeze(['AGENTS.md', 'CLAUDE.md']);
// Default candidate directories for side-channel docs (probed after project.dirs and issue-tracker.md).
export const DEFAULT_INBOX_DIRS = Object.freeze(['.agentic-dev/inbox', 'inbox', 'docs/inbox']);
export const DEFAULT_BUGS_DIRS = Object.freeze(['.agentic-dev/bugs', 'bugs', 'docs/bugs']);
export const DEFAULT_OUT_OF_SCOPE_DIR = '.out-of-scope';
export const DEFAULT_TASKS_DIRS = Object.freeze(['.agentic-dev/tasks', 'tasks', 'docs/tasks']);
const TASK_BOARD_FILENAMES = Object.freeze(['_taskboard.md', 'taskboard.md', 'TASKS.md']);
export const DEFAULT_KNOWLEDGE_DIRS = Object.freeze([
  '.agentic-dev/knowledge',
  '.agentic-dev/logs',
  'docs/research',
  'research',
  'docs/knowledge',
]);
// Target section of the entry rules; only its presence is judged, never its content.
const AGENT_SKILLS_HEADING = /^##[ \t]+agent[ \t]+skills[ \t]*#*[ \t]*$/im;
// Canonical triage roles a complete status-word table must map, with their display names.
const TRIAGE_ROLE_LABELS = Object.freeze([
  ['needs-triage', '待分流'],
  ['needs-info', '待信息'],
  ['ready-for-agent', '可实施'],
  ['ready-for-human', '待人工'],
  ['wontfix', '不受理'],
]);
// Convention-named language files that predate GLOSSARY.md; the domain config should register their duty.
const LEGACY_DOMAIN_FILENAMES = new Set([...DOMAIN_FILENAMES].filter(name => name !== 'GLOSSARY.md'));
const MAX_WALK_DEPTH = 4;
export const MAX_WILDCARD_MATCHES = 200;

export const slash = value => value.replaceAll('\\', '/');

export function within(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export function isAbsoluteInputPath(raw) {
  const value = String(raw ?? '').trim();
  return path.isAbsolute(value) || /^[a-zA-Z]:/.test(value) || value.startsWith('/') || value.startsWith('\\');
}

function normalizeRelDir(raw) {
  const trimmed = slash(String(raw ?? '').trim()).replace(/\/+$/, '');
  if (!trimmed || trimmed === '.') return '.';
  if (isAbsoluteInputPath(trimmed)) return null;
  const normalized = path.posix.normalize(trimmed);
  if (normalized === '..' || normalized.startsWith('../')) return null;
  return normalized.replace(/^\.\//, '') || '.';
}

export function knowledgeSourceId(relDir) {
  const normalized = normalizeRelDir(relDir);
  if (!normalized) return '';
  if (normalized === '.agentic-dev/knowledge') return 'knowledge';
  if (normalized === '.agentic-dev/logs') return 'logs';
  return normalized;
}

function resolveDocLink(baseDir, rawTarget) {
  const clean = slash(String(rawTarget ?? '').trim().split('#')[0]);
  if (!clean || /^[a-z][a-z\d+.-]*:/i.test(clean) || /[<>{}*]/.test(clean) || !markdownFile.test(clean)) return null;
  const joined = baseDir && baseDir !== '.' ? path.posix.join(baseDir, clean) : clean;
  const normalized = path.posix.normalize(joined);
  if (!normalized || normalized === '..' || normalized.startsWith('../') || path.isAbsolute(normalized)) return null;
  return normalized.replace(/^\.\//, '');
}

function resolveDirLink(baseDir, rawTarget) {
  const clean = slash(String(rawTarget ?? '').trim().split('#')[0]).replace(/\/+$/, '');
  if (!clean || /^[a-z][a-z\d+.-]*:/i.test(clean) || isAbsoluteInputPath(clean) || /[<>{}*]/.test(clean) || markdownFile.test(clean)) {
    return null;
  }
  const joined = baseDir && baseDir !== '.' ? path.posix.join(baseDir, clean) : clean;
  const normalized = path.posix.normalize(joined).replace(/\/+$/, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || isAbsoluteInputPath(normalized)) {
    return null;
  }
  return normalized.replace(/^\.\//, '') || null;
}

function codedError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// Relative keys compare the way the platform's file system does, so a mount
// registered as `Docs` also covers `docs/agents` on Windows.
const relKey = value => (process.platform === 'win32' ? value.toLowerCase() : value);

// A project-relative path in slash form, without `.` segments or trailing
// slashes; null when empty, absolute or climbing out of the project. The raw
// string is taken as written: surrounding whitespace is significant, so a
// sibling link named ` docs` never normalizes onto the mount `docs`. Callers
// that accept human input trim it themselves before calling.
function posixRel(raw) {
  const slashed = slash(String(raw ?? '')).replace(/\/+$/, '');
  if (!slashed || isAbsoluteInputPath(slashed)) return null;
  const normalized = path.posix.normalize(slashed);
  if (!normalized || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) return null;
  return normalized.replace(/^\.\//, '') || null;
}

/**
 * The authorization context of one project root on this machine: the real
 * path of the root and of every registered mount that currently resolves to a
 * directory. A mount that is missing, broken or not a directory is left out
 * and grants nothing. The result is a snapshot for one scan; resolve it again
 * after the registration changes or a link is re-pointed.
 */
export async function resolveAuthorizedRoots(root, allowedLinks = []) {
  const realRoot = await fs.realpath(root);
  const mounts = new Map();
  for (const raw of Array.isArray(allowedLinks) ? allowedLinks : []) {
    // Registration entries come normalized from the save route; trim here too
    // so a hand-edited entry with stray whitespace still registers cleanly.
    const relative = posixRel(slash(String(raw ?? '')).trim());
    if (!relative || relative === '.') continue;
    try {
      const mountReal = await fs.realpath(path.resolve(root, relative));
      if (!(await fs.stat(mountReal)).isDirectory()) continue;
      mounts.set(relKey(relative), { relative, mountReal });
    } catch {
      // Not resolvable on this machine: the mount grants nothing.
    }
  }
  return { root, realRoot, mounts };
}

/**
 * Whether a project-relative path and its real path may be used. True inside
 * the project's real root, or under a registered mount: the relative path must
 * sit below the mount (`docs/x.md`; `docs` itself only for directory
 * resolution) and the real path must stay inside that mount's real root. A
 * sibling link to the same target, or a link inside the mount that points
 * elsewhere, therefore fails. A null boundary authorizes no mount.
 */
export function isPathAllowedByRoots(rel, canonical, boundary, { allowMountItself = false } = {}) {
  if (!boundary) return false;
  if (within(boundary.realRoot, canonical)) return true;
  const normalized = posixRel(rel);
  if (!normalized) return false;
  const key = relKey(normalized);
  for (const { relative, mountReal } of boundary.mounts.values()) {
    const prefix = relKey(relative);
    if (!(key === prefix ? allowMountItself : key.startsWith(prefix + '/'))) continue;
    if (within(mountReal, canonical)) return true;
  }
  return false;
}

// The context of one call: the caller's snapshot when it belongs to this root,
// otherwise a fresh one. An empty registration resolves the root only.
async function boundaryFor(root, allowedLinks, boundary) {
  if (boundary && pathKey(path.resolve(boundary.root)) === pathKey(path.resolve(root))) return boundary;
  return resolveAuthorizedRoots(root, allowedLinks);
}

/**
 * Whether a registered path uses the single-segment `*` wildcard.
 */
export function isWildcardPath(raw) {
  return String(raw ?? '').includes('*');
}

/**
 * Normalize one single-segment wildcard path. `*` must occupy a whole segment
 * and may appear once; no partial wildcard, `**`, absolute path or parent
 * traversal is accepted. Document patterns must still name a Markdown file.
 */
export function normalizeWildcardPattern(raw, { kind = 'dir' } = {}) {
  const trimmed = slash(String(raw ?? '').trim()).replace(/\/+$/, '');
  if (!trimmed || isAbsoluteInputPath(trimmed)) throw codedError('通配路径格式无效', 'E_PATTERN_INVALID');
  const normalized = path.posix.normalize(trimmed).replace(/^\.\//, '') || '.';
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || isAbsoluteInputPath(normalized)) {
    throw codedError('通配路径格式无效', 'E_PATTERN_INVALID');
  }
  const segments = normalized.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) {
    throw codedError('通配路径格式无效', 'E_PATTERN_INVALID');
  }
  const wildcards = segments.filter(segment => segment.includes('*'));
  if (wildcards.length !== 1 || wildcards[0] !== '*') {
    throw codedError('通配路径格式无效', 'E_PATTERN_INVALID');
  }
  if (kind === 'file' && !markdownFile.test(normalized)) {
    throw codedError('通配路径格式无效', 'E_PATTERN_INVALID');
  }
  return normalized;
}

/**
 * Expand single-segment wildcard paths against the project root. One `*`
 * matches one child directory immediately below its prefix; only existing
 * directories/files inside the project's path boundary are returned. Ignored
 * directories such as `.git` and `node_modules` are skipped, and the result is
 * capped at `maxMatches` (with `truncated` telling the caller the cap hit).
 */
export async function expandWildcardPaths(root, patterns, { kind = 'dir', boundary = null, allowedLinks = [], maxMatches = MAX_WILDCARD_MATCHES } = {}) {
  const context = await boundaryFor(root, allowedLinks, boundary);
  const matches = [];
  const seen = new Set();
  let truncated = false;

  for (const raw of Array.isArray(patterns) ? patterns : [patterns]) {
    if (truncated) break;
    const pattern = normalizeWildcardPattern(raw, { kind });
    const segments = pattern.split('/');
    const wildcardIndex = segments.indexOf('*');
    const prefixRel = segments.slice(0, wildcardIndex).join('/');
    const suffix = segments.slice(wildcardIndex + 1);

    let base;
    try {
      base = await dirInside(root, prefixRel || '.', { boundary: context });
    } catch {
      continue;
    }
    const dirEntries = await entries(base.canonical);
    const sorted = [...dirEntries].sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of sorted) {
      if (truncated) break;
      if (shouldSkipWalkDir(entry.name)) continue;
      const childRel = prefixRel ? prefixRel + '/' + entry.name : entry.name;
      try {
        const childReal = await fs.realpath(path.resolve(root, childRel));
        if (!(await fs.stat(childReal)).isDirectory()) continue;
        if (!isPathAllowedByRoots(childRel, childReal, context, { allowMountItself: true })) continue;
        const targetRel = suffix.length ? childRel + '/' + suffix.join('/') : childRel;
        let matchedRel;
        if (kind === 'dir') {
          matchedRel = (await dirInside(root, targetRel, { boundary: context })).relative;
        } else {
          await fileInside(root, targetRel, { boundary: context });
          matchedRel = posixRel(targetRel) || targetRel;
        }
        const key = relKey(matchedRel);
        if (seen.has(key)) continue;
        if (matches.length >= maxMatches) {
          truncated = true;
          break;
        }
        seen.add(key);
        matches.push(matchedRel);
      } catch {
        // Missing or boundary-blocked candidates simply produce no match.
      }
    }
  }
  return { matches, truncated };
}

export async function dirInside(root, relative, { allowedLinks = [], boundary = null } = {}) {
  const normalized = normalizeRelDir(relative);
  if (!normalized) throw codedError('跟踪目录超出项目目录', 'E_DIR_OUTSIDE');
  const target = path.resolve(root, normalized);
  if (!within(root, target)) throw codedError('跟踪目录超出项目目录', 'E_DIR_OUTSIDE');
  const canonical = await fs.realpath(target);
  const context = await boundaryFor(root, allowedLinks, boundary);
  if (!isPathAllowedByRoots(normalized, canonical, context, { allowMountItself: true })) {
    throw codedError('跟踪目录超出项目目录', 'E_DIR_OUTSIDE');
  }
  if (!(await fs.stat(canonical)).isDirectory()) throw codedError('跟踪目录不是有效目录', 'E_DIR_NOT_DIR');
  return { relative: normalized, canonical };
}

/**
 * Return true if the filename matches known credential/secret file patterns.
 */
function isSensitiveFilename(filePath) {
  const base = path.posix.basename(slash(String(filePath ?? ''))).toLowerCase();
  if (!base) return false;
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (base.startsWith('id_rsa') || base.startsWith('id_ed25519')) return true;
  const ext = path.posix.extname(base);
  return SENSITIVE_EXTENSIONS.has(ext);
}

export async function fileInside(root, relative, { allowText = false, allowedLinks = [], boundary = null } = {}) {
  const rel = String(relative ?? '');
  if (!allowText) {
    if (!markdownFile.test(rel) || path.isAbsolute(rel)) throw new Error('请选择目录内的 Markdown 文件');
    if (isSensitiveFilename(rel)) throw new Error('不允许读取敏感凭据文件');
  } else {
    if (path.isAbsolute(rel)) throw new Error('请选择目录内的文档或受支持的纯文本文件');
    if (isSensitiveFilename(rel)) throw new Error('不允许读取敏感凭据文件');
    const ext = path.extname(rel).toLowerCase();
    if (!markdownFile.test(rel) && !SAFE_TEXT_EXTENSIONS.has(ext)) {
      throw new Error('请选择目录内的文档或受支持的纯文本文件');
    }
  }
  const target = path.resolve(root, rel);
  if (!within(root, target)) throw new Error('文档超出项目目录');
  const canonical = await fs.realpath(target);
  const context = await boundaryFor(root, allowedLinks, boundary);
  // The boundary check must see the same path that was actually resolved:
  // deriving the logical path from `target` keeps names that differ only in
  // leading whitespace (` docs`) from borrowing a mount's authorization.
  const logicalRel = slash(path.relative(root, target));
  if (!isPathAllowedByRoots(logicalRel, canonical, context)) throw new Error('文档超出项目目录');
  if (isSensitiveFilename(canonical)) throw new Error('不允许读取敏感凭据文件');
  const canonicalExt = path.extname(canonical).toLowerCase();
  if (!allowText) {
    if (!markdownFile.test(canonical)) throw new Error('请选择目录内的 Markdown 文件');
  } else if (!markdownFile.test(canonical) && !SAFE_TEXT_EXTENSIONS.has(canonicalExt)) {
    throw new Error('请选择目录内的文档或受支持的纯文本文件');
  }
  const stat = await fs.stat(canonical);
  if (!stat.isFile()) throw new Error('文档不存在');
  if (stat.size > MAX_DOC_BYTES) throw new Error('文档超过 2 MB');
  return canonical;
}

export async function readMarkdown(file, { preserveBom = false } = {}) {
  if ((await fs.stat(file)).size > MAX_DOC_BYTES) throw new Error('文档超过 2 MB');
  const content = await fs.readFile(file, 'utf8');
  return preserveBom ? content : content.replace(/^\uFEFF/, '');
}

/**
 * Read a UTF-8 text or Markdown file while enforcing size limit and rejecting binary NUL bytes.
 */
export async function readTextDocument(file) {
  const stat = await fs.stat(file);
  if (stat.size > MAX_DOC_BYTES) throw new Error('文档超过 2 MB');
  const buffer = await fs.readFile(file);
  if (buffer.includes(0)) throw new Error('不支持读取包含二进制内容的文档');
  return buffer.toString('utf8').replace(/^\uFEFF/, '');
}

async function entries(directory) {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    return [];
  }
}

function field(markdown, name) {
  const re = new RegExp('^\\s*(?:\\*\\*)?' + name + '(?:\\*\\*)?\\s*[:：](?:\\*\\*)?\\s*(.+)$', 'im');
  return markdown.split(/\r?\n/).slice(0, 30).join('\n').match(re)?.[1].trim() ?? '';
}

const leadingIssuePrefix = /^(?:#\s*)?\d+(?:\s*[.)：:、]+(?:\s+|(?=\D|$))|\s+[-–—―－]+\s*|\s*[-–—―－]+\s+|\s*[–—―]+\s*|\s+)/;

export function heading(markdown, fallback) {
  const line = markdown.match(/^#\s+(.+)$/m)?.[1].trim();
  return line?.replace(leadingIssuePrefix, '').trim() || fallback;
}

const HANDOFF_FILENAME = /hand[\s_-]?off|handover/i;
const HANDOFF_CHINESE_KEYWORD = /交接文档|(?:工作|任务|项目|会话)交接|交接\s*(?:[（(][^）)]*[）)])?\s*$|续接\s*$/i;
const HANDOFF_ENGLISH_HEADING = /^(?:hand[\s_-]?off\b|handover\b)/i;
const HANDOFF_SKILL_ANCHOR = /^#{2,6}\s*(?:\d+\s*[.、]\s*)?(?:suggested\s+skills|建议(?:调用|使用)?(?:的)?技能)\s*[:：]?\s*#*\s*$/im;
const HANDOFF_METADATA_KEYS = /^(?:type|doc_type|kind|tags|文档类型|类型|标签)$/i;
const HANDOFF_DATE_FIELD = /(?:日期|生成时间|创建时间|执行日期|\bcreated\b|\bdate\b|\bgenerated\b)/i;
// The handoff skill's suggested-skills section often sits near the end of the document.
const HANDOFF_HEAD_BYTES = 32 * 1024;
const HANDOFF_ROOT_BOUNDARY = /[\s/\\`'"()\[\]{}<>,，。；：、|]/;

const pathKey = value => (process.platform === 'win32' ? String(value).toLowerCase() : String(value));

async function readFileHead(file, maxBytes = HANDOFF_HEAD_BYTES) {
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '');
  } finally {
    await handle.close();
  }
}

function handoffFilenameMatches(filename) {
  const stem = String(filename ?? '').replace(/\.md$/i, '');
  return HANDOFF_FILENAME.test(stem) || HANDOFF_CHINESE_KEYWORD.test(stem);
}

function handoffHeadingMatches(head) {
  const title = String(head ?? '').match(/^#(?!#)\s*(.+?)\s*#*\s*$/m)?.[1].trim();
  return Boolean(title && (HANDOFF_ENGLISH_HEADING.test(title) || HANDOFF_CHINESE_KEYWORD.test(title)));
}

function handoffMetadataValueMatches(key, raw) {
  const unwrapped = String(raw ?? '').trim().replace(/^\[|\]$/g, '').trim();
  const candidates = /^(?:tags|标签)$/i.test(key) ? unwrapped.split(/[,，、;；\s]+/) : [unwrapped];
  return candidates.some(candidate => {
    const token = candidate.trim().replace(/^["'`]+|["'`]+$/g, '').toLowerCase().replaceAll('_', '-');
    return /^(?:handoff|hand-off|handover|交接|交接文档|工作交接|任务交接|项目交接|会话交接|续接|会话续接)$/.test(token);
  });
}

function hasHandoffMetadata(head) {
  for (const line of String(head ?? '').split(/\r?\n/).slice(0, 30)) {
    const match = line.match(/^\s*(?:[-*+]\s+)?(?:>\s+)?(?:\*\*|__)?\s*([^\s:*]+?)\s*(?:\*\*|__)?\s*[:：]\s*(.+?)\s*$/);
    if (match && HANDOFF_METADATA_KEYS.test(match[1]) && handoffMetadataValueMatches(match[1], match[2])) return true;
  }
  return false;
}

/**
 * Recognize handoff documents by the handoff skill's required suggested-skills
 * section, explicit header metadata, or strong filename/H1 keywords. Body-only
 * keyword mentions intentionally do not qualify.
 */
function isHandoffMarkdown(filename, head) {
  const text = String(head ?? '');
  return handoffFilenameMatches(filename)
    || handoffHeadingMatches(text)
    || HANDOFF_SKILL_ANCHOR.test(text)
    || hasHandoffMetadata(text);
}

function normalizeYmd(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function dateFromText(text) {
  const value = String(text ?? '');
  const dashed = value.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (dashed) return normalizeYmd(dashed[1], dashed[2], dashed[3]);
  const compact = value.match(/(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/);
  if (compact) return normalizeYmd(compact[1], compact[2], compact[3]);
  return null;
}

function handoffDate(markdown, filename, stat) {
  const lines = String(markdown ?? '').split(/\r?\n/).slice(0, 30);
  for (const line of lines) {
    if (!HANDOFF_DATE_FIELD.test(line)) continue;
    const date = dateFromText(line);
    if (date) return date;
  }
  const fromName = dateFromText(filename);
  if (fromName) return fromName;
  const mtime = Number(stat?.mtimeMs ?? 0);
  return mtime > 0 ? formatLocalDate(mtime) : null;
}

/**
 * Derive the displayed topic of a handoff document: first H1 with the leading
 * `Handoff` or `Handover` marker removed, falling back to the filename stem.
 */
export function handoffTitle(markdown, fallback) {
  const raw = heading(String(markdown ?? ''), fallback);
  return String(raw).replace(/^(?:Handoff|Handover)\s*(?:[:：\-–—]\s*)?/i, '').trim() || fallback;
}

function cleanFieldValue(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/[`"'“”]+$/g, '')
    .replace(/^[`"'“”]+/g, '')
    .replace(/[，。；;,]\s*$/, '')
    .trim();
}

/**
 * Read an explicit project anchor from the first 30 lines: frontmatter-style
 * `project:` keys or metadata lines such as `- **项目目录**：...`.
 */
function explicitHandoffProject(head) {
  for (const line of String(head ?? '').split(/\r?\n/).slice(0, 30)) {
    const match = line.match(/^\s*(?:[-*+]\s+)?(?:>\s+)?(?:\*\*|__)?\s*(项目根目录|项目目录|工作目录|仓库|project_root|project|workspace|cwd|项目)\s*(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(.+?)\s*$/i);
    if (!match) continue;
    const value = cleanFieldValue(match[2]);
    if (value) return value;
  }
  return '';
}

function projectLabelForValue(value, projects) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const normalized = slash(raw).replace(/\/+$/, '');
  for (const project of projects ?? []) {
    if (!project?.root) continue;
    const root = pathKey(slash(String(project.root)).replace(/\/+$/, ''));
    const candidate = pathKey(normalized);
    if (candidate === root || candidate.startsWith(root + '/')) {
      return project.name || path.basename(slash(String(project.root)));
    }
  }
  if (/[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw) || raw.startsWith('~')) {
    const base = path.posix.basename(slash(raw).replace(/\/+$/, ''));
    return base || raw;
  }
  return raw;
}

function containsProjectRoot(text, root) {
  let index = text.indexOf(root);
  while (index !== -1) {
    const next = text[index + root.length] ?? '';
    if (!next || HANDOFF_ROOT_BOUNDARY.test(next)) return true;
    index = text.indexOf(root, index + 1);
  }
  return false;
}

/**
 * Attribute a handoff document to a project by registered-root mention. Only a
 * unique mention counts; zero or several registered roots stay unattributed.
 */
function mentionedProject(markdown, projects) {
  const text = pathKey(slash(String(markdown ?? '')));
  let matched = null;
  let count = 0;
  for (const project of projects ?? []) {
    if (!project?.root) continue;
    const root = pathKey(slash(String(project.root)).replace(/\/+$/, ''));
    if (!root || !containsProjectRoot(text, root)) continue;
    count += 1;
    if (count > 1) return null;
    matched = project;
  }
  return matched ? (matched.name || path.basename(slash(String(matched.root)))) : null;
}

function handoffProject(head, content, projects) {
  const explicit = explicitHandoffProject(head);
  if (explicit) return projectLabelForValue(explicit, projects);
  return mentionedProject(content, projects);
}

/**
 * Build the discovery record for one candidate handoff Markdown file, or null
 * when it is not a handoff document or its canonical location moved away from
 * `expectedParentKey` (symlinks must not smuggle files in from elsewhere).
 * `idName` is the id payload after the `auto:` prefix, e.g. `a.md` in the temp
 * root or `scratch/a.md` one directory deep.
 */
async function tempHandoffEntry(file, idName, name, projects, expectedParentKey) {
  let head;
  try {
    head = await readFileHead(file);
  } catch {
    return null;
  }
  if (!isHandoffMarkdown(name, head)) return null;
  let content;
  let stat;
  let canonical;
  try {
    stat = await fs.stat(file);
    canonical = await fs.realpath(file);
    content = await readTextDocument(file);
  } catch {
    return null;
  }
  if (!stat.isFile() || pathKey(path.dirname(canonical)) !== expectedParentKey) return null;
  const fallback = name.replace(/\.md$/i, '');
  return {
    id: 'auto:' + idName,
    file: canonical,
    title: handoffTitle(content, fallback),
    date: handoffDate(content, name, stat),
    project: handoffProject(head, content, projects),
    source: 'auto',
    exists: true,
    mtimeMs: stat.mtimeMs,
  };
}

/**
 * Return true when the target is a handoff Markdown file in the given
 * temporary directory, at its root or one directory deep. Used by the desktop
 * path whitelist.
 * @param {string} file
 * @param {{ dir?: string }} [options]
 */
export async function isTempHandoffFile(file, { dir = os.tmpdir() } = {}) {
  const candidate = String(file ?? '');
  if (!candidate) return false;
  let canonical;
  let root;
  try {
    [canonical, root] = await Promise.all([fs.realpath(candidate), fs.realpath(dir)]);
  } catch {
    return false;
  }
  if (!markdownFile.test(canonical)) return false;
  let stat;
  try {
    stat = await fs.stat(canonical);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  const rootKey = pathKey(root);
  const parentKey = pathKey(path.dirname(canonical));
  if (parentKey !== rootKey && pathKey(path.dirname(parentKey)) !== rootKey) return false;
  const name = path.basename(canonical);
  if (handoffFilenameMatches(name)) return true;
  try {
    return isHandoffMarkdown(name, await readFileHead(canonical));
  } catch {
    return false;
  }
}

// Auto-discovered ids carry the path relative to the temporary directory: one
// segment for root files, two for files one directory deep. Segments exclude
// Windows-reserved characters so reconstruction can never escape the root.
const HANDOFF_ID_SEGMENT = /^[^\\/:*?"<>|\0-\x1f]+$/;

/**
 * Map an auto-discovered handoff id (`auto:<name>` or
 * `auto:<subdir>/<name>`) back to its candidate path inside the temporary
 * directory. Returns null for malformed ids.
 */
export function tempHandoffPathFromId(id, { dir = os.tmpdir() } = {}) {
  const value = String(id ?? '');
  if (!value.startsWith('auto:')) return null;
  const parts = value.slice('auto:'.length).split('/');
  if (parts.length > 2) return null;
  if (parts.some(part => part === '.' || part === '..' || !HANDOFF_ID_SEGMENT.test(part))) return null;
  return path.join(dir, ...parts);
}

/**
 * Discover handoff documents in the OS temporary directory, at its root and
 * one directory deep: regular Markdown files carrying the handoff skill's
 * suggested-skills anchor, explicit handoff header metadata, or strong
 * filename/H1 keywords. Metadata (title, date, project attribution) is parsed
 * for each match; unreadable or oversized files and unreadable directories
 * are skipped. Agents often
 * write handoff docs into their own scratch folder (e.g.
 * `%TEMP%/assess-spec-123/matt-deck-handoff.md`), so the extra level keeps
 * those visible while deeper levels stay unscanned to keep discovery cheap;
 * symlinked directories are skipped so entries never leak in from outside.
 * @param {{ dir?: string, projects?: Array<{ name?: string, root?: string }> }} [options]
 */
export async function discoverTempHandoffs({ dir = os.tmpdir(), projects = [] } = {}) {
  let root;
  try {
    root = await fs.realpath(dir);
  } catch {
    return [];
  }
  const rootKey = pathKey(root);
  const dirents = await entries(root);
  const results = [];
  for (const dirent of dirents) {
    if (!dirent.isFile() || !markdownFile.test(dirent.name)) continue;
    const entry = await tempHandoffEntry(path.join(root, dirent.name), dirent.name, dirent.name, projects, rootKey);
    if (entry) results.push(entry);
  }
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.isSymbolicLink()) continue;
    const subdir = path.join(root, dirent.name);
    let children;
    try {
      children = await entries(subdir);
    } catch {
      continue; // Scratch folders can be locked or ACL-restricted; skip them quietly.
    }
    for (const child of children) {
      if (!child.isFile() || !markdownFile.test(child.name)) continue;
      const entry = await tempHandoffEntry(
        path.join(subdir, child.name),
        dirent.name + '/' + child.name,
        child.name,
        projects,
        pathKey(subdir),
      );
      if (entry) results.push(entry);
    }
  }
  return results;
}

export function sections(markdown) {
  const matches = [...markdown.matchAll(/^##\s+(.+)\s*$/gm)];
  return matches.map((match, index) => ({
    title: match[1].trim(),
    body: markdown.slice(match.index + match[0].length, matches[index + 1]?.index).trim(),
  }));
}

const FRONTMATTER_BLOCK = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const HEADING_LINE = /^#{1,6}\s/;
const META_LINE = /^\s*(?:\*\*[^*\n]*[:：][^*\n]*\*\*|\*\*[^*\n]+\*\*\s*[:：]|__[^_\n]*[:：][^_\n]*__|__[^_\n]+__\s*[:：])/;
const QUOTE_LINE = /^\s*>/;
const LIST_LINE = /^\s*(?:[-*+]|\d{1,3}[.)])\s/;
const RULE_LINE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const SUMMARY_LIMIT = 140;

function stripInlineMarks(text) {
  return String(text ?? '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/(?<![A-Za-z0-9])_([^_]+)_(?![A-Za-z0-9])/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1');
}

/**
 * Extract the first qualifying paragraph of a spec document as plain text.
 * Qualifying paragraphs exclude frontmatter, headings, **field:** meta lines,
 * quotes, list items and horizontal rules; inline marks are stripped (links
 * keep their text), whitespace is collapsed and the result is truncated to
 * about 140 characters with a trailing ellipsis. Returns undefined when no
 * qualifying paragraph exists.
 */
export function extractSpecSummary(markdown) {
  const body = String(markdown ?? '').replace(FRONTMATTER_BLOCK, '');
  const candidates = [];
  let paragraph = [];
  for (const line of body.split(/\r?\n/)) {
    const qualifies = line.trim() && !HEADING_LINE.test(line) && !META_LINE.test(line)
      && !QUOTE_LINE.test(line) && !LIST_LINE.test(line) && !RULE_LINE.test(line);
    if (qualifies) {
      paragraph.push(line.trim());
    } else if (paragraph.length) {
      candidates.push(paragraph.join('\n'));
      paragraph = [];
    }
  }
  if (paragraph.length) candidates.push(paragraph.join('\n'));
  for (const candidate of candidates) {
    const text = stripInlineMarks(candidate).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    return text.length > SUMMARY_LIMIT ? text.slice(0, SUMMARY_LIMIT).trimEnd() + '…' : text;
  }
  return undefined;
}

function formatLocalDate(ms) {
  const date = new Date(ms);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Resolve a spec document's creation date as YYYY-MM-DD: the frontmatter
 * `created` field wins (its date part taken verbatim), then file birthtime,
 * falling back to mtime when birthtime is zero or later than mtime (abnormal
 * platform behavior). Returns undefined when nothing usable exists.
 */
export function resolveSpecCreated(markdown, stat) {
  const frontmatter = String(markdown ?? '').match(FRONTMATTER_BLOCK)?.[0];
  const created = frontmatter?.match(/^\s*created\s*:\s*"?([^"\r\n]+?)"?\s*$/im)?.[1];
  const datePart = created?.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  if (datePart) return datePart;
  const birth = Number(stat?.birthtimeMs ?? 0);
  const mtime = Number(stat?.mtimeMs ?? 0);
  const stamp = birth > 0 && birth <= mtime ? birth : mtime;
  if (!Number.isFinite(stamp) || stamp <= 0) return undefined;
  return formatLocalDate(stamp);
}

function isNoneBlocker(text) {
  const cleaned = text.trim().replace(/^[-*]\s+/, '').replace(/^[`*_~]+|[`*_~]+$/g, '').trim();
  if (!cleaned) return false;
  if (/^[-–—]+\s*$/.test(cleaned)) return true;
  if (/^[（(【\[]?\s*(?:none|n\/a)(?:\s*[）)\]】])?(?=$|[\s,，、;；。.（(—:：])/i.test(cleaned)) return true;
  if (/^[（(【\[]?\s*(?:暂无|无)(?:阻塞|依赖|前置)?(?:\s*[）)\]】])?(?=$|[\s,，、;；。.（(—:：])/i.test(cleaned)) return true;
  return false;
}

function extractBlockerIds(clause) {
  const ids = new Set();
  for (const match of clause.matchAll(/\]\((?:[^)]*\/)?(\d+)(?:[_-][^)]*)?\.md(?:#[^)]*)?\)/gi)) {
    ids.add(String(Number(match[1])));
  }
  const withoutLinks = clause.replace(/\[[^\]]*\]\([^)]*\)/g, ' ');
  for (const match of withoutLinks.matchAll(/[（(]([^()（）]+)[)）]/g)) {
    const inner = match[1].trim();
    const listPrefix = inner.match(/^(?:(?:ticket|issue)\s+)?#?(\d+(?:\s*[,，、/]\s*#?\d+)*)(?=$|\s*[,，、/:：])/i);
    if (listPrefix) {
      for (const number of listPrefix[1].matchAll(/\d+/g)) ids.add(String(Number(number[0])));
    }
    for (const hash of inner.matchAll(/#(\d+)(?=$|[\s,，、;；:：])/g)) {
      ids.add(String(Number(hash[1])));
    }
  }
  for (const match of withoutLinks.matchAll(/(?:^|[\s,，、;；(（\[【:：/])#(\d+)(?=$|[\s,，、;；)）\]】。.—–\-:：])/g)) {
    ids.add(String(Number(match[1])));
  }
  for (const segment of withoutLinks.split(/[,，、;；]/)) {
    const leading = segment.match(/^\s*(?:[-*]\s*)?[*_`]*?(?:(?:ticket|issue)\s+)?#?(\d+)[*_`]*(?=$|[\s（(—–:：.]|-(?!\d))/i)?.[1];
    if (leading) ids.add(String(Number(leading)));
  }
  return [...ids];
}

function parseBlockers(blockers) {
  const clauses = blockers.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!clauses.length) return { blockerIds: [], unresolvedDependency: false };
  const ids = new Set();
  let unresolvedDependency = false;
  for (const clause of clauses) {
    if (isNoneBlocker(clause)) continue;
    const found = extractBlockerIds(clause);
    for (const id of found) ids.add(id);
    if (!found.length) unresolvedDependency = true;
  }
  return { blockerIds: [...ids], unresolvedDependency };
}

export function issueRecord(content, filename, relative, mtime, isMap, statusMap = null) {
  const sourceRevision = createHash('sha256').update(content, 'utf8').digest('hex');
  content = content.replace(/^\uFEFF/, '');
  const status = field(content, 'Status');
  const statusToken = status.replace(/\s*[（(].*$/, '').trim();
  const mappedStatus = statusToken ? statusMap?.get(statusToken.toLowerCase()) : undefined;
  const canonicalStatus = mappedStatus ?? statusToken;
  const issueSections = sections(content);
  const blockers = field(content, 'Blocked by') || issueSections.find(section => /^blocked by$/i.test(section.title))?.body || '';
  const { blockerIds, unresolvedDependency } = parseBlockers(blockers);
  const type = field(content, 'Type');
  const criteriaSections = issueSections.filter(section => /^(?:验收标准|验收条件|验收准则|验收要求|acceptance criteria|acceptance requirements|acceptance checklist)$/i.test(section.title));
  const criteriaSource = criteriaSections.length ? criteriaSections.map(section => section.body).join('\n') : content.split(/^##\s+/m)[0];
  const checkbox = [...criteriaSource.matchAll(/^[ \t]*[-*]\s+\[([ xX])\][ \t]+(.*)$/gm)];
  // Each acceptance criterion with its checked state: the dock detail and the
  // query command list them verbatim so a dispatching agent can verify every
  // condition without re-reading the source.
  const criteriaItems = checkbox.map(match => ({ text: match[2].trim(), done: match[1] !== ' ' }));
  const criteriaDone = checkbox.length > 0 && checkbox.every(match => match[1] !== ' ');
  const progressNote = field(content, '(?:Progress|进度|进展)');
  const legacySection = issueSections.find(section => /^(待人工验收|待用户验收|待确认验收|human acceptance required)$/i.test(section.title));
  const request = legacySection?.body
    || field(content, '(?:待人工验收|Human acceptance required)');
  const plannedSection = issueSections.find(section => /^(?:需人工验收|human acceptance)$/i.test(section.title));
  const plannedRequest = plannedSection?.body || field(content, '(?:需人工验收|Human Acceptance)');
  const positive = value => Boolean(value && !/^(?:no|none|false|无|否|不需要|不需|无需|不必)(?:人工验收)?(?:[。．.,，、\s]|$)/i.test(value.trim()));
  const legacyRequest = Boolean(legacySection ? !legacySection.body || positive(legacySection.body) : positive(request));
  const requiresHumanAcceptance = Boolean(review.test(canonicalStatus) || legacyRequest || (plannedSection ? !plannedSection.body || positive(plannedSection.body) : positive(plannedRequest)));
  const isTerminal = terminal.test(canonicalStatus);
  const isNoWork = noWork.test(canonicalStatus);
  const acceptance = Boolean((review.test(canonicalStatus) || legacyRequest || (requiresHumanAcceptance && criteriaDone)) && !isTerminal && !isNoWork);
  const acceptanceRequest = [request, plannedRequest]
    .map(value => value.trim())
    .find(value => positive(value) && !/^(?:是|yes|true)$/i.test(value)) ?? '';
  const decisionRequest = issueSections.find(section => /^(待拍板|待用户拍板|待拍板确认|decision required|needs decision)$/i.test(section.title))?.body
    || field(content, '(?:待拍板|Decision required)');
  const decision = Boolean(decisionRequest && !/^(no|none|无|否|不需要|无需)(?:[。.\s]|$)/i.test(decisionRequest)
    && !isTerminal && !isNoWork);
  const autoCompleted = criteriaDone && !requiresHumanAcceptance && !decision
    && !isNoWork && !/^(?:ready-for-human|blocked|已阻塞|有阻塞)$/i.test(canonicalStatus);
  // The human requirement as written in the record (验收 or 拍板 section body):
  // surfaced by the overview 等人处理 entry and the issue detail so the maintainer
  // can read the requested action without opening the source. Empty when the
  // record names no concrete requirement.
  const requestText = String(acceptance ? acceptanceRequest : decision ? decisionRequest ?? '' : '').trim();
  const record = {
    id: String(Number(filename.match(/^\d+/)?.[0] || 0)),
    name: heading(content, filename), path: relative, mtime, status, type,
    kind: isMap && /^(research|prototype|grilling|task)$/i.test(type) ? 'exploration' : 'implementation',
    blockerIds, blockers, unresolvedDependency,
    complete: isTerminal || autoCompleted, cancelled: isNoWork, active: active.test(canonicalStatus),
    ready: ready.test(canonicalStatus), acceptance, decision, requiresHumanAcceptance, acceptanceRequest, sourceRevision,
    progressNote, criteriaDone, requestText,
    criteria: { checked: checkbox.filter(match => match[1] !== ' ').length, total: checkbox.length },
    criteriaItems,
  };
  if (canonicalStatus && canonicalStatus !== status) record.canonicalStatus = canonicalStatus;
  return record;
}

export function resolveDependencies(issues) {
  const byId = new Map(issues.map(issue => [issue.id, issue]));
  function reachesSelf(id, target, visited) {
    if (id === target) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    return (byId.get(id)?.blockerIds ?? []).some(next => reachesSelf(next, target, visited));
  }
  // Use the same completion judgment for a ticket and its downstream work.
  const isDone = issue => issue.complete;
  for (const issue of issues) {
    issue.waiting = issue.blockerIds.filter(id => byId.has(id) && !isDone(byId.get(id)));
    issue.unknown = issue.blockerIds.filter(id => !byId.has(id));
    issue.cyclic = issue.blockerIds.some(id => reachesSelf(id, issue.id, new Set()));
    const { checked = 0, total = 0 } = issue.criteria ?? {};
    const partialCriteria = checked > 0 && checked < total;
    issue.progressing = Boolean(issue.ready && !issue.complete && !issue.criteriaDone && !issue.active
      && (issue.progressNote?.trim() || partialCriteria));
    issue.progressReason = !issue.progressing ? ''
      : issue.progressNote?.trim() ? '进度回执：' + issue.progressNote.trim()
      : '验收勾选 ' + checked + '/' + total + ' 项';
    issue.actionable = issue.ready && !issue.acceptance && !issue.decision && !issue.waiting.length
      && !issue.unknown.length && !issue.unresolvedDependency && !issue.cyclic && !issue.progressing;
  }
}

// `boundary`, where a helper accepts it, is the authorization context of the
// project root (see `resolveAuthorizedRoots`); without one only the project's
// real root is readable.
async function document(root, relative, boundary = null) {
  try {
    const file = await fileInside(root, relative, { boundary });
    return { path: slash(relative), name: heading(await readMarkdown(file), path.basename(file, '.md')), mtime: (await fs.stat(file)).mtimeMs };
  } catch {
    return null;
  }
}

/**
 * Read one language file once and derive both its listed-document record and
 * its glossary record from the same content, so the scan never reads a
 * language file twice. Returns null when the file cannot be read, which keeps
 * a registered but missing language file out of both records.
 */
async function glossaryDocument(root, relative, boundary = null) {
  try {
    const file = await fileInside(root, relative, { boundary });
    const [content, stat] = await Promise.all([readMarkdown(file), fs.stat(file)]);
    const name = heading(content, path.basename(file, '.md'));
    return {
      doc: { path: slash(relative), name, mtime: stat.mtimeMs },
      glossary: { path: slash(relative), name, ...parseGlossary(content) },
    };
  } catch {
    return null;
  }
}

async function readOptionalDoc(root, relative, boundary = null) {
  try {
    return await readMarkdown(await fileInside(root, relative, { boundary }));
  } catch {
    return null;
  }
}

function isNonTrackerDir(dir) {
  return !dir || dir === '.' || dir === '.agentic-dev' || dir.startsWith('.agentic-dev/')
    || dir === 'docs/adr' || dir.endsWith('/docs/adr')
    || dir === 'docs/agents' || dir === 'docs/hardware'
    || dir === '.out-of-scope' || dir.startsWith('.out-of-scope/');
}

function addTrackerRoot(targetSet, rawDir) {
  const normalized = normalizeRelDir(rawDir);
  if (!normalized || isNonTrackerDir(normalized)) return;
  targetSet.add(normalized);
}

const SIDE_DIR_KEY_PATTERNS = [
  ['inbox', /^(?:收件箱(?:目录|路径)?|待分流(?:目录|路径)?|inbox(?:[\s_-]?dir)?)$/i],
  ['bugs', /^(?:缺陷(?:目录|路径)?|故障(?:目录|路径)?|bug(?:s)?(?:[\s_-]?dir)?)$/i],
  ['taskBoard', /^(?:任务面板(?:文件|路径)?|任务看板(?:文件|路径)?|task[\s_-]?board(?:[\s_-]?file)?)$/i],
  ['tasks', /^(?:任务(?:目录|路径)?|进度(?:目录|追踪|路径)?|task(?:s)?(?:[\s_-]?dir)?)$/i],
  ['knowledge', /^(?:知识(?:库|目录|路径)?|调研(?:目录|路径)?|知识与调研(?:目录|路径)?|知识与日志(?:目录|路径)?|知识源|knowledge(?:[\s_-]?dirs?)?|research(?:[\s_-]?dirs?)?|wiki(?:[\s_-]?dirs?)?)$/i],
];
const TASK_BOARD_PROSE_KEYWORD = /(?:任务面板|任务看板|\btask[\s_-]?board\b)/i;
const TRACKER_ROOT_LINE_RE = /(tracker|plan|scratch|spec|issue|规格|票据|计划|跟踪)/i;
const SIDE_DIR_PROSE_KEYWORDS = [
  ['inbox', /(?:收件箱|待分流|\binbox\b)/i],
  ['bugs', /(?:缺陷|故障|\bbugs?\b)/i],
  ['tasks', /(?:任务目录|进度目录|进度追踪|\btasks?[\s_-]?dir\b)/i],
  ['knowledge', /(?:知识库|知识目录|知识与调研|调研目录|调研文档|调研报告|\bknowledge\b|\bresearch\b)/i],
];
const TASK_BOARD_FILENAME_RE = /(?:^|\/)(?:_?taskboard|tasks)\.md$/i;
const PLACEHOLDER_PATH_RE = /[<>{}*]/;

function addDeclaredRelDir(targetSet, rawDir) {
  const cleaned = String(rawDir ?? '').trim();
  if (!cleaned || PLACEHOLDER_PATH_RE.test(cleaned) || markdownFile.test(cleaned)) return;
  const normalized = normalizeRelDir(cleaned);
  if (!normalized || normalized === '.') return;
  targetSet.add(normalized);
}

function addDeclaredTaskBoard(boardSet, tasksSet, rawFile, baseDir = '') {
  const cleaned = String(rawFile ?? '').trim();
  if (!cleaned || PLACEHOLDER_PATH_RE.test(cleaned)) return;
  const resolved = resolveDocLink(baseDir, cleaned);
  if (!resolved) return;
  boardSet.add(resolved);
  const parent = path.posix.dirname(resolved);
  if (parent && parent !== '.') tasksSet.add(parent);
}

function classifySideDirKey(rawKey) {
  const key = String(rawKey ?? '').trim().replace(/[`*_]/g, '').replace(/[（(][^）)]*[）)]/g, '').trim();
  for (const [kind, pattern] of SIDE_DIR_KEY_PATTERNS) {
    if (pattern.test(key)) return kind;
  }
  return null;
}

function inferSideDirKindFromPath(relDir) {
  const segments = relDir.toLowerCase().split('/');
  const last = segments.at(-1) ?? '';
  if (last === 'inbox' || segments.includes('inbox')) return 'inbox';
  if (last === 'bugs' || last === 'bug' || segments.includes('bugs')) return 'bugs';
  if (last === 'tasks' || segments.includes('tasks')) return 'tasks';
  if (last === 'knowledge' || last === 'research' || last === 'logs' || last === 'wiki') return 'knowledge';
  return null;
}

function extractPathsFromValue(value) {
  const tokens = [];
  for (const match of value.matchAll(/`([^`\r\n]+)`/g)) {
    tokens.push({ raw: match[1].trim(), isLink: false });
  }
  for (const match of value.matchAll(/\]\(([^)\r\n]+)\)/g)) {
    tokens.push({ raw: match[1].trim(), isLink: true });
  }
  if (!tokens.length) {
    for (const part of value.split(/[,，、;；]/)) {
      const cleaned = part.trim().replace(/^["'“”]+|["'“”]+$/g, '').replace(/[。.]$/, '').trim();
      if (!cleaned || /\s/.test(cleaned)) continue;
      tokens.push({ raw: cleaned, isLink: false });
    }
  }
  return tokens;
}

function recordSideToken(kind, token, dirs) {
  const { raw, isLink } = token;
  if (!raw) return;
  const placeholderProgress = raw.match(/^([a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*)\/(?:<[^>\r\n]+>|\{[^{}\r\n]+\}|\[[^\]\r\n]+\]|\*)\/progress\.md$/i);
  if (placeholderProgress) {
    addDeclaredRelDir(dirs.tasks, placeholderProgress[1]);
    return;
  }
  if (kind === 'taskBoard' || (kind === 'tasks' && TASK_BOARD_FILENAME_RE.test(raw))) {
    if (markdownFile.test(raw)) {
      addDeclaredTaskBoard(dirs.taskBoard, dirs.tasks, raw, isLink ? 'docs/agents' : '');
      return;
    }
  }
  if (markdownFile.test(raw)) return;
  if (kind === 'inbox' || kind === 'bugs' || kind === 'tasks' || kind === 'knowledge') {
    const resolved = isLink ? resolveDirLink('docs/agents', raw) : raw;
    if (resolved) addDeclaredRelDir(dirs[kind], resolved);
  }
}

/**
 * Parse `docs/agents/issue-tracker.md` for declared tracker roots, roadmaps and side-channel dirs.
 */
export function parseIssueTrackerDoc(markdown) {
  const text = slash(String(markdown ?? ''));
  const trackerRoots = new Set();
  const roadmaps = new Set();
  const dirs = {
    inbox: new Set(),
    bugs: new Set(),
    tasks: new Set(),
    taskBoard: new Set(),
    knowledge: new Set(),
  };

  // 1. Placeholder paths like `docs/plan/<effort>/spec.md`, `.scratch/<feature>/issues/`,
  //    or `work/tasks/<feature>/progress.md`
  for (const match of text.matchAll(/([a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*)\/(?:<[^>\r\n]+>|\{[^{}\r\n]+\}|\[[^\]\r\n]+\]|\*)\/([^\s`'"()（）]*)/g)) {
    const tail = match[2] || '';
    if (/progress\.md/i.test(tail)) {
      addDeclaredRelDir(dirs.tasks, match[1]);
      continue;
    }
    addTrackerRoot(trackerRoots, match[1]);
  }

  // 2. Concrete `.../issues` directories
  for (const match of text.matchAll(/([a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*)\/issues(?:\/|(?=$|[\s`'"()（）,，。]))/g)) {
    if (/[<>{}*]/.test(match[1])) continue;
    addTrackerRoot(trackerRoots, match[1]);
  }

  // 3. Markdown links & explicit roadmap.md references
  for (const match of text.matchAll(/\]\(([^)\r\n]+)\)/g)) {
    const resolved = resolveDocLink('docs/agents', match[1]);
    if (resolved && /(?:^|\/)roadmap\.md$/i.test(resolved) && !isNonTrackerDir(path.posix.dirname(resolved))) {
      roadmaps.add(resolved);
      const parent = path.posix.dirname(resolved);
      if (parent !== '.') addTrackerRoot(trackerRoots, parent);
    }
  }
  for (const match of text.matchAll(/(?:^|[\s`('"\[])((?:[a-zA-Z0-9._-]+\/)*roadmap\.md)(?=$|[\s`)'"\]#（(,，。])/gim)) {
    const resolved = resolveDocLink('', match[1]);
    if (resolved && !isNonTrackerDir(path.posix.dirname(resolved))) {
      roadmaps.add(resolved);
      const parent = path.posix.dirname(resolved);
      if (parent !== '.') addTrackerRoot(trackerRoots, parent);
    }
  }

  // 4. Side-channel directory declarations (key-value lines and keyword-annotated prose lines)
  const sideKeyLines = new Set();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = line.match(/^\s*(?:[-*+]\s+)?(?:>\s+)?(?:\*\*|__)?\s*([^:：\r\n]+?)\s*(?:\*\*|__)?\s*[:：]\s*(.+?)\s*$/);
    const kvKind = kv ? classifySideDirKey(kv[1]) : null;
    if (kvKind) {
      sideKeyLines.add(i);
      for (const token of extractPathsFromValue(kv[2])) {
        recordSideToken(kvKind, token, dirs);
      }
      continue;
    }

    // Prose / bullet line: extract explicit taskBoard `.md` files and keyword-matched backticked dirs.
    for (const match of line.matchAll(/`([^`\r\n]+\.md)`/gi)) {
      const candidate = match[1].trim();
      if (TASK_BOARD_FILENAME_RE.test(candidate) || TASK_BOARD_PROSE_KEYWORD.test(line)) {
        addDeclaredTaskBoard(dirs.taskBoard, dirs.tasks, candidate);
      }
    }
    const lineKinds = SIDE_DIR_PROSE_KEYWORDS
      .filter(([, pattern]) => pattern.test(line))
      .map(([kind]) => kind);
    if (lineKinds.length) {
      const hasTrackerRootKeyword = TRACKER_ROOT_LINE_RE.test(line);
      for (const match of line.matchAll(/`([a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*)\/?`/g)) {
        const raw = match[1].trim();
        if (markdownFile.test(raw) || PLACEHOLDER_PATH_RE.test(raw)) continue;
        const normalized = normalizeRelDir(raw);
        if (!normalized || normalized === '.') continue;
        if (lineKinds.length === 1 && !hasTrackerRootKeyword) {
          dirs[lineKinds[0]].add(normalized);
        } else {
          const inferred = inferSideDirKindFromPath(normalized);
          if (inferred && lineKinds.includes(inferred)) dirs[inferred].add(normalized);
        }
      }
    }
  }

  const sideChannelDirs = new Set([...dirs.inbox, ...dirs.bugs, ...dirs.tasks, ...dirs.knowledge]);

  // 5. Backticked explicit directories on lines declaring tracker/plan/spec/issue roots
  //    and ASCII tree blocks (`docs/plan/` followed by `├── roadmap.md` / `└── <effort>/`)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!sideKeyLines.has(i) && TRACKER_ROOT_LINE_RE.test(line)) {
      for (const match of line.matchAll(/`([a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*)\/`/g)) {
        const normalized = normalizeRelDir(match[1]);
        if (normalized && sideChannelDirs.has(normalized)) continue;
        addTrackerRoot(trackerRoots, match[1]);
      }
    }
    const treeHeader = line.match(/^\s*([a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*)\/\s*(?:#.*)?$/)?.[1];
    if (treeHeader) {
      let hasTrackerChild = false;
      let hasRoadmap = false;
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j];
        if (!/^\s*[├└│]/.test(next)) break;
        if (/(?:roadmap\.md|spec\.md|map\.md|issues\/|<[^>\r\n]+>)/i.test(next)) hasTrackerChild = true;
        if (/^[├└]──\s*roadmap\.md(?:\s|$|#)/i.test(next.trim())) hasRoadmap = true;
      }
      if (hasTrackerChild && !isNonTrackerDir(normalizeRelDir(treeHeader))) {
        addTrackerRoot(trackerRoots, treeHeader);
        if (hasRoadmap) roadmaps.add(normalizeRelDir(treeHeader) + '/roadmap.md');
      }
    }
  }

  return {
    trackerRoots: [...trackerRoots],
    roadmaps: [...roadmaps],
    dirs: {
      inbox: [...dirs.inbox],
      bugs: [...dirs.bugs],
      tasks: [...dirs.tasks],
      taskBoard: [...dirs.taskBoard],
      knowledge: [...dirs.knowledge],
    },
  };
}

function extractMarkdownLinksAndPaths(markdown, baseDir = '') {
  const text = slash(String(markdown ?? ''));
  const files = new Set();
  for (const match of text.matchAll(/\]\(([^)\r\n]+)\)/g)) {
    const resolved = resolveDocLink(baseDir, match[1]);
    if (resolved && !resolved.startsWith('.agentic-dev/')) files.add(resolved);
  }
  for (const match of text.matchAll(/`([^`\r\n]+\.md)`/gi)) {
    const candidate = match[1].trim();
    const resolved = candidate.startsWith('./') || candidate.startsWith('../')
      ? resolveDocLink(baseDir, candidate)
      : resolveDocLink('', candidate);
    if (resolved && !resolved.startsWith('.agentic-dev/')) files.add(resolved);
  }
  return [...files];
}

/**
 * Parse `docs/agents/domain.md` for declared domain vocabulary files and ADR directories.
 */
export function parseDomainDoc(markdown) {
  const text = slash(String(markdown ?? ''));
  const domainFiles = new Set(extractMarkdownLinksAndPaths(text, 'docs/agents'));
  const adrDirs = new Set();
  for (const match of text.matchAll(/(?:^|[\s`('"\[])((?:[a-zA-Z0-9._-]+\/)*docs\/adr)\/?(?=$|[\s`)'"\]#（(,，。])/gim)) {
    const normalized = normalizeRelDir(match[1]);
    if (normalized && !normalized.startsWith('.agentic-dev/')) adrDirs.add(normalized);
  }
  return { domainFiles: [...domainFiles], adrDirs: [...adrDirs] };
}

/**
 * Parse `docs/agents/triage-labels.md` for custom Status: -> canonical role mappings.
 */
export function parseTriageLabelsDoc(markdown) {
  const statusMap = new Map();
  const cleanCell = cell => cell.trim().replace(/^[`*_]+|[`*_]+$/g, '').trim();
  for (const line of String(markdown ?? '').split(/\r?\n/)) {
    const row = line.match(/^\s*\|(.+?)\|?\s*$/)?.[1];
    if (!row) continue;
    const cells = row.split('|').map(cleanCell);
    if (cells.length < 2 || /^[-:]+$/.test(cells[0])) continue;
    const role = ROLE_ALIASES.get(cells[0].toLowerCase());
    if (!role) continue;
    const localValue = cells[1];
    if (!localValue || /[<>{}]/.test(localValue)) continue;
    statusMap.set(localValue.toLowerCase(), role);
  }
  return statusMap;
}

/**
 * Build the config check report of one project from the parsed tracker, triage
 * and domain configs. Pure: `existing` holds the declared paths the caller
 * found on disk, so a path that failed the probe simply reads as missing.
 * Levels follow the effect on the scan: `error` only when a status-word table
 * leaves canonical roles unmapped, which distorts how statuses are read. A
 * path the config names that is missing from disk only leaves the scan reading
 * less, so it is `info`, like a missing config file. `ok` otherwise. Each
 * result names the related files a maintainer would open, limited to files
 * that exist. Nothing is repaired here.
 *
 * `blockedMounts` names the directory links the path boundary stopped: each
 * `{ mount, target, files }` lists the project-relative paths that exist on
 * disk but could not be read. Those paths count as present, so no result calls
 * them missing; the `links` group says why they were not read instead. The
 * group exists only when a link was stopped.
 */
export function buildConfigCheck({
  tracker = null,
  statusMap = null,
  domain = null,
  discoveredDomainFiles = [],
  overrideRoots = [],
  entryRules = [],
  existing = new Set(),
  blockedMounts = [],
} = {}) {
  const item = (level, message, files = []) => ({ level, message, files });
  const quoted = values => values.map(value => '`' + value + '`').join('、');
  const onDisk = paths => paths.filter(file => existing.has(file));
  const blocked = new Set(blockedMounts.flatMap(mount => mount.files ?? []));
  const trackerFile = tracker ? CONFIG_CHECK_FILES.tracker : '';
  const triageFile = statusMap ? CONFIG_CHECK_FILES.triage : '';
  const domainFile = domain ? CONFIG_CHECK_FILES.domain : '';
  // Where specs and tickets are scanned when the config names no directory. An
  // override in the project registration replaces that default, so it is not promised then.
  const defaultScanNote = overrideRoots.length ? '' : '，按约定目录 `.scratch` 扫描规格与票据';

  const trackerItems = [];
  if (!tracker) {
    if (!blocked.has(CONFIG_CHECK_FILES.tracker)) {
      trackerItems.push(item('info', '未找到任务跟踪配置 ' + quoted([CONFIG_CHECK_FILES.tracker]) + defaultScanNote));
    }
  } else {
    const roots = tracker.trackerRoots ?? [];
    const missingRoots = roots.filter(root => !existing.has(root) && !blocked.has(root));
    trackerItems.push(
      item('ok', '已读取任务跟踪配置', [trackerFile]),
      !roots.length
        ? item('ok', '任务跟踪配置未声明跟踪目录' + defaultScanNote, [trackerFile])
        : missingRoots.length
          ? item('info', '任务跟踪配置声明的跟踪目录不存在：' + quoted(missingRoots), [trackerFile])
          : item('ok', '任务跟踪配置声明的跟踪目录均存在：' + quoted(roots), [trackerFile]),
    );
  }

  const triageItems = [];
  if (!statusMap) {
    if (!blocked.has(CONFIG_CHECK_FILES.triage)) {
      triageItems.push(item('info', '未找到状态词配置 ' + quoted([CONFIG_CHECK_FILES.triage]) + '，条目状态按规范状态词识别'));
    }
  } else {
    const mappedRoles = new Set(statusMap.values());
    const missingRoles = TRIAGE_ROLE_LABELS.filter(([role]) => !mappedRoles.has(role)).map(([, label]) => label);
    triageItems.push(
      item('ok', '已读取状态词配置', [triageFile]),
      missingRoles.length
        ? item('error', '状态词表未覆盖' + missingRoles.map(label => '「' + label + '」').join('') + '角色，这些角色的本地状态词不会映射为规范状态', [triageFile])
        : item('ok', '待分流、待信息、可实施、待人工、不受理五个规范状态角色映射齐全', [triageFile]),
    );
  }

  // One result for the declared paths of one kind, when any are declared. A
  // path missing from disk never distorts the scan, so it is a hint.
  const presenceCheck = (targets, present, missing, files) => {
    if (!targets.length) return [];
    const absent = targets.filter(target => !existing.has(target) && !blocked.has(target));
    return [item(absent.length ? 'info' : 'ok', absent.length ? missing(absent) : present, files)];
  };
  const domainItems = [];
  if (!domain) {
    if (!blocked.has(CONFIG_CHECK_FILES.domain)) {
      domainItems.push(item('info', '未找到领域文档配置 ' + quoted([CONFIG_CHECK_FILES.domain]) + '，语言文件按约定文件名识别'));
    }
  } else {
    const languageFiles = domain.domainFiles ?? [];
    domainItems.push(
      item('ok', '已读取领域文档配置', [domainFile]),
      // The default config template names files a project may never create, so the wording says "mentions".
      ...presenceCheck(
        languageFiles,
        '领域文档配置登记的语言文件均存在',
        absent => '领域文档配置提到但不存在的语言文件：' + quoted(absent) + '（语言文件在首次形成有效内容时创建；若已改名或移动，请更新配置）',
        [domainFile, ...onDisk(languageFiles)],
      ),
      ...presenceCheck(
        domain.adrDirs ?? [],
        '领域文档配置登记的决策目录均存在',
        absent => '领域文档配置登记的决策目录不存在：' + quoted(absent),
        [domainFile],
      ),
    );
  }
  const registered = new Set((domain?.domainFiles ?? []).map(file => file.toLowerCase()));
  const legacyFiles = discoveredDomainFiles.filter(file => LEGACY_DOMAIN_FILENAMES.has(path.posix.basename(slash(file))));
  const unregisteredFiles = legacyFiles.filter(file => !registered.has(file.toLowerCase()));
  if (legacyFiles.length) {
    domainItems.push(unregisteredFiles.length
      ? item('info', '存在历史命名的语言文件而领域文档配置未登记其职责：' + quoted(unregisteredFiles), [...unregisteredFiles, domainFile].filter(Boolean))
      : item('ok', '历史命名的语言文件均已登记职责', [domainFile, ...legacyFiles].filter(Boolean)));
  }

  const overrideItems = [overrideRoots.length
    ? item('info', '项目登记手动指定了跟踪目录：' + quoted(overrideRoots) + '，配置文件的目录声明不参与扫描', trackerFile ? [trackerFile] : [])
    : item('ok', '项目登记未手动指定跟踪目录，以配置文件的目录声明为准')];
  const skillsRules = entryRules.filter(rule => AGENT_SKILLS_HEADING.test(String(rule.content ?? '')));
  overrideItems.push(skillsRules.length
    ? item('ok', '入口规范已含「Agent skills」段', skillsRules.map(rule => rule.file))
    : item('info', '入口规范没有「Agent skills」段', entryRules.map(rule => rule.file)));

  const linkItems = blockedMounts.map(({ mount, target, files = [] }) => ({
    level: 'error',
    message: '目录链接 `' + mount + '` 指向项目外部目录（解析到 `' + target + '`），已被安全边界拦截且尚未授权；受影响配置/文档无法读取',
    files,
    mount,
  }));
  // A group whose every result was dropped by a stopped link is left out, so
  // the report never shows an empty section.
  const groups = [
    { id: 'tracker', label: '任务跟踪', items: trackerItems },
    { id: 'triage', label: '状态词', items: triageItems },
    { id: 'domain', label: '领域文档', items: domainItems },
    { id: 'override', label: '工作台侧覆盖', items: overrideItems },
    ...(linkItems.length ? [{ id: 'links', label: '目录链接', items: linkItems }] : []),
  ].filter(group => group.items.length > 0);
  const count = level => groups.reduce((sum, group) => sum + group.items.filter(entry => entry.level === level).length, 0);
  return {
    summary: { ok: count('ok'), info: count('info'), error: count('error') },
    configFiles: [
      tracker && CONFIG_CHECK_FILES.tracker,
      statusMap && CONFIG_CHECK_FILES.triage,
      domain && CONFIG_CHECK_FILES.domain,
    ].filter(Boolean),
    groups,
  };
}

function shouldSkipWalkDir(name) {
  if (SKIP_WALK_DIRS.has(name)) return true;
  return name.startsWith('.') && name !== '.scratch';
}

function inferSourceRoot(relDir, trackerRoots) {
  const matched = trackerRoots
    .filter(rootRel => relDir === rootRel || relDir.startsWith(rootRel + '/'))
    .sort((a, b) => b.length - a.length)[0];
  if (matched) return matched;
  if (!relDir || relDir === '.') return '.';
  if (path.posix.basename(relDir) === '.scratch') return relDir;
  const scratchMarker = relDir.indexOf('/.scratch/');
  if (scratchMarker !== -1) return relDir.slice(0, scratchMarker + '/.scratch'.length);
  if (relDir.includes('/')) return path.posix.dirname(relDir);
  return '.';
}

// `boundary` is the authorization context of the registered project root the
// real root belongs to: a child directory is walked when its logical path below
// that root and its real path pass `isPathAllowedByRoots`. Without one only
// the real root is walked. The walked set holds the real path of every
// directory entered, compared the way the file system compares paths, so a
// directory reached again through another logical path is not walked twice.
async function discoverDirectoryTree(realRoot, { scanFeatures = true, boundary = null } = {}) {
  const featureDirs = new Set();
  const adrDirs = new Set();
  const domainFiles = new Set();
  const roadmaps = new Set();
  const visited = new Set([pathKey(realRoot)]);

  async function walk(absDir, relDir, depth) {
    const dirEntries = await entries(absDir);
    let hasSpecOrMap = false;
    let hasIssuesDir = false;

    for (const entry of dirEntries) {
      if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower === 'spec.md' || lower === 'map.md') hasSpecOrMap = true;
        else if (lower === 'roadmap.md') roadmaps.add(relDir ? relDir + '/' + entry.name : entry.name);
        else if (DOMAIN_FILENAMES.has(entry.name)) domainFiles.add(relDir ? relDir + '/' + entry.name : entry.name);
      } else if (entry.name === 'issues' && (entry.isDirectory() || entry.isSymbolicLink())) {
        hasIssuesDir = true;
      }
    }

    if (scanFeatures && (hasSpecOrMap || hasIssuesDir)) {
      featureDirs.add(relDir || '.');
    }
    if (relDir === 'docs/adr' || relDir.endsWith('/docs/adr')) {
      adrDirs.add(relDir);
    }

    if (depth >= MAX_WALK_DEPTH) return;

    for (const entry of dirEntries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name === 'issues' || shouldSkipWalkDir(entry.name)) continue;
      if (relDir === 'docs' && entry.name === 'adr') {
        adrDirs.add('docs/adr');
        continue;
      }
      if (relDir.endsWith('/docs') && entry.name === 'adr') {
        adrDirs.add(relDir + '/adr');
        continue;
      }
      const childAbs = path.join(absDir, entry.name);
      const childRel = relDir ? relDir + '/' + entry.name : entry.name;
      let childReal;
      try {
        childReal = await fs.realpath(childAbs);
        if (!isPathAllowedByRoots(childRel, childReal, boundary, { allowMountItself: true }) || !(await fs.stat(childReal)).isDirectory()) continue;
      } catch {
        continue;
      }
      const key = pathKey(childReal);
      if (visited.has(key)) continue;
      visited.add(key);
      await walk(childReal, childRel, depth + 1);
    }
  }

  await walk(realRoot, '', 0);
  return { featureDirs, adrDirs, domainFiles, roadmaps };
}

// The desktop listener must also cover features discovered outside declared
// tracker roots, while keeping unrelated project trees unwatched. `root` is the
// registered project root, so registered mounts are admitted by the real root
// each has on this machine.
export async function discoverFeatureWatchDirs(root, { allowedLinks = [] } = {}) {
  const boundary = await resolveAuthorizedRoots(root, allowedLinks);
  return [...(await discoverDirectoryTree(boundary.realRoot, { boundary })).featureDirs];
}

// One tracker root, explicit or default, scanned two levels deep. `boundary`
// is the authorization context of the project root; without one only the real
// root is readable.
async function scanExplicitTrackerRoot(root, rootRel, featureDirs, roadmaps, boundary = null) {
  let info;
  try {
    info = await dirInside(root, rootRel, { boundary });
  } catch {
    return;
  }
  const context = await boundaryFor(root, [], boundary);
  const visited = new Set([pathKey(info.canonical)]);

  async function walkRoot(absDir, relDir, depth) {
    const dirEntries = await entries(absDir);
    let hasSpecOrMap = false;
    let hasIssuesDir = false;
    for (const entry of dirEntries) {
      if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower === 'spec.md' || lower === 'map.md') hasSpecOrMap = true;
        else if (lower === 'roadmap.md') roadmaps.add(relDir === '.' ? entry.name : relDir + '/' + entry.name);
      } else if (entry.name === 'issues' && (entry.isDirectory() || entry.isSymbolicLink())) {
        hasIssuesDir = true;
      }
    }
    if (hasSpecOrMap || hasIssuesDir) featureDirs.add(relDir);
    if (depth >= 2) return;
    for (const entry of dirEntries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name === 'issues' || shouldSkipWalkDir(entry.name)) continue;
      const childAbs = path.join(absDir, entry.name);
      const nextRel = relDir === '.' ? entry.name : relDir + '/' + entry.name;
      let childReal;
      try {
        childReal = await fs.realpath(childAbs);
        if (!isPathAllowedByRoots(nextRel, childReal, context, { allowMountItself: true }) || !(await fs.stat(childReal)).isDirectory()) continue;
      } catch {
        continue;
      }
      const key = pathKey(childReal);
      if (visited.has(key)) continue;
      visited.add(key);
      await walkRoot(childReal, nextRel, depth + 1);
    }
  }

  await walkRoot(info.canonical, info.relative, 0);
}

// Template sections of a spec document, in display order: the titles of the
// to-spec skill template and the Chinese titles used for specs in practice.
const SPEC_SECTION_HEADINGS = [
  { id: 'stories', label: '用户故事', titles: ['用户故事', 'user stories'] },
  { id: 'testing', label: '测试决策', titles: ['测试决策', 'testing decisions'] },
  { id: 'scope', label: '范围之外', titles: ['范围之外', '首版范围之外', 'out of scope'] },
];

// Comparison form of a heading: lowercase, without surrounding whitespace and
// hash marks. Headings that match no template title are not summarised.
const templateTitle = title => title.replace(/^[#\s]+|[#\s]+$/g, '').toLowerCase();

/**
 * Summarise the user stories, testing decisions and out-of-scope sections of a
 * spec document. Each recognised section yields its id, label, list-item count
 * and raw body, ordered stories, testing, scope regardless of document order.
 * A section whose headings appear more than once is merged into one entry.
 * Returns an empty array when no template section is recognised.
 */
export function specSectionSummaries(markdown) {
  const found = sections(String(markdown ?? ''));
  return SPEC_SECTION_HEADINGS.flatMap(known => {
    const matches = found.filter(section => known.titles.includes(templateTitle(section.title)));
    if (!matches.length) return [];
    const body = matches.map(section => section.body).join('\n\n');
    const count = body.split(/\r?\n/).filter(line => LIST_LINE.test(line)).length;
    return [{ id: known.id, label: known.label, count, body }];
  });
}

// Status a task row takes from the coloured dot opening its status cell. Any other
// symbol, or none, leaves the row unmarked; nothing is inferred from the wording.
const TASK_BOARD_DOTS = [
  ['🔴', 'not-started'],
  ['🟡', 'in-progress'],
  ['🟠', 'paused'],
  ['🟢', 'done'],
  ['⚫', 'cancelled'],
];
const TASK_BOARD_DOT = new RegExp('^(' + TASK_BOARD_DOTS.map(([dot]) => dot).join('|') + ')\\uFE0F?\\s*', 'u');
const TASK_BOARD_DOT_STATUS = new Map(TASK_BOARD_DOTS);
const TABLE_ROW = /^\s*\|(.*)\|\s*$/;
const TABLE_DELIMITER_CELL = /^:?-+:?$/;

/**
 * Split one table row into its unescaped cells, or return null when the line is
 * not a table row. A pipe escaped as `\|` and a pipe inside a `[[target|label]]`
 * wiki link are part of the cell, not separators.
 */
function tableCells(line) {
  const inner = String(line ?? '').match(TABLE_ROW)?.[1];
  if (inner === undefined) return null;
  const cells = [];
  let cell = '';
  let openLinks = 0;
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i];
    const next = inner[i + 1];
    // `\|` is a literal pipe; `[[` and `]]` open and close a wiki link whose pipes stay inside the cell.
    if (char === '\\' && next === '|') { cell += '|'; i++; }
    else if (char === '[' && next === '[') { openLinks++; cell += '[['; i++; }
    else if (char === ']' && next === ']' && openLinks > 0) { openLinks--; cell += ']]'; i++; }
    else if (char === '|' && openLinks === 0) { cells.push(cell); cell = ''; }
    else cell += char;
  }
  cells.push(cell);
  return cells;
}

/**
 * Plain text of a task board cell: a wiki link keeps its label, and other links
 * and emphasis marks are dropped.
 */
function taskBoardText(cell) {
  return stripInlineMarks(String(cell ?? '').replace(/\[\[([^\]]+)\]\]/g, (_, link) => link.slice(link.indexOf('|') + 1)));
}

/**
 * Status and note of a task row, read from its status cell. The status follows
 * the coloured dot opening the cell; without a known dot the row is `unmarked`
 * and its note is the whole cell.
 */
function taskBoardStatus(cell) {
  const text = taskBoardText(cell).trim();
  const dot = text.match(TASK_BOARD_DOT);
  if (!dot) return { status: 'unmarked', note: text };
  return { status: TASK_BOARD_DOT_STATUS.get(dot[1]), note: text.slice(dot[0].length).trim() };
}

const DEFAULT_TASKS_DIR = DEFAULT_TASKS_DIRS[0];
// A wiki link keeps its target before the label pipe; a standard link keeps its
// destination. An image (`![…]`) is never a progress entry.
const TASK_BOARD_LINK = /(!?)\[\[([^\]]+)\]\]|(!?)\[([^\]]*)\]\(([^)]*)\)/g;

/**
 * Project-relative path a link target of a task board cell points at, or an
 * empty string when the target leaves the project root. Wiki targets resolve
 * against the active tasks directory: a target already prefixed with `tasksDir`
 * stays as written, a target prefixed with the last segment of `tasksDir`
 * (such as `tasks/…` under `.agentic-dev/tasks` or `docs/tasks`) joins with
 * its parent directory, and anything else resolves inside `tasksDir`. Standard
 * link targets resolve against the board's own directory. `.` and `..` segments
 * are normalized and root escapes return an empty string.
 */
function resolveTaskBoardTarget(target, wiki, tasksDir = DEFAULT_TASKS_DIR) {
  const clean = slash(String(target ?? '')).split('#')[0].trim();
  if (!clean || isAbsoluteInputPath(clean) || /^[a-z][a-z\d+.-]*:/i.test(clean)) return '';
  const dir = normalizeRelDir(tasksDir) || DEFAULT_TASKS_DIR;
  let joined;
  if (wiki) {
    if (dir === DEFAULT_TASKS_DIR && clean.startsWith('.agentic-dev/')) joined = clean;
    else if (dir !== '.' && clean.startsWith(dir + '/')) joined = clean;
    else if (dir.includes('/') && clean.startsWith(path.posix.basename(dir) + '/')) {
      joined = path.posix.dirname(dir) + '/' + clean;
    } else {
      joined = dir === '.' ? clean : dir + '/' + clean;
    }
  } else {
    joined = dir === '.' ? clean : dir + '/' + clean;
  }
  const normalized = path.posix.normalize(joined);
  if (normalized === '..' || normalized.startsWith('../') || isAbsoluteInputPath(normalized)) return '';
  return normalized.replace(/^\.\//, '');
}

/**
 * Destination of a standard Markdown link: the inside of an `<…>` form, or the
 * text up to the first whitespace (a link title after it is dropped).
 */
function standardLinkTarget(destination) {
  const raw = String(destination ?? '').trim();
  if (raw.startsWith('<')) {
    const close = raw.indexOf('>');
    return close > 0 ? raw.slice(1, close) : '';
  }
  return raw.split(/\s/)[0] ?? '';
}

/**
 * Progress file candidate of a task row: the first link of its title cell that
 * resolves, then the first of its status cell. Whether the candidate really is
 * a progress entry is decided by the scan, which can see the disk.
 */
function taskBoardProgressPath(cells, tasksDir = DEFAULT_TASKS_DIR) {
  for (const cell of cells) {
    for (const match of String(cell ?? '').matchAll(TASK_BOARD_LINK)) {
      if (match[1] || match[3]) continue;
      const wiki = match[2] !== undefined;
      const raw = wiki ? match[2].split('|')[0] : standardLinkTarget(match[5]);
      const resolved = resolveTaskBoardTarget(raw, wiki, tasksDir);
      if (resolved) return resolved;
    }
  }
  return '';
}

/**
 * Parse the task table of a task board. Recognition goes by the header: the
 * first table whose header has a 任务 cell and a 状态 cell is read and every
 * other table, such as a status legend, is ignored. Columns are located by
 * header text, so their order is free; 任务 and 状态 are required, 模块 and
 * 最后更新 are optional. A long table is often cut by blank lines into
 * segments that repeat neither the header nor the delimiter row: rows after
 * such a gap belong to the table as long as they keep its column count, and
 * the first line that is anything else ends the table. Rows keep the order
 * of the board. Each row carries `title`, `module`, `status`, `note`,
 * `updated` and `progressPath`; the status follows the coloured dot opening
 * the status cell and the note is the text after it. `progressPath` is the
 * project-relative candidate read from the links of the title and status
 * cells, empty when neither holds a usable link; the scan decides what it
 * points at.
 */
export function parseTaskBoard(markdown, { tasksDir = DEFAULT_TASKS_DIR } = {}) {
  const lines = String(markdown ?? '').split(/\r?\n/);
  const isDelimiterRow = line => Boolean(tableCells(line)?.every(cell => TABLE_DELIMITER_CELL.test(cell.trim())));
  for (let i = 0; i + 1 < lines.length; i++) {
    const header = tableCells(lines[i])?.map(cell => cell.trim());
    if (!header || !isDelimiterRow(lines[i + 1])) continue;
    let end = i + 2;
    while (end < lines.length && tableCells(lines[end])) end++;
    const columnOf = (...names) => {
      const lower = header.map(cell => cell.toLowerCase());
      for (const name of names) {
        const index = lower.indexOf(name.toLowerCase());
        if (index !== -1) return index;
      }
      return -1;
    };
    const taskColumn = columnOf('任务', 'Task');
    const statusColumn = columnOf('状态', 'Status');
    // Not a task table: step over its body so it is never read as a later header.
    if (taskColumn === -1 || statusColumn === -1) { i = end - 1; continue; }
    const moduleColumn = columnOf('模块', 'Module');
    const updatedColumn = columnOf('最后更新', 'Last Updated', 'Updated');
    const body = lines.slice(i + 2, end);
    // Continuation rows: past blank lines, table rows of the same column count that are not the header of a
    // table of their own. A line that is a heading, a paragraph, a rule, such a header or a row of another
    // column count ends the table.
    for (let next = end; ; next++) {
      while (next < lines.length && lines[next].trim() === '') next++;
      const cells = tableCells(lines[next]);
      if (!cells || cells.length !== header.length || isDelimiterRow(lines[next + 1])) break;
      body.push(lines[next]);
    }
    // A column the board lacks reads as empty text.
    const cellText = (cells, column) => taskBoardText(column === -1 ? '' : cells[column]).trim();
    const rows = [];
    for (const line of body) {
      const cells = tableCells(line);
      // A row that names no task is a spacer, not a task.
      if (!cellText(cells, taskColumn)) continue;
      rows.push({
        title: cellText(cells, taskColumn),
        module: cellText(cells, moduleColumn),
        ...taskBoardStatus(cells[statusColumn]),
        updated: cellText(cells, updatedColumn),
        progressPath: taskBoardProgressPath([cells[taskColumn], cells[statusColumn]], tasksDir),
      });
    }
    return { recognized: true, rows };
  }
  return { recognized: false, rows: [] };
}

// Glossary term layouts recognised by parseGlossary: a `**term**: definition`
// line (either colon, optionally written as a list item), a bare `**term**`
// line whose definition is the next non-empty line — the bare term line may
// end with a colon of either width, a real-data variant — and a table whose
// header leads with 术语 and 定义. An avoid line (`_Avoid_: ...`,
// case-insensitive, either colon) adds aliases to the term it follows.
const GLOSSARY_SINGLE_LINE = /^(?:[-*+]\s+)?\*\*([^*]+)\*\*\s*[:：]\s*(.+)$/;
const GLOSSARY_TERM_LINE = /^\*\*([^*]+)\*\*\s*[:：]?\s*$/;
const GLOSSARY_AVOID_LINE = /^[*_]{0,2}avoid[*_]{0,2}\s*[:：]\s*(.+)$/i;
const GLOSSARY_HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
// Structural headings such as `## Language` organise the file but name no term category.
const GLOSSARY_STRUCTURAL_HEADING = /^language$/i;
const GLOSSARY_ALIAS_SPLIT = /[、，,；;]/;

/** Alias list of one glossary avoid cell or avoid line, as plain text. */
function glossaryAliases(text) {
  return stripInlineMarks(String(text ?? '')).split(GLOSSARY_ALIAS_SPLIT).map(alias => alias.trim()).filter(Boolean);
}

/**
 * Parse the terms of a language file. Three layouts are recognised line by
 * line and may mix in one file: the single-line `**term**: definition`
 * (optionally written as a list item), the multi-line bare `**term**` —
 * which may end with a colon of either width — followed by its definition
 * line and an optional avoid line, and tables whose header's first two cells
 * are 术语 and 定义 (an 避免/别名/avoid header cell names the alias column;
 * tables with any other header produce nothing). Level-2 and level-3
 * headings name the category of the terms that follow them, until the next
 * heading; the file title and structural headings such as `Language` name
 * none. Term and definition text is stripped to plain text. A file without
 * a single recognisable term is reported as unrecognised with empty term
 * and category lists.
 */
export function parseGlossary(markdown) {
  const lines = String(markdown ?? '').split(/\r?\n/);
  const terms = [];
  let category = '';
  let pending = null;
  let lastTerm = null;
  const record = entry => { terms.push(entry); return entry; };
  // A term line whose definition never arrived still names its term.
  const flushPending = () => { if (pending) { lastTerm = record(pending); pending = null; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const headingMatch = line.match(GLOSSARY_HEADING);
    if (headingMatch) {
      flushPending();
      lastTerm = null;
      const level = headingMatch[1].length;
      const text = stripInlineMarks(headingMatch[2]).trim();
      category = (level === 2 || level === 3) && !GLOSSARY_STRUCTURAL_HEADING.test(text) ? text : '';
      continue;
    }
    const header = tableCells(line)?.map(cell => stripInlineMarks(cell).trim());
    if (header && tableCells(lines[i + 1])?.every(cell => TABLE_DELIMITER_CELL.test(cell.trim()))) {
      flushPending();
      lastTerm = null;
      const isTermTable = header[0] === '术语' && header[1] === '定义';
      const aliasColumn = header.findIndex(cell => /避免|别名|avoid/i.test(cell));
      i++;
      while (tableCells(lines[i + 1])) {
        i++;
        if (!isTermTable) continue;
        const cells = tableCells(lines[i]).map(cell => stripInlineMarks(cell).trim());
        if (!cells[0]) continue;
        lastTerm = record({
          term: cells[0],
          definition: cells[1] ?? '',
          aliases: aliasColumn > 1 ? glossaryAliases(cells[aliasColumn]) : [],
          category,
        });
      }
      continue;
    }
    const avoid = line.match(GLOSSARY_AVOID_LINE);
    if (avoid) {
      if (pending) { pending.aliases = glossaryAliases(avoid[1]); flushPending(); }
      else if (lastTerm) lastTerm.aliases.push(...glossaryAliases(avoid[1]));
      continue;
    }
    const single = line.match(GLOSSARY_SINGLE_LINE);
    if (single) {
      flushPending();
      lastTerm = record({ term: stripInlineMarks(single[1]).trim(), definition: stripInlineMarks(single[2]).trim(), aliases: [], category });
      continue;
    }
    const bare = line.match(GLOSSARY_TERM_LINE);
    if (bare) {
      flushPending();
      pending = { term: stripInlineMarks(bare[1]).trim(), definition: '', aliases: [], category };
      lastTerm = null;
      continue;
    }
    if (pending) {
      pending.definition = stripInlineMarks(line).trim();
      flushPending();
    }
  }
  flushPending();
  if (!terms.length) return { recognized: false, categories: [], terms: [] };
  return { recognized: true, categories: [...new Set(terms.map(term => term.category).filter(Boolean))], terms };
}

const PROGRESS_FILE = 'progress.md';

/** Direct-child Markdown files of one knowledge source directory, name-sorted; a missing directory contributes none. */
async function knowledgeSourceEntries(root, relative, boundary = null) {
  try {
    const dir = await dirInside(root, relative, { boundary });
    return (await entries(dir.canonical))
      .filter(entry => entry.isFile() && markdownFile.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  } catch {
    return [];
  }
}

/** One frontmatter value of a progress file's metadata block, or an empty string. */
function progressField(frontmatter, name) {
  return frontmatter.match(new RegExp('^\\s*' + name + '\\s*:\\s*"?([^"\\r\\n]+?)"?\\s*$', 'im'))?.[1].trim() ?? '';
}

/**
 * 「下一步」of a progress file: the labelled list item (`- **下一步**：…`) or the
 * `## 下一步` section, collapsed to one line. Empty when neither is present —
 * the summary is best-effort and never a correctness dependency.
 */
function extractNextStep(markdown) {
  const body = String(markdown ?? '').replace(FRONTMATTER_BLOCK, '');
  const item = body.match(/^\s*[-*+]\s+(?:\*\*|__)?(?:下一步|next(?:\s+step)?)(?:\*\*|__)?\s*[:：]\s*(.+)$/im)?.[1];
  const text = item ?? sections(body).find(part => /^(?:下一步|next(?:\s+step)?)$/i.test(part.title))?.body ?? '';
  return stripInlineMarks(text.replace(/^\s*[-*+]\s+/gm, '')).replace(/\s+/g, ' ').trim();
}

/**
 * Metadata of a progress file: frontmatter title, updated date and status,
 * plus the best-effort 「下一步」. `fallbackTitle` stands in when the
 * frontmatter names no title; the updated date falls back to the file's
 * modification date.
 */
function progressMeta(markdown, stat, fallbackTitle) {
  const frontmatter = String(markdown ?? '').match(FRONTMATTER_BLOCK)?.[0] ?? '';
  const updated = progressField(frontmatter, 'updated').match(/\d{4}-\d{2}-\d{2}/)?.[0]
    ?? (Number.isFinite(stat?.mtimeMs) ? formatLocalDate(stat.mtimeMs) : '');
  return {
    title: progressField(frontmatter, 'title') || fallbackTitle,
    updated,
    status: progressField(frontmatter, 'status'),
    next: extractNextStep(markdown),
  };
}

/** Read one project file as progress metadata; null when it is not a readable Markdown file inside the project. */
async function readProgressFile(root, relative, fallbackTitle, boundary = null) {
  try {
    const file = await fileInside(root, relative, { boundary });
    const [content, stat] = await Promise.all([readMarkdown(file), fs.stat(file)]);
    return progressMeta(content, stat, fallbackTitle);
  } catch {
    return null;
  }
}

/**
 * Progress files of the tasks directory: the `progress.md` of each first-level
 * subdirectory, dot-directories skipped and deeper levels left alone. Each
 * entry carries the full metadata the task rows reuse; the scan record keeps
 * only path, title and updated.
 */
async function listProgressFiles(root, tasksDir = DEFAULT_TASKS_DIR, boundary = null) {
  if (!tasksDir) return [];
  let dir;
  try {
    dir = await dirInside(root, tasksDir, { boundary });
  } catch {
    return [];
  }
  const subdirs = (await entries(dir.canonical))
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const files = await Promise.all(subdirs.map(async subdir => {
    const relative = dir.relative === '.' ? subdir.name + '/' + PROGRESS_FILE : dir.relative + '/' + subdir.name + '/' + PROGRESS_FILE;
    const meta = await readProgressFile(root, relative, subdir.name, boundary);
    return meta ? { path: relative, ...meta } : null;
  }));
  return files.filter(Boolean);
}

/**
 * What a task row's progress candidate points at. A candidate that is a file
 * on disk is an entry whatever its name (a wiki target gains the `.md` the
 * file on disk carries); a directory is followed to the `progress.md` inside
 * it; a candidate named `progress.md` that is not on disk stays on the row,
 * marked missing. Anything else is no progress entry and is cleared, so a
 * link to another document is never reported as a missing progress file.
 */
async function resolveTaskProgress(root, candidate, known, boundary = null) {
  const asFile = /\.md$/i.test(candidate) ? candidate : candidate + '.md';
  const meta = known.get(asFile) ?? await readProgressFile(root, asFile, path.posix.basename(asFile, '.md'), boundary);
  if (meta) return { path: asFile, progress: { path: asFile, ...meta } };
  try {
    await dirInside(root, candidate, { boundary });
    const inside = candidate + '/' + PROGRESS_FILE;
    const innerMeta = known.get(inside) ?? await readProgressFile(root, inside, path.posix.basename(candidate), boundary);
    if (innerMeta) return { path: inside, progress: { path: inside, ...innerMeta } };
  } catch { /* Not a directory: fall through to the name check. */ }
  if (/(?:^|\/)progress\.md$/i.test(asFile)) return { path: asFile, progress: { path: asFile, missing: true } };
  return { path: '', progress: null };
}

/**
 * Attach progress records to the task rows: each row's candidate is checked
 * against the disk, the row's `progressPath` becomes the file it really
 * points at (empty when it is no entry) and the row gains a `progress` field.
 * `census` holds the already-read metadata of the tasks directory, so a
 * linked progress file is read once.
 */
async function enrichTaskBoardProgress(root, taskBoard, census, boundary = null) {
  const known = new Map(census.map(item => [item.path, item]));
  for (const row of taskBoard.rows ?? []) {
    if (!row.progressPath) continue;
    const resolved = await resolveTaskProgress(root, row.progressPath, known, boundary);
    row.progressPath = resolved.path;
    if (resolved.progress) row.progress = resolved.progress;
  }
}

async function feature(root, relDir, sourceRoot, statusMap, boundary = null) {
  const base = relDir === '.' ? '' : relDir + '/';
  const issuesDir = relDir === '.' ? path.join(root, 'issues') : path.join(root, relDir, 'issues');
  const [spec, map, issueFiles] = await Promise.all([
    document(root, base + 'spec.md', boundary),
    document(root, base + 'map.md', boundary),
    entries(issuesDir),
  ]);
  const issues = (await Promise.all(issueFiles.filter(entry => entry.isFile() && /^\d+[^\n]*\.md$/i.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    .map(async entry => {
      const relative = base + 'issues/' + entry.name;
      const doc = await document(root, relative, boundary);
      if (!doc) return null;
      const content = await readMarkdown(await fileInside(root, relative, { boundary }), { preserveBom: true });
      return issueRecord(content, entry.name, relative, doc.mtime, Boolean(map), statusMap);
    }))).filter(Boolean);
  if (!spec && !map && !issues.length) return null;
  resolveDependencies(issues);
  const specFile = spec ? await fileInside(root, spec.path, { boundary }) : null;
  const [specContent, specStat] = specFile
    ? await Promise.all([readMarkdown(specFile), fs.stat(specFile)])
    : [null, null];
  const mapSections = map ? sections(await readMarkdown(await fileInside(root, map.path, { boundary }))) : [];
  const specSections = specContent ? sections(specContent) : [];
  if (spec) {
    let summary;
    let created;
    let sectionSummaries;
    try {
      summary = extractSpecSummary(specContent);
      created = resolveSpecCreated(specContent, specStat);
      sectionSummaries = specSectionSummaries(specContent);
    } catch { /* 摘要、创建日期或分段摘要解析失败时静默回退，不影响目录接口 */ }
    if (summary) spec.summary = summary;
    if (created) spec.created = created;
    // Specs not sectioned by the template carry no sections field at all.
    if (sectionSummaries?.length) spec.sections = sectionSummaries;
  }
  const current = [/^(当前唯一下一步|current focus|next step)\s*$/i, /^(当前决策顺序|当前推进|当前位置|最新断点|current position|frontier)\s*$/i]
    .map(pattern => mapSections.find(section => pattern.test(section.title))).find(Boolean);
  const decisions = [...mapSections.filter(section => /^(决策索引|已确定的边界|decisions.so.far)\s*$/i.test(section.title))
    .map(section => ({ ...section, path: map.path })), ...specSections.filter(section => /^(实施决策|实现决策|implementation decisions)\s*$/i.test(section.title))
    .map(section => ({ ...section, path: spec.path }))];
  const assessment = spec ? await readTicketAssessment(root, relDir, issues, MAX_DOC_BYTES, boundary) : undefined;
  const customOverlays = await readFeatureCustomOverlays(root, relDir, issues, MAX_DOC_BYTES, boundary);
  return {
    id: relDir, sourceRoot,
    // 功能类型：both = 规格＋地图，map = 纯探索地图，spec = 纯规格；纯票据目录无 kind 可判时为 null。
    kind: spec && map ? 'both' : map ? 'map' : spec ? 'spec' : null,
    name: map?.name ?? spec?.name ?? issues[0].name, spec, map, issues, current,
    mapSections, decisions,
    ...(assessment ? { assessment } : {}),
    ...(customOverlays ? { customOverlays } : {}),
    mtime: Math.max(spec?.mtime ?? 0, map?.mtime ?? 0, ...issues.map(issue => issue.mtime)),
  };
}

const BUG_STATUS_RE = /^\s*(?:[-*]\s+)?(?:\*\*)?(?:Status|状态)(?:\*\*)?\s*[:：](?:\*\*)?\s*(.+)$/im;

/**
 * Extract bug Status / 状态 from markdown body first, falling back to frontmatter.
 */
function extractBugStatus(markdown) {
  const text = String(markdown ?? '');
  const body = text.replace(FRONTMATTER_BLOCK, '');
  const match = body.split(/\r?\n/).slice(0, 30).join('\n').match(BUG_STATUS_RE)
    ?? text.split(/\r?\n/).slice(0, 30).join('\n').match(BUG_STATUS_RE);
  return (match?.[1] ?? '').trim().replace(/^[`*_]+|[`*_]+$/g, '').trim();
}

const EMPTY_DECLARED_DIRS = Object.freeze({
  inbox: [],
  bugs: [],
  tasks: [],
  taskBoard: [],
  knowledge: [],
});

function emptyResolvedDirs() {
  return { inbox: null, bugs: null, tasks: null, taskBoard: null, knowledge: [] };
}

async function probeDir(root, raw, boundary = null) {
  const rel = normalizeRelDir(raw);
  if (!rel) return null;
  try {
    const info = await dirInside(root, rel, { boundary });
    return info.relative;
  } catch {
    return null;
  }
}

async function probeFile(root, raw, boundary = null) {
  const rel = slash(String(raw ?? '').trim()).replace(/^\.\//, '');
  if (!rel) return null;
  try {
    await fileInside(root, rel, { boundary });
    return rel;
  } catch {
    return null;
  }
}

async function resolveSingleDir(root, configuredRaw, declaredList, defaultList, boundary = null) {
  const explicit = typeof configuredRaw === 'string' ? configuredRaw.trim() : '';
  if (explicit) {
    return { dir: await probeDir(root, explicit, boundary), source: 'config' };
  }
  const seen = new Set();
  for (const candidate of declaredList ?? []) {
    const key = normalizeRelDir(candidate);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const hit = await probeDir(root, key, boundary);
    if (hit) return { dir: hit, source: 'tracker' };
  }
  for (const candidate of defaultList) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    const hit = await probeDir(root, candidate, boundary);
    if (hit) return { dir: hit, source: 'default' };
  }
  return { dir: null, source: null };
}

async function probeExistingDirs(root, candidates, boundary = null) {
  const result = [];
  const seen = new Set();
  for (const raw of candidates ?? []) {
    const hit = await probeDir(root, raw, boundary);
    if (hit && !seen.has(hit)) {
      seen.add(hit);
      result.push(hit);
    }
  }
  return result;
}

/**
 * Resolve side-channel directories for a project following the priority chain:
 * project.dirs explicit config -> docs/agents/issue-tracker.md -> default candidates.
 * Shared by `projectCatalog` and `listProjectKnowledge`.
 */
async function resolveProjectDirs(root, project, declaredDirs = null, boundary = null) {
  let declared = declaredDirs;
  if (!declared) {
    const trackerDoc = await readOptionalDoc(root, CONFIG_CHECK_FILES.tracker, boundary);
    declared = trackerDoc ? parseIssueTrackerDoc(trackerDoc).dirs : EMPTY_DECLARED_DIRS;
  }
  const configured = project?.dirs && typeof project.dirs === 'object' ? project.dirs : {};

  const [inboxRes, bugsRes, tasksRes] = await Promise.all([
    resolveSingleDir(root, configured.inbox, declared.inbox, DEFAULT_INBOX_DIRS, boundary),
    resolveSingleDir(root, configured.bugs, declared.bugs, DEFAULT_BUGS_DIRS, boundary),
    resolveSingleDir(root, configured.tasks, declared.tasks, DEFAULT_TASKS_DIRS, boundary),
  ]);

  let tasksDir = tasksRes.dir;
  let taskBoard = null;
  if (tasksDir) {
    if (tasksRes.source === 'tracker' && Array.isArray(declared.taskBoard) && declared.taskBoard.length) {
      for (const boardPath of declared.taskBoard) {
        const boardDir = path.posix.dirname(boardPath);
        if (boardDir !== tasksDir) continue;
        const hit = await probeFile(root, boardPath, boundary);
        if (hit) {
          taskBoard = hit;
          break;
        }
      }
    }
    if (!taskBoard) {
      for (const filename of TASK_BOARD_FILENAMES) {
        const candidate = tasksDir === '.' ? filename : tasksDir + '/' + filename;
        const hit = await probeFile(root, candidate, boundary);
        if (hit) {
          taskBoard = hit;
          break;
        }
      }
    }
  }

  const hasConfiguredTasks = typeof configured.tasks === 'string' && configured.tasks.trim() !== '';
  if (!hasConfiguredTasks && !taskBoard && Array.isArray(declared.taskBoard) && declared.taskBoard.length) {
    for (const boardPath of declared.taskBoard) {
      const hit = await probeFile(root, boardPath, boundary);
      if (hit) {
        taskBoard = hit;
        const boardDir = path.posix.dirname(hit);
        if (!tasksDir && boardDir && boardDir !== '.') tasksDir = boardDir;
        break;
      }
    }
  }

  let knowledge;
  const configuredKnowledge = Array.isArray(configured.knowledge)
    ? configured.knowledge.map(item => String(item ?? '').trim()).filter(Boolean)
    : [];
  if (configuredKnowledge.length) {
    knowledge = await probeExistingDirs(root, configuredKnowledge, boundary);
  } else {
    const fromTracker = await probeExistingDirs(root, declared.knowledge, boundary);
    knowledge = fromTracker.length
      ? fromTracker
      : await probeExistingDirs(root, DEFAULT_KNOWLEDGE_DIRS, boundary);
  }

  return {
    inbox: inboxRes.dir,
    bugs: bugsRes.dir,
    tasks: tasksDir,
    taskBoard,
    knowledge,
  };
}

/**
 * Scan a resolved inbox or bugs directory for Markdown records within the
 * project's path boundary. When `recursive` is true, subdirectories up to
 * depth 3 are walked while skipping dot-directories, `archive`/`_archive`
 * (case-insensitive), and `README.md` explanation pages (case-insensitive).
 */
async function scanTriageDir(root, dirRel, { withStatus = false, recursive = false } = {}, boundary = null) {
  if (!dirRel) return [];
  const maxDepth = 3;
  let info;
  try {
    info = await dirInside(root, dirRel, { boundary });
  } catch {
    return [];
  }
  const visited = new Set([pathKey(info.canonical)]);
  const records = [];

  async function walk(currentInfo, depth) {
    const dirEntries = await entries(currentInfo.canonical);
    const items = await Promise.all(
      dirEntries
        .filter(entry => (entry.isFile() || entry.isSymbolicLink())
          && markdownFile.test(entry.name)
          && !(recursive && entry.name.toLowerCase() === 'readme.md'))
        .map(async entry => {
          const relative = currentInfo.relative === '.' ? entry.name : currentInfo.relative + '/' + entry.name;
          try {
            const file = await fileInside(root, relative, { boundary });
            const [content, stat] = await Promise.all([readMarkdown(file), fs.stat(file)]);
            const record = {
              title: heading(content, path.basename(entry.name, '.md')),
              path: slash(relative),
              mtime: stat.mtimeMs,
            };
            if (withStatus) record.status = extractBugStatus(content);
            return record;
          } catch {
            return null;
          }
        }),
    );
    for (const item of items) {
      if (item) records.push(item);
    }
    if (!recursive || depth >= maxDepth) return;
    for (const entry of dirEntries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const lower = entry.name.toLowerCase();
      if (entry.name.startsWith('.') || lower === 'archive' || lower === '_archive') continue;
      const childRel = currentInfo.relative === '.' ? entry.name : currentInfo.relative + '/' + entry.name;
      let childInfo;
      try {
        childInfo = await dirInside(root, childRel, { boundary });
      } catch {
        continue;
      }
      const key = pathKey(childInfo.canonical);
      if (visited.has(key)) continue;
      visited.add(key);
      await walk(childInfo, depth + 1);
    }
  }

  await walk(info, 0);
  return records.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path, 'en', { numeric: true }));
}

/**
 * Scan the Matt triage `.out-of-scope/` archive for rejected enhancement
 * concept documents within the project's path boundary. Skips README.md.
 */
async function scanOutOfScope(root, boundary = null) {
  let info;
  try {
    info = await dirInside(root, DEFAULT_OUT_OF_SCOPE_DIR, { boundary });
  } catch {
    return [];
  }
  const dirEntries = await entries(info.canonical);
  const paths = dirEntries
    .filter(entry => (entry.isFile() || entry.isSymbolicLink())
      && markdownFile.test(entry.name)
      && entry.name.toLowerCase() !== 'readme.md')
    .map(entry => (info.relative === '.' ? entry.name : info.relative + '/' + entry.name))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return (await Promise.all(paths.map(rel => document(root, rel, boundary)))).filter(Boolean);
}

/**
 * Read the entry rules that exist in the project root, keeping their content
 * so the config check can judge the target section. Unreadable files count as absent.
 */
async function readEntryRules(root, boundary = null) {
  const contents = await Promise.all(ENTRY_RULE_FILES.map(file => readOptionalDoc(root, file, boundary)));
  return ENTRY_RULE_FILES.flatMap((file, index) => (contents[index] ? [{ file, content: contents[index] }] : []));
}

/**
 * Probe declared paths for the config check: directories must resolve to a real
 * directory inside the project's path boundary, files to a readable document. A
 * failed probe leaves the path out, which the report reads as "missing".
 */
async function reachablePaths(root, { dirs = [], files = [] } = {}, boundary = null) {
  const probed = await Promise.all([
    ...dirs.map(relative => dirInside(root, relative, { boundary }).then(() => relative, () => null)),
    ...files.map(relative => fileInside(root, relative, { boundary }).then(() => relative, () => null)),
  ]);
  return new Set(probed.filter(Boolean));
}

/**
 * The Matt Pocock document-contract paths the workbench reads for one project
 * besides the specs and tickets below its tracker roots: the three config
 * files, the tracker roots in effect, ADR directories, language files,
 * roadmaps and the registered documents. Only these are diagnosed for stopped
 * directory links, so a link the workbench never reads, such as a code link,
 * is never reported. Workbench-side conventions (the `.agentic-dev`
 * side-channel dirs, task boards and progress files) are not part of that
 * contract and stay out of the config check.
 */
function expectedPaths({ trackerRoots, declaredTracker, adrDirs, roadmaps, languageFiles, otherDocuments }) {
  const paths = new Set([
    ...Object.values(CONFIG_CHECK_FILES),
    // Declared roots stay diagnosed even when the registration overrides them:
    // the tracker group still reports them, and they are still probed below
    // tracker roots in effect, so a stopped declared root must surface too.
    ...trackerRoots,
    ...declaredTracker.trackerRoots,
    ...adrDirs,
    ...roadmaps,
    ...languageFiles,
    ...otherDocuments,
  ]);
  return [...paths].filter(rel => rel && rel !== '.');
}

/**
 * The directory links that stopped the workbench from reading the paths it
 * expects. A path that exists on disk and fails the path boundary is traced to
 * the outermost ancestor directory that resolves outside the project's real
 * root and under no registered mount, and reported under that mount with the
 * target it resolves to on this machine. A path that is really missing (a
 * broken link reads as missing), one that the boundary admits, or one that
 * leaves through a file link rather than a directory link is not reported.
 * Each mount is returned once with the affected paths in the order they were
 * expected.
 */
async function stoppedMounts(root, boundary, expected) {
  const groups = new Map();
  const found = await Promise.all(expected.map(async rel => {
    // Follows links all the way: a broken link reads as missing.
    const stat = await fs.stat(path.resolve(root, rel)).catch(() => null);
    if (!stat) return null;
    const real = await fs.realpath(path.resolve(root, rel)).catch(() => null);
    // Readable through the boundary, also when a mount registered below an
    // unregistered link covers it: nothing stopped it.
    if (real && isPathAllowedByRoots(rel, real, boundary, { allowMountItself: true })) return null;
    const segments = rel.split('/');
    const depth = stat.isDirectory() ? segments.length : segments.length - 1;
    for (let level = 1; level <= depth; level++) {
      const mount = segments.slice(0, level).join('/');
      const target = await fs.realpath(path.resolve(root, mount)).catch(() => null);
      if (!target) return null;
      if (isPathAllowedByRoots(mount, target, boundary, { allowMountItself: true })) continue;
      return { key: relKey(mount), mount, target, file: rel };
    }
    return null;
  }));
  for (const item of found) {
    if (!item) continue;
    let group = groups.get(item.key);
    if (!group) {
      group = { mount: item.mount, target: item.target, files: [] };
      groups.set(item.key, group);
    }
    if (!group.files.includes(item.file)) group.files.push(item.file);
  }
  return [...groups.values()].sort((a, b) => a.mount.localeCompare(b.mount, 'en'));
}

/**
 * Resolve the configured tracker roots into concrete directories for one scan.
 * Literal roots are kept as written (a missing one is handled by the scan);
 * each single-segment wildcard expands to the directories it matches now.
 */
async function resolveConfiguredTrackerRoots(root, configuredRoots, boundary) {
  const result = [];
  for (const entry of configuredRoots) {
    if (!isWildcardPath(entry)) {
      result.push(entry);
      continue;
    }
    try {
      const { matches } = await expandWildcardPaths(root, [entry], { kind: 'dir', boundary });
      result.push(...matches);
    } catch {
      // A hand-edited invalid pattern contributes no root.
    }
  }
  return [...new Set(result)];
}

/**
 * Resolve the registered extra documents into concrete Markdown paths for one
 * scan. Literal paths pass through; each single-segment wildcard expands to
 * the files it matches now, ignoring hand-edited invalid patterns.
 */
async function resolveConfiguredDocuments(root, documents, boundary) {
  const result = [];
  for (const raw of Array.isArray(documents) ? documents : []) {
    const rel = slash(String(raw ?? '').trim()).replace(/^\.\//, '');
    if (!rel) continue;
    if (!isWildcardPath(rel)) {
      result.push(rel);
      continue;
    }
    try {
      const { matches } = await expandWildcardPaths(root, [rel], { kind: 'file', boundary });
      result.push(...matches);
    } catch {}
  }
  return result;
}

/**
 * Catalog of one registered project: specs, tickets, ADRs, glossaries, the
 * side-channel records and the config check. `project.allowedLinks` names the
 * directory links the registration authorizes; every path is read through the
 * boundary they form (see `resolveAuthorizedRoots`) and is reported by its
 * project-relative logical path.
 */
export async function projectCatalog(project) {
  try {
    await fs.access(project.root);
    const boundary = await resolveAuthorizedRoots(project.root, project.allowedLinks);
    const realRoot = boundary.realRoot;

    const [trackerDoc, domainDoc, triageDoc, entryRules] = await Promise.all([
      readOptionalDoc(project.root, CONFIG_CHECK_FILES.tracker, boundary),
      readOptionalDoc(project.root, CONFIG_CHECK_FILES.domain, boundary),
      readOptionalDoc(project.root, CONFIG_CHECK_FILES.triage, boundary),
      readEntryRules(project.root, boundary),
    ]);
    const declaredTracker = trackerDoc
      ? parseIssueTrackerDoc(trackerDoc)
      : { trackerRoots: [], roadmaps: [], dirs: EMPTY_DECLARED_DIRS };
    const declaredDomain = domainDoc ? parseDomainDoc(domainDoc) : { domainFiles: [], adrDirs: [] };
    const statusMap = triageDoc ? parseTriageLabelsDoc(triageDoc) : null;
    const resolvedDirs = await resolveProjectDirs(project.root, project, declaredTracker.dirs, boundary);

    const configuredRoots = Array.isArray(project.trackerRoots)
      ? project.trackerRoots.map(normalizeRelDir).filter(Boolean)
      : [];
    const hasOverrideRoots = configuredRoots.length > 0;

    // The few path probes start before the directory walk so they overlap the heavy scan.
    const reachable = reachablePaths(project.root, {
      dirs: [...declaredTracker.trackerRoots, ...declaredDomain.adrDirs],
      files: declaredDomain.domainFiles,
    }, boundary);
    const walked = await discoverDirectoryTree(realRoot, { scanFeatures: !hasOverrideRoots, boundary });
    const featureDirs = walked.featureDirs;
    const adrDirs = new Set([...walked.adrDirs, ...declaredDomain.adrDirs]);
    const roadmaps = new Set([...walked.roadmaps, ...declaredTracker.roadmaps]);
    const trackerRoots = hasOverrideRoots
      ? await resolveConfiguredTrackerRoots(project.root, configuredRoots, boundary)
      : [...new Set(['.scratch', ...declaredTracker.trackerRoots])];

    for (const rootRel of trackerRoots) {
      await scanExplicitTrackerRoot(project.root, rootRel, featureDirs, roadmaps, boundary);
    }

    const features = (await Promise.all([...featureDirs].map(relDir =>
      feature(project.root, relDir, inferSourceRoot(relDir, trackerRoots), statusMap, boundary))))
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);

    const adrPaths = new Set();
    await Promise.all([...adrDirs].map(async dirRel => {
      try {
        const { canonical, relative } = await dirInside(project.root, dirRel, { boundary });
        const dirEntries = await entries(canonical);
        for (const entry of dirEntries) {
          if (entry.isFile() && markdownFile.test(entry.name)) {
            adrPaths.add(relative === '.' ? entry.name : relative + '/' + entry.name);
          }
        }
      } catch {}
    }));
    const adrs = (await Promise.all([...adrPaths].sort().map(rel => document(project.root, rel, boundary)))).filter(Boolean);

    const mapDocCandidates = [...new Set([...walked.domainFiles, ...declaredDomain.domainFiles])]
      .filter(file => /(?:^|\/)(?:CONTEXT-MAP|GLOSSARY-MAP)\.md$/i.test(file));
    const mapLinkedFiles = (await Promise.all(mapDocCandidates.map(async rel => {
      const content = await readOptionalDoc(project.root, rel, boundary);
      const base = path.posix.dirname(rel);
      return content ? extractMarkdownLinksAndPaths(content, base === '.' ? '' : base) : [];
    }))).flat();

    // Language files parsed for the glossary: convention-named files found on
    // disk, files the domain config registers, and files the map documents
    // link to. The map documents themselves only discover links and are never
    // parsed for terms.
    const glossaryCandidates = [...new Set([...walked.domainFiles, ...declaredDomain.domainFiles, ...mapLinkedFiles])]
      .filter(file => !/(?:^|\/)(?:CONTEXT-MAP|GLOSSARY-MAP)\.md$/i.test(file))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    const glossarySet = new Set(glossaryCandidates);
    const registeredDocuments = await resolveConfiguredDocuments(project.root, project.documents, boundary);

    const otherCandidates = [
      'README.md',
      'GLOSSARY.md',
      'GLOSSARY-MAP.md',
      'CONTEXT.md',
      'CONTEXT-MAP.md',
      'UBIQUITOUS_LANGUAGE.md',
      'docs/domain-model.md',
      ...(resolvedDirs.taskBoard ? [resolvedDirs.taskBoard] : []),
      ...roadmaps,
      ...declaredDomain.domainFiles,
      ...walked.domainFiles,
      ...mapLinkedFiles,
      ...registeredDocuments,
    ].map(item => slash(String(item ?? '').trim()).replace(/^\.\//, '')).filter(Boolean);

    const [otherList, inbox, bugs, outOfScope, taskBoardDoc, progressCensus, knowledgeEntries] = await Promise.all([
      Promise.all([...new Set(otherCandidates)].map(relative =>
        glossarySet.has(relative) ? glossaryDocument(project.root, relative, boundary) : document(project.root, relative, boundary),
      )).then(list => list.filter(Boolean)),
      scanTriageDir(project.root, resolvedDirs.inbox, { recursive: true }, boundary),
      scanTriageDir(project.root, resolvedDirs.bugs, { withStatus: true }, boundary),
      scanOutOfScope(project.root, boundary),
      resolvedDirs.taskBoard ? readOptionalDoc(project.root, resolvedDirs.taskBoard, boundary) : null,
      listProgressFiles(project.root, resolvedDirs.tasks, boundary),
      // The census stays shallow: direct children counted per resolved source directory, no file bodies.
      Promise.all(resolvedDirs.knowledge.map(async relative => ({
        source: knowledgeSourceId(relative),
        count: (await knowledgeSourceEntries(project.root, relative, boundary)).length,
      }))),
    ]);
    const other = [];
    const glossaryByPath = new Map();
    for (const item of otherList) {
      if (item.glossary) {
        other.push(item.doc);
        glossaryByPath.set(item.glossary.path, item.glossary);
      } else {
        other.push(item);
      }
    }
    // Glossary records follow the sorted candidate order, not the listing order of the other documents.
    const glossaryFiles = glossaryCandidates.map(relative => glossaryByPath.get(slash(relative))).filter(Boolean);
    // What the scan expects to read but could not, traced to the directory
    // link that stopped it: a stopped path counts as present, never as missing.
    const stopped = await stoppedMounts(project.root, boundary, expectedPaths({
      trackerRoots,
      declaredTracker,
      adrDirs: [...adrDirs],
      roadmaps: [...roadmaps],
      languageFiles: glossaryCandidates,
      otherDocuments: otherCandidates.filter(rel => rel !== resolvedDirs.taskBoard),
    }));
    const configCheck = buildConfigCheck({
      tracker: trackerDoc ? declaredTracker : null,
      statusMap,
      domain: domainDoc ? declaredDomain : null,
      discoveredDomainFiles: [...walked.domainFiles],
      overrideRoots: configuredRoots,
      entryRules,
      existing: await reachable,
      blockedMounts: stopped,
    });
    // The task board field exists only when the board file does, so its presence is the tab's display condition.
    const taskBoard = taskBoardDoc === null || !resolvedDirs.taskBoard
      ? null
      : {
          path: resolvedDirs.taskBoard,
          ...parseTaskBoard(taskBoardDoc, { tasksDir: path.posix.dirname(resolvedDirs.taskBoard) }),
        };
    if (taskBoard) await enrichTaskBoardProgress(project.root, taskBoard, progressCensus, boundary);
    // The progress file census exists only when the tasks directory holds at least one progress file.
    const progressFiles = progressCensus.map(({ path: filePath, title, updated }) => ({ path: filePath, title, updated }));
    // Research tickets reuse the parsed exploration ticket records. The census exists
    // only when a research ticket or a source document does, so its presence is the
    // tab's display condition.
    const researchTickets = features.flatMap(item => (item.issues ?? []).filter(issue =>
      issue.kind === 'exploration' && String(issue.type ?? '').trim().toLowerCase() === 'research'));
    let knowledgeCount = 0;
    let logCount = 0;
    for (const entry of knowledgeEntries) {
      if (entry.source === 'logs') logCount += entry.count;
      else knowledgeCount += entry.count;
    }
    const knowledge = researchTickets.length || knowledgeCount || logCount
      ? { tickets: researchTickets, knowledgeCount, logCount }
      : null;
    return {
      ...project, features, adrs, outOfScope, other, inbox, bugs, configCheck, resolvedDirs,
      ...(taskBoard ? { taskBoard } : {}),
      ...(progressFiles.length ? { progressFiles } : {}),
      // The glossary field exists only when at least one language file does, so its presence is the tab's display condition.
      ...(glossaryFiles.length ? { glossaryFiles } : {}),
      ...(knowledge ? { knowledge } : {}),
    };
  } catch (error) {
    return {
      ...project,
      features: [],
      adrs: [],
      outOfScope: [],
      other: [],
      inbox: [],
      bugs: [],
      resolvedDirs: emptyResolvedDirs(),
      error: error.code === 'ENOENT' ? '当前设备无法访问该项目目录' : '暂时无法读取项目记录',
    };
  }
}

/**
 * Recursively list project Markdown documents (and optional safe plain-text files)
 * while skipping build/VCS/dependency directories and sensitive credential files.
 * `project.allowedLinks` names the directory links the registration authorizes:
 * a directory or file link is followed when its logical path and its real path
 * pass the boundary they form, and every file is listed under its
 * project-relative logical path.
 */
export async function listProjectDocuments(project, { includeText = false, maxDepth = 8, maxFiles = 2000 } = {}) {
  if (!project || typeof project.root !== 'string' || !project.root.trim()) {
    throw new Error('项目目录无效');
  }
  await fs.access(project.root);
  const boundary = await resolveAuthorizedRoots(project.root, project.allowedLinks);
  const realRoot = boundary.realRoot;
  if (!(await fs.stat(realRoot)).isDirectory()) {
    throw new Error('项目目录不存在');
  }

  const allowPlainText = Boolean(includeText);
  const depthLimit = Math.max(0, Number.isFinite(maxDepth) ? Math.floor(maxDepth) : 8);
  const fileLimit = Math.max(0, Number.isFinite(maxFiles) ? Math.floor(maxFiles) : 2000);
  const files = [];
  const visited = new Set([pathKey(realRoot)]);
  let truncated = false;

  async function collectFile(absPath, relPath, filename, stat) {
    if (files.length >= fileLimit) {
      truncated = true;
      return;
    }
    const ext = path.extname(filename).toLowerCase();
    let name = filename;
    if (ext === '.md') {
      const fallback = path.basename(filename, path.extname(filename));
      if (stat.size <= MAX_DOC_BYTES) {
        try {
          const content = (await fs.readFile(absPath, 'utf8')).replace(/^\uFEFF/, '');
          name = heading(content, fallback);
        } catch {
          name = fallback;
        }
      } else {
        name = fallback;
      }
    }
    files.push({
      path: slash(relPath),
      name,
      ext,
      mtime: stat.mtimeMs,
      size: stat.size,
    });
  }

  async function walk(absDir, relDir, depth) {
    if (truncated) return;
    const dirEntries = (await entries(absDir)).sort((a, b) => a.name.localeCompare(b.name, 'en'));
    const subDirs = [];

    for (const entry of dirEntries) {
      if (truncated) return;
      const entryName = entry.name;
      const childAbs = path.join(absDir, entryName);
      const childRel = relDir ? relDir + '/' + entryName : entryName;
      const skipDirectory = PROJECT_DOCS_SKIP_DIRS.has(entryName) || PROJECT_DRAFT_DIRS.has(childRel) || depth >= depthLimit;

      // A directory, real or reached through a link, is walked when its logical
      // path and its real path are admitted together and it was not walked yet.
      if (entry.isDirectory()) {
        if (skipDirectory) continue;
        try {
          const childReal = await fs.realpath(childAbs);
          if (!isPathAllowedByRoots(childRel, childReal, boundary, { allowMountItself: true }) || !(await fs.stat(childReal)).isDirectory()) continue;
          const key = pathKey(childReal);
          if (visited.has(key)) continue;
          visited.add(key);
          subDirs.push({ abs: childReal, rel: childRel });
        } catch {}
        continue;
      }

      if (entry.isFile()) {
        if (isSensitiveFilename(entryName)) continue;
        const ext = path.extname(entryName).toLowerCase();
        if (ext !== '.md' && (!allowPlainText || !SAFE_TEXT_EXTENSIONS.has(ext))) continue;
        try {
          const stat = await fs.stat(childAbs);
          if (!stat.isFile()) continue;
          await collectFile(childAbs, childRel, entryName, stat);
        } catch {}
        continue;
      }

      if (entry.isSymbolicLink()) {
        try {
          const childReal = await fs.realpath(childAbs);
          if (!isPathAllowedByRoots(childRel, childReal, boundary, { allowMountItself: true })) continue;
          const stat = await fs.stat(childReal);
          if (stat.isDirectory()) {
            if (skipDirectory) continue;
            const key = pathKey(childReal);
            if (visited.has(key)) continue;
            visited.add(key);
            subDirs.push({ abs: childReal, rel: childRel });
          } else if (stat.isFile()) {
            if (isSensitiveFilename(entryName) || isSensitiveFilename(childReal)) continue;
            const ext = path.extname(entryName).toLowerCase();
            const targetExt = path.extname(childReal).toLowerCase();
            if (
              (ext !== '.md' && (!allowPlainText || !SAFE_TEXT_EXTENSIONS.has(ext)))
              || (targetExt !== '.md' && (!allowPlainText || !SAFE_TEXT_EXTENSIONS.has(targetExt)))
            ) continue;
            await collectFile(childReal, childRel, entryName, stat);
          }
        } catch {}
      }
    }

    for (const sub of subDirs) {
      if (truncated) return;
      await walk(sub.abs, sub.rel, depth + 1);
    }
  }

  await walk(realRoot, '', 0);
  files.sort((a, b) => a.path.localeCompare(b.path, 'en'));

  return {
    projectId: project.id,
    root: project.root,
    includeText: allowPlainText,
    total: files.length,
    truncated,
    files,
  };
}

// Only the head of a knowledge document is read for its metadata; a frontmatter
// block that does not close inside this window is treated as absent.
const KNOWLEDGE_META_BYTES = 16 * 1024;

/** One scalar frontmatter value of a knowledge document, quotes stripped. */
function knowledgeScalar(frontmatter, name) {
  const raw = frontmatter.match(new RegExp('^\\s*' + name + '\\s*:\\s*(.+?)\\s*$', 'im'))?.[1] ?? '';
  return raw.replace(/^"([^"]*)"$/, '$1').replace(/^'([^']*)'$/, '$1').trim();
}

/** One frontmatter value as a list: `[a, b]` splits on commas, a scalar becomes a one-item list. */
function knowledgeList(frontmatter, name) {
  const raw = knowledgeScalar(frontmatter, name);
  if (!raw) return [];
  const inner = raw.match(/^\[(.*)\]$/)?.[1];
  if (inner === undefined) return [raw];
  return inner.split(/[,，]/).map(item => item.trim().replace(/^"([^"]*)"$/, '$1').replace(/^'([^']*)'$/, '$1')).filter(Boolean);
}

/**
 * Metadata of one knowledge document read from the head of its file: the
 * frontmatter fields when the block closes inside the window; otherwise the
 * first heading stands in for the title and the rest stays empty.
 */
function knowledgeMeta(head, relative, source) {
  const frontmatter = head.match(FRONTMATTER_BLOCK)?.[0] ?? '';
  const fallback = path.posix.basename(relative, path.posix.extname(relative));
  return {
    path: relative,
    title: knowledgeScalar(frontmatter, 'title') || heading(head.replace(FRONTMATTER_BLOCK, ''), fallback),
    type: knowledgeScalar(frontmatter, 'type'),
    tags: knowledgeList(frontmatter, 'tags'),
    aliases: knowledgeList(frontmatter, 'aliases'),
    module: knowledgeScalar(frontmatter, 'module'),
    tier: knowledgeScalar(frontmatter, 'tier'),
    lifecycle: knowledgeScalar(frontmatter, 'lifecycle'),
    created: knowledgeScalar(frontmatter, 'created').match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '',
    updated: knowledgeScalar(frontmatter, 'updated').match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '',
    source,
  };
}

/** Read the head of one knowledge document through the shared path and size validation. */
async function readKnowledgeMeta(root, relative, source, boundary = null) {
  const file = await fileInside(root, relative, { boundary });
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(KNOWLEDGE_META_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, KNOWLEDGE_META_BYTES, 0);
    const head = buffer.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '');
    return knowledgeMeta(head, relative, source);
  } finally {
    await handle.close();
  }
}

/**
 * Metadata list of the direct-child Markdown files of resolved knowledge source
 * directories, served to the lazy 知识与调研 tab. Only the head of each file is
 * read; a file that fails validation or reading is skipped, a missing
 * directory contributes nothing. The combined list is capped at `maxFiles`.
 * The source directories and their files are read through the boundary the
 * registration's `allowedLinks` form and are reported by project-relative path.
 */
export async function listProjectKnowledge(project, { maxFiles = 500 } = {}) {
  if (!project || typeof project.root !== 'string' || !project.root.trim()) {
    throw new Error('项目目录无效');
  }
  await fs.access(project.root);
  const boundary = await resolveAuthorizedRoots(project.root, project.allowedLinks);
  if (!(await fs.stat(boundary.realRoot)).isDirectory()) {
    throw new Error('项目目录不存在');
  }
  const fileLimit = Math.max(0, Number.isFinite(maxFiles) ? Math.floor(maxFiles) : 500);
  const resolvedDirs = await resolveProjectDirs(project.root, project, null, boundary);
  const files = [];
  let truncated = false;
  for (const relative of resolvedDirs.knowledge) {
    if (truncated) break;
    const source = knowledgeSourceId(relative);
    const dirEntries = await knowledgeSourceEntries(project.root, relative, boundary);
    for (const entry of dirEntries) {
      if (files.length >= fileLimit) {
        truncated = true;
        break;
      }
      const fileRel = relative === '.' ? entry.name : relative + '/' + entry.name;
      try {
        files.push(await readKnowledgeMeta(project.root, fileRel, source, boundary));
      } catch { /* A file that fails validation or reading never fails the whole list. */ }
    }
  }
  return { files, truncated, dirs: resolvedDirs.knowledge };
}

