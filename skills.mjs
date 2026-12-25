import { existsSync, realpathSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileInside, readMarkdown } from './catalog.mjs';
import { compareStrings, getLocale, normalizeLocale, t } from './public/i18n.mjs';
import { gitBlobSha, normalizeEol } from './skills-upstream.mjs';

export const UPSTREAM_SKILL_SOURCE = 'mattpocock/skills';

/** Common global skill directory names, in auto-detection priority order. */
export const AUTO_SKILL_ROOT_CANDIDATES = [
  path.join('.agents', 'skills'),
  path.join('.claude', 'skills'),
  path.join('.codex', 'skills'),
];

/** Canonical global skill root used by `npx skills -g`. */
export function standardGlobalSkillRoot(homeDir = os.homedir()) {
  return path.join(homeDir, '.agents', 'skills');
}

function normalizeComparablePath(targetPath, platform = process.platform) {
  const raw = String(targetPath ?? '').trim();
  if (!raw) return '';
  let resolved;
  try {
    resolved = realpathSync(raw);
  } catch {
    resolved = path.resolve(raw);
  }
  const normalized = resolved.replace(/[\\/]+$/, '');
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** Whether `skillRoot` points at the standard global `~/.agents/skills` directory. */
export function isStandardGlobalSkillRoot(skillRoot, homeDir = os.homedir(), { platform = process.platform } = {}) {
  const actual = normalizeComparablePath(skillRoot, platform);
  const expected = normalizeComparablePath(standardGlobalSkillRoot(homeDir), platform);
  return Boolean(actual) && actual === expected;
}

/**
 * Read-only parser for the `npx skills` global lock file (`<parent>/.skill-lock.json`).
 * Missing or malformed lock files degrade gracefully to an empty result.
 */
export async function readSkillLock(skillRoot) {
  const empty = { exists: false, skills: {}, lastSelectedAgents: [] };
  const root = String(skillRoot ?? '').trim();
  if (!root) return empty;
  const lockPath = path.join(path.dirname(path.resolve(root)), '.skill-lock.json');
  let raw;
  try {
    raw = await fs.readFile(lockPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return empty;
    return empty;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    const skills = parsed.skills && typeof parsed.skills === 'object' && !Array.isArray(parsed.skills)
      ? parsed.skills
      : {};
    const lastSelectedAgents = Array.isArray(parsed.lastSelectedAgents)
      ? parsed.lastSelectedAgents.filter(item => typeof item === 'string' && item.trim())
      : [];
    return { exists: true, skills, lastSelectedAgents };
  } catch {
    return empty;
  }
}

function classifyManagedBy(lock, id) {
  const entry = lock?.skills && Object.prototype.hasOwnProperty.call(lock.skills, id) ? lock.skills[id] : null;
  const source = typeof entry?.source === 'string' && entry.source.trim() ? entry.source.trim() : null;
  if (!source) return { managedBy: 'untracked', lockSource: null };
  if (source === UPSTREAM_SKILL_SOURCE) return { managedBy: 'skills-cli', lockSource: UPSTREAM_SKILL_SOURCE };
  return { managedBy: 'other-source', lockSource: source };
}

function directoryExists(candidate) {
  try {
    return existsSync(candidate) && statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolve the active skill directory and where the choice came from.
 * Priority: MATT_DECK_SKILLS env override → configured skillRoot → first
 * existing common directory (~/.agents/skills, ~/.claude/skills,
 * ~/.codex/skills) → fallback ~/.agents/skills.
 * @returns {{ root: string, source: 'env'|'configured'|'auto'|'default' }}
 */
export function resolveSkillRoot({
  envSkillRoot = process.env.MATT_DECK_SKILLS,
  configuredSkillRoot = '',
  homeDir = os.homedir(),
  existsSyncImpl = directoryExists,
} = {}) {
  const env = String(envSkillRoot ?? '').trim();
  if (env) return { root: env, source: 'env' };
  const configured = String(configuredSkillRoot ?? '').trim();
  if (configured) return { root: configured, source: 'configured' };
  const candidates = AUTO_SKILL_ROOT_CANDIDATES.map(relative => path.join(homeDir, relative));
  for (const candidate of candidates) {
    if (existsSyncImpl(candidate)) return { root: candidate, source: 'auto' };
  }
  return { root: candidates[0], source: 'default' };
}

/**
 * Matt Pocock skill roster (github.com/mattpocock/skills), keyed by upstream
 * skill directory name. The Chinese label is the display name; skills missing
 * a label fall back to their SKILL.md frontmatter name or the id itself.
 */
export const TRACKED_SKILLS = [
  ['to-spec', '整理交付规格'],
  ['to-tickets', '拆分实施票'],
  ['implement-spec', '逐票实施规格'],
  ['implement', '实施单项工作'],
  ['wayfinder', '绘制探索地图'],
  ['grilling', '推敲设计细节'],
  ['grill-with-docs', '推敲并记录设计'],
  ['grill-me', '逐项推敲设计'],
  ['research', '调查问题'],
  ['prototype', '验证设计原型'],
  ['domain-modeling', '梳理领域术语'],
  ['triage', '分流外部问题'],
  ['code-review', '核对实现与规格'],
  ['handoff', '交接给新会话'],
  ['chief-of-staff', '维护工作记忆'],
  ['retro', '复盘工作过程'],
  ['setup-matt-pocock-skills', '配置项目任务跟踪方式'],
  ['loop-me', '整理可复用流程'],
  ['ask-matt', '向 Matt 质询设计'],
  ['codebase-design', '设计代码库结构'],
  ['diagnosing-bugs', '诊断缺陷根因'],
  ['improve-codebase-architecture', '改进代码库架构'],
  ['pr', '提交变更评审'],
  ['tdd', '按测试驱动实施'],
  ['wizard', '运行向导式问答'],
  ['teach', '边做边教'],
  ['to-questionnaire', '整理需求问卷'],
  ['wait-what', '核对认知偏差'],
  ['writing-for-agents', '为 Agent 而写'],
  ['git-guardrails-claude-code', '配置 Git 护栏'],
  ['migrate-to-shoehorn', '迁移到 Shoehorn'],
  ['scaffold-exercises', '搭建练习脚手架'],
  ['setup-pre-commit', '配置预提交钩子'],
  ['claude-handoff', '交接给 Claude 会话'],
  ['perfect-docs', '打磨项目文档'],
  ['setup-ts-deep-modules', '配置 TS 深模块'],
  ['software-factory', '流水线化软件生产'],
  ['writing-beats', '规划写作节奏'],
  ['writing-fragments', '组织写作片段'],
  ['writing-shape', '设计文档结构'],
];

const TRACKED_LABELS = new Map(TRACKED_SKILLS);
const TRACKED_ORDER = new Map(TRACKED_SKILLS.map(([id], index) => [id, index]));
const CJK_PATTERN = /[\u4e00-\u9fff]/;

/**
 * Bilingual display name for a tracked Matt skill: the Chinese label in zh-CN,
 * and the original Matt Pocock skill name in English.
 */
export function trackedSkillName(id, locale = getLocale()) {
  const resolved = normalizeLocale(locale) || getLocale();
  const translated = t(`skills.catalog.${id}.name`, undefined, resolved);
  if (translated && translated !== `skills.catalog.${id}.name`) return translated;
  return resolved === 'zh-CN' ? TRACKED_LABELS.get(id) ?? id : id;
}

/** Canonical one-line description for a tracked Matt skill in the given locale. */
export function trackedSkillDescription(id, locale = getLocale()) {
  const resolved = normalizeLocale(locale) || getLocale();
  const translated = t(`skills.catalog.${id}.description`, undefined, resolved);
  return translated === `skills.catalog.${id}.description` ? null : translated;
}

function localizeSkillDescription(localDescription, id, locale) {
  const text = typeof localDescription === 'string' && localDescription.trim() ? localDescription.trim() : '';
  if (locale === 'en') {
    if (text && !CJK_PATTERN.test(text)) return text;
    return trackedSkillDescription(id, 'en') || text || null;
  }
  return text || trackedSkillDescription(id, locale);
}

/** Sorted bilingual view of the tracked Matt Pocock skill roster. */
export function getTrackedSkills(locale = getLocale()) {
  const resolved = normalizeLocale(locale) || getLocale();
  return TRACKED_SKILLS.map(([id]) => ({
    id,
    name: trackedSkillName(id, resolved),
    description: trackedSkillDescription(id, resolved),
  }));
}

function cleanScalar(raw) {
  const value = raw.trim();
  if (!value || value === 'null' || value === '~') return null;
  return value;
}

function unquoteDouble(raw) {
  return raw.replace(/\\(["\\ntr])/g, (_, ch) => ({ '"': '"', '\\': '\\', n: ' ', t: ' ', r: '' }[ch] ?? ch));
}

function unquoteSingle(raw) {
  return raw.replace(/''/g, "'");
}

function stripInlineComment(line) {
  return line.replace(/\s+#.*$/, '').trim();
}

function readYamlScalar(lines, index, initialRest, allowContinuation = true) {
  const rest = initialRest.trim();
  if (/^[>|][+-]?[0-9]*(?:\s+#.*)?$/.test(rest)) {
    const parts = [];
    let cursor = index + 1;
    while (cursor < lines.length) {
      const line = lines[cursor];
      if (!line.trim()) {
        cursor += 1;
        continue;
      }
      if (!/^[ \t]+/.test(line)) break;
      parts.push(line.trim());
      cursor += 1;
    }
    const joined = parts.join(' ').replace(/\s+/g, ' ').trim();
    return [joined || null, cursor];
  }

  if (rest.startsWith('"')) {
    let buffer = rest.slice(1);
    let cursor = index;
    const findClosing = text => {
      for (let i = 0; i < text.length; i += 1) {
        if (text[i] === '\\') { i += 1; continue; }
        if (text[i] === '"') return i;
      }
      return -1;
    };
    let end = findClosing(buffer);
    while (end === -1 && cursor + 1 < lines.length) {
      cursor += 1;
      buffer += ' ' + lines[cursor].trim();
      end = findClosing(buffer);
    }
    const content = end === -1 ? buffer : buffer.slice(0, end);
    return [cleanScalar(unquoteDouble(content).replace(/\s+/g, ' ')), cursor + 1];
  }

  if (rest.startsWith("'")) {
    let buffer = rest.slice(1);
    let cursor = index;
    const findClosing = text => {
      for (let i = 0; i < text.length; i += 1) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") { i += 1; continue; }
          return i;
        }
      }
      return -1;
    };
    let end = findClosing(buffer);
    while (end === -1 && cursor + 1 < lines.length) {
      cursor += 1;
      buffer += ' ' + lines[cursor].trim();
      end = findClosing(buffer);
    }
    const content = end === -1 ? buffer : buffer.slice(0, end);
    return [cleanScalar(unquoteSingle(content).replace(/\s+/g, ' ')), cursor + 1];
  }

  const head = rest.startsWith('#') ? '' : stripInlineComment(rest);
  if (!allowContinuation) {
    return [cleanScalar(head), index + 1];
  }

  const parts = head ? [head] : [];
  let cursor = index + 1;
  while (cursor < lines.length) {
    const line = lines[cursor];
    if (!line.trim()) break;
    if (!/^[ \t]+/.test(line) || /^[ \t]*[A-Za-z_][A-Za-z0-9_-]*\s*:/.test(line)) break;
    const trimmed = line.trim();
    if (!trimmed.startsWith('#')) parts.push(trimmed);
    cursor += 1;
  }
  return [cleanScalar(parts.join(' ').replace(/\s+/g, ' ')), cursor];
}

/**
 * Parse skill frontmatter strictly from a leading `--- ... ---` YAML block:
 * `name`, `description`, `version`, the trigger contract
 * (`disable-model-invocation`, `argument-hint`) and `metadata.version`.
 */
export function parseSkillFrontmatter(markdown) {
  const text = String(markdown ?? '').replace(/^\uFEFF/, '');
  const match = text.match(/^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/);
  if (!match) return { name: null, description: null, version: null, userInvoked: false, argumentHint: null };

  const block = match[1];
  if (!block) return { name: null, description: null, version: null, userInvoked: false, argumentHint: null };

  const lines = block.split(/\r?\n/);
  let name = null;
  let description = null;
  let version = null;
  let metadataVersion = null;
  let userInvoked = null;
  let argumentHint = null;

  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) {
      i += 1;
      continue;
    }
    const topMatch = line.match(/^([A-Za-z_][A-Za-z0-9_-]*):(.*)$/);
    if (!topMatch) {
      i += 1;
      continue;
    }
    const [, key, rest] = topMatch;
    if (key === 'name' || key === 'description' || key === 'version') {
      const [value, nextIndex] = readYamlScalar(lines, i, rest, key === 'description');
      if (key === 'name' && name === null) name = value;
      if (key === 'description' && description === null) description = value;
      if (key === 'version' && version === null) version = value;
      i = nextIndex;
      continue;
    }
    // Trigger contract: disable-model-invocation marks user-invoked workflow
    // skills (the /slash-command ones); absence means the model may decide to
    // use the skill on its own. argument-hint documents the call arguments.
    if (key === 'disable-model-invocation') {
      const [value, nextIndex] = readYamlScalar(lines, i, rest, false);
      if (userInvoked === null) userInvoked = value === 'true';
      i = nextIndex;
      continue;
    }
    if (key === 'argument-hint') {
      const [value, nextIndex] = readYamlScalar(lines, i, rest, false);
      if (argumentHint === null) argumentHint = value;
      i = nextIndex;
      continue;
    }
    if (key === 'metadata' && (!rest.trim() || rest.trim().startsWith('#'))) {
      let cursor = i + 1;
      while (cursor < lines.length) {
        const sub = lines[cursor];
        if (!sub.trim() || /^\s*#/.test(sub)) {
          cursor += 1;
          continue;
        }
        if (!/^[ \t]+/.test(sub)) break;
        const subMatch = sub.match(/^[ \t]+([A-Za-z_][A-Za-z0-9_-]*):(.*)$/);
        if (subMatch && subMatch[1] === 'version' && metadataVersion === null) {
          const [value, nextCursor] = readYamlScalar(lines, cursor, subMatch[2], false);
          metadataVersion = value;
          cursor = nextCursor;
          continue;
        }
        cursor += 1;
      }
      i = cursor;
      continue;
    }
    i += 1;
  }

  return {
    name: name || null,
    description: description || null,
    version: version || metadataVersion || null,
    userInvoked: userInvoked === true,
    argumentHint: argumentHint || null,
  };
}

async function safeEntries(directory) {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

/**
 * Read one local skill directory. Symlinks are resolved and must stay inside
 * `root`; anything unreadable or escaping returns null.
 */
async function readLocalSkill(root, id, fallbackName) {
  try {
    const actual = await fileInside(root, path.posix.join(id, 'SKILL.md'));
    const body = await readMarkdown(actual);
    const meta = parseSkillFrontmatter(body);
    return {
      file: actual,
      name: fallbackName || meta.name || id,
      metaName: meta.name,
      description: meta.description,
      version: meta.version,
      userInvoked: meta.userInvoked,
      argumentHint: meta.argumentHint,
      sha: gitBlobSha(normalizeEol(body)),
    };
  } catch {
    return null;
  }
}

function trackedRank(id) {
  const index = TRACKED_ORDER.get(id);
  return index === undefined ? Number.MAX_SAFE_INTEGER : index;
}

function sortTrackedFirst(locale) {
  return (a, b) => (trackedRank(a.id) - trackedRank(b.id)) || compareStrings(a.name, b.name, locale);
}

function baseRecord(presence) {
  return {
    scope: 'global',
    projectId: null,
    projectName: null,
    presence,
    upstreamPath: null,
    managedBy: null,
    lockSource: null,
  };
}

/**
 * Build the Matt Pocock maintenance catalog.
 *
 * With `upstream` (roster of { id, skillPath, sha } from mattpocock/skills):
 *   installed  — local directory present and readable;
 *   missing    — upstream roster entry without a local copy;
 *   extra      — real local directory not on the roster (source unknown);
 *   symlinks whose target is not on the roster are personal/cloud-sync
 *   skills and are not scanned.
 *
 * Without `upstream` (provider unavailable): degrade to installed + extra
 * classification by the local roster registry; the missing section hides.
 * Project-local `.agents/skills/` copies are never scanned.
 */
export async function skillCatalog({ skillRoot, upstream = null, lock: providedLock = null, locale } = {}) {
  const root = skillRoot || resolveSkillRoot().root;
  const activeLocale = normalizeLocale(locale) || getLocale();
  const lock = providedLock && typeof providedLock === 'object' ? providedLock : await readSkillLock(root);
  const local = new Map();
  for (const entry of await safeEntries(root)) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    local.set(entry.name, { symlink: entry.isSymbolicLink() });
  }

  if (upstream && Array.isArray(upstream.skills)) {
    const roster = [...upstream.skills].sort((a, b) =>
      (trackedRank(a.id) - trackedRank(b.id)) || String(a.id).localeCompare(String(b.id)));
    const rosterIds = new Set(roster.map(item => item.id));
    const installed = [];
    const missing = [];
    for (const item of roster) {
      const copy = await readLocalSkill(root, item.id, null);
      if (copy) {
        installed.push({
          ...baseRecord('installed'),
          ...classifyManagedBy(lock, item.id),
          id: item.id,
          name: activeLocale === 'en'
            ? copy.metaName || trackedSkillName(item.id, activeLocale)
            : trackedSkillName(item.id, activeLocale) || copy.name,
          file: copy.file,
          installed: true,
          description: localizeSkillDescription(copy.description, item.id, activeLocale),
          version: copy.version,
          userInvoked: copy.userInvoked,
          argumentHint: copy.argumentHint,
          sha: copy.sha,
          upstreamPath: item.skillPath,
          upstreamSha: item.sha ?? null,
        });
      } else {
        missing.push({
          ...baseRecord('missing'),
          id: item.id,
          name: trackedSkillName(item.id, activeLocale),
          file: null,
          installed: false,
          description: null,
          version: null,
          userInvoked: false,
          argumentHint: null,
          upstreamPath: item.skillPath,
          upstreamSha: item.sha ?? null,
        });
      }
    }
    const extras = [];
    for (const [name, info] of local) {
      if (info.symlink || rosterIds.has(name)) continue;
      const copy = await readLocalSkill(root, name, null);
      if (!copy) continue;
      extras.push({
        ...baseRecord('extra'),
        id: name,
        name: copy.name,
        file: copy.file,
        installed: true,
        description: copy.description,
        version: copy.version,
        userInvoked: copy.userInvoked,
        argumentHint: copy.argumentHint,
      });
    }
    extras.sort((a, b) => compareStrings(a.name, b.name, activeLocale));
    return [...installed, ...missing, ...extras];
  }

  const installed = [];
  const extras = [];
  for (const [name, info] of local) {
    if (info.symlink) continue;
    const copy = await readLocalSkill(root, name, null);
    if (!copy) continue;
    if (TRACKED_LABELS.has(name)) {
      installed.push({
        ...baseRecord('installed'),
        ...classifyManagedBy(lock, name),
        id: name,
        name: activeLocale === 'en'
          ? copy.metaName || trackedSkillName(name, activeLocale)
          : trackedSkillName(name, activeLocale) || copy.name,
        file: copy.file,
        installed: true,
        description: localizeSkillDescription(copy.description, name, activeLocale),
        version: copy.version,
        userInvoked: copy.userInvoked,
        argumentHint: copy.argumentHint,
        sha: copy.sha,
      });
    } else {
      extras.push({
        ...baseRecord('extra'),
        id: name,
        name: copy.name,
        file: copy.file,
        installed: true,
        description: copy.description,
        version: copy.version,
        userInvoked: copy.userInvoked,
        argumentHint: copy.argumentHint,
      });
    }
  }
  installed.sort(sortTrackedFirst(activeLocale));
  extras.sort((a, b) => compareStrings(a.name, b.name, activeLocale));
  return [...installed, ...extras];
}
