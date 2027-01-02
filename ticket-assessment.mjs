import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isPathAllowedByRoots, resolveAuthorizedRoots } from './catalog.mjs';

const DIMENSIONS = ['scope', 'logic', 'uncertainty', 'compatibility', 'verification'];
const HASH = /^[a-f0-9]{64}(?![\s\S])/;
const TICKET_PATH = /^issues\/[0-9][^/\\:\r\n\0]*\.[mM][dD](?![\s\S])/;
// Python's str.strip()/splitlines() semantics used by assessment rubric v1.
const LINE_END = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;
const WHITE = '[\\x09-\\x0d\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const whiteChar = new RegExp('^' + WHITE + '$');
const trimEnd = text => {
  let end = text.length;
  while (end > 0 && whiteChar.test(text[end - 1])) end--;
  return text.slice(0, end);
};
const trim = text => trimEnd(text).replace(new RegExp('^' + WHITE + '+'), '');
const SKIPPED_SECTIONS = new Set(['验收记录', '实施记录', '进度记录', 'Verification log']);
const MAP_SKIPPED_SECTIONS = new Set([
  '当前唯一下一步', '当前推进', '当前位置', '最新断点', '当前决策顺序',
  'current focus', 'next step', 'current position', 'frontier',
]);
const HEADING = new RegExp('^(#{1,6})' + WHITE + '+(.+)$');
const METADATA = new RegExp('^(?:\\*\\*)?(?:status|状态|updated|进度回执|完成时间|提交编号)(?:\\*\\*)?' + WHITE + '*[:：]', 'iu');
const CHECKBOX = new RegExp('^(' + WHITE + '*[-+*]' + WHITE + '+)\\[[ xX]\\]');
const TYPE_FIELD = /^\s*(?:\*\*)?Type(?:\*\*)?\s*[:：](?:\*\*)?\s*(.+)$/im;
const EXPLORATION_TYPE = /^(?:research|prototype|grilling|task)$/i;

function isExplorationTicket(text, hasMap) {
  if (!hasMap) return false;
  const head = text.replace(/^\uFEFF/, '').split(/\r?\n/).slice(0, 30).join('\n');
  const type = head.match(TYPE_FIELD)?.[1].trim() ?? '';
  return EXPLORATION_TYPE.test(type);
}

function sourceHash(text, { isMap = false } = {}) {
  const lines = [];
  let skip = 0;
  let fence = null;
  for (const raw of text.replace(/^\uFEFF/, '').split(LINE_END)) {
    let line = trimEnd(raw);
    if (fence) {
      if (new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}$').test(line)) fence = null;
    } else {
      const opening = line.match(/^ {0,3}(`{3,}|~{3,})/);
      const heading = line.match(HEADING);
      if (opening) fence = opening[1];
      else if (heading) {
        if (skip && heading[1].length <= skip) skip = 0;
        const title = trim(heading[2]);
        if (SKIPPED_SECTIONS.has(title) || (isMap && MAP_SKIPPED_SECTIONS.has(title.toLowerCase()))) {
          skip = heading[1].length;
        }
      } else if (METADATA.test(line)) continue;
      else line = line.replace(CHECKBOX, '$1[ ]');
    }
    if (!skip) lines.push(line);
  }
  return createHash('sha256').update(trim(lines.join('\n')), 'utf8').digest('hex');
}

function fail(reason) {
  throw Object.assign(new Error(reason), { assessmentReason: reason });
}

function required(ok, reason = 'format') {
  if (!ok) fail(reason);
}

function readJson(text) {
  const raw = text.replace(/^\uFEFF/, '');
  let doc;
  try { doc = JSON.parse(raw); } catch { fail('format'); }
  // JSON.parse accepts duplicate keys. Walk the already-validated JSON tokens
  // and compare decoded keys at each object level, including escaped spellings.
  const scopes = [];
  const tokens = /"(?:\\.|[^"\\])*"(?:\s*:)?|[{}\[\]]/gs;
  for (const [token] of raw.matchAll(tokens)) {
    if (token === '{') scopes.push(new Set());
    else if (token === '[') scopes.push(null);
    else if (token === '}' || token === ']') scopes.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1));
      const keys = scopes.at(-1);
      required(!keys.has(key));
      keys.add(key);
    }
  }
  return doc;
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasKeys = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const hash = value => typeof value === 'string' && HASH.test(value);
const nonempty = value => typeof value === 'string' && trim(value) !== '';
const strings = value => Array.isArray(value) && value.length > 0 && value.every(nonempty) && new Set(value).size === value.length;

function validDateTime(value) {
  if (typeof value !== 'string') return false;
  const parts = value.match(/^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))(?![\s\S])/);
  if (!parts) return false;
  const [year, month, day, hour, minute, second, offsetHour = 0, offsetMinute = 0] = parts.slice(1).map(part => part === undefined ? undefined : Number(part));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] &&
    hour <= 23 && minute <= 59 && second <= 59 && offsetHour <= 23 && offsetMinute <= 59;
}

// Star caps per rubric version, mirroring the assessment skill's grader: the
// raw score bands give `min(5, floor(score / 2) + 1)` stars, v3 then caps
// routine work (uncertainty 0 with every dimension <= 1) at two stars, and
// v3 grants four stars only when uncertainty reaches 2 (three stars instead
// when scope, logic and uncertainty all stay below 2).
function gradeStars(dimensions, version, score) {
  let stars = Math.min(5, Math.floor(score / 2) + 1);
  if (version >= 3 && dimensions.uncertainty === 0 && Math.max(...Object.values(dimensions)) <= 1) stars = Math.min(stars, 2);
  if (version >= 2 && stars >= 4) {
    if (Math.max(dimensions.scope, dimensions.logic, dimensions.uncertainty) < 2) stars = 3;
    else if (dimensions.uncertainty < 2) stars = Math.min(stars, 4);
  }
  return stars;
}

function validate(doc) {
  required(hasKeys(doc, ['schemaVersion', 'rubricVersion', 'spec', 'specHash', 'assessedAt', 'tickets']));
  // Rubric v3 keeps v1's data structure and fingerprint semantics but tightens
  // the star caps (see gradeStars), so the same reader validates both; other
  // versions stay refused.
  required(doc.schemaVersion === 1 && (doc.rubricVersion === 1 || doc.rubricVersion === 3), 'version');
  required((doc.spec === 'spec.md' || doc.spec === 'map.md') && hash(doc.specHash) && validDateTime(doc.assessedAt));
  required(object(doc.tickets) && Object.keys(doc.tickets).length > 0);
  for (const [key, row] of Object.entries(doc.tickets)) {
    required(TICKET_PATH.test(key), 'source');
    required(hasKeys(row, ['sourceHash', 'difficulty', 'risk', 'riskReason', 'visibility', 'independentDelivery', 'checkpoint', 'capabilities', 'outcome', 'manualChecks']));
    required(hash(row.sourceHash));
    const d = row.difficulty;
    required(hasKeys(d, ['dimensions', 'score', 'stars', 'rationale']) && hasKeys(d.dimensions, DIMENSIONS));
    const values = Object.values(d.dimensions);
    required(values.every(value => Number.isInteger(value) && value >= 0 && value <= 2));
    const score = values.reduce((total, value) => total + value, 0);
    required(d.score === score && d.stars === gradeStars(d.dimensions, doc.rubricVersion, score) && nonempty(d.rationale));
    required(['low', 'medium', 'high', 'critical'].includes(row.risk) && nonempty(row.riskReason));
    required(['direct', 'scenario', 'developer', 'internal'].includes(row.visibility) && typeof row.independentDelivery === 'boolean');
    required(['recommended', 'optional', 'none'].includes(row.checkpoint));
    required(strings(row.capabilities) && nonempty(row.outcome) && strings(row.manualChecks));
  }
}

// Whether `logical` names the root of a mount the boundary registered and
// `canonical` is exactly that mount's resolved real directory: the link entry
// itself is then the authorized way in. Windows compares paths the way the
// file system does, matching catalog's keying.
function isRegisteredMountRoot(logical, canonical, boundary) {
  if (!boundary) return false;
  const key = value => (process.platform === 'win32' ? String(value).toLowerCase() : String(value));
  const mount = boundary.mounts.get(key(logical));
  return Boolean(mount) && key(canonical) === key(mount.mountReal);
}

// One path of the feature inventory: the entry itself must be a real file or
// directory, not a link, and its real path must pass the project's path
// boundary under its project-relative logical path. A feature inside a
// registered directory mount is therefore trusted, while a link below it, a
// sibling link to the same target, or a link leaving the project stays refused.
// The one exception is the feature directory itself when it is the root of a
// registered mount (`mountRoot: true`): the mount entry is a link by nature
// and is the authorized entry point, so it is trusted while everything below
// it stays real.
async function requireTrusted(target, logical, boundary, { directory = false, mountRoot = false } = {}) {
  const stat = await fs.lstat(target);
  const canonical = await fs.realpath(target);
  if (directory) {
    required(stat.isDirectory() || (mountRoot && isRegisteredMountRoot(logical, canonical, boundary)), 'source');
  } else {
    required(stat.isFile(), 'source');
  }
  required(isPathAllowedByRoots(logical, canonical, boundary, { allowMountItself: directory }), 'source');
  return stat;
}

async function readDirect(target, logical, boundary, maxBytes) {
  const stat = await requireTrusted(target, logical, boundary);
  required(stat.size <= maxBytes, 'read');
  const bytes = await fs.readFile(target);
  required(bytes.length <= maxBytes, 'read');
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { fail('format'); }
}

// Assessments are a companion to a discovered feature only. Never open a path
// supplied by the JSON document: every path comes from the inventory, must be
// a real entry rather than a link, and must pass the project's path boundary
// under its project-relative logical path, the boundary of `root`'s registered
// directory links (see `resolveAuthorizedRoots`). All fingerprints come from our
// inventory.
export async function readTicketAssessment(root, relDir, issues, maxBytes, boundary = null) {
  try {
    const context = boundary ?? await resolveAuthorizedRoots(root, []);
    const canonicalRoot = await fs.realpath(root);
    const dir = path.resolve(canonicalRoot, relDir);
    const file = path.join(dir, 'assessment.json');
    const base = relDir === '.' ? '' : relDir + '/';
    const logical = name => base + name;
    await requireTrusted(dir, relDir, context, { directory: true, mountRoot: true });
    try { await fs.lstat(file); } catch (error) {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    }
    const siblings = await fs.readdir(dir);
    if (!siblings.includes('assessment.json')) return undefined;
    const hasSpec = siblings.includes('spec.md');
    const hasMap = siblings.includes('map.md');
    required(hasSpec || hasMap, 'source');
    const anchor = hasSpec ? 'spec.md' : 'map.md';
    const anchorReason = anchor === 'map.md' ? 'map' : 'spec';
    const doc = readJson(await readDirect(file, logical('assessment.json'), context, maxBytes));
    validate(doc);
    const issuesDir = path.join(dir, 'issues');
    let names;
    try {
      await requireTrusted(issuesDir, logical('issues'), context, { directory: true });
      names = (await fs.readdir(issuesDir)).filter(name => /^[0-9][^\n]*\.md$/i.test(name));
    } catch (error) {
      if (error.code === 'ENOENT') return { status: 'stale', reason: 'coverage' };
      throw error;
    }
    const inventory = new Map();
    for (const name of names) {
      const key = 'issues/' + name;
      required(TICKET_PATH.test(key), 'source');
      const text = await readDirect(path.join(issuesDir, name), logical('issues/' + name), context, maxBytes);
      inventory.set(key, {
        fingerprint: sourceHash(text),
        exploration: isExplorationTicket(text, hasMap),
      });
    }
    const anchorText = await readDirect(path.join(dir, anchor), logical(anchor), context, maxBytes);
    if (doc.spec !== anchor || doc.specHash !== sourceHash(anchorText, { isMap: anchor === 'map.md' })) {
      return { status: 'stale', reason: anchorReason };
    }
    const requiredKeys = [...inventory.entries()].filter(([, item]) => !item.exploration).map(([key]) => key);
    if (requiredKeys.some(key => !Object.hasOwn(doc.tickets, key)) || Object.keys(doc.tickets).some(key => !inventory.has(key))) {
      return { status: 'stale', reason: 'coverage' };
    }
    const changed = new Set(requiredKeys.filter(key => doc.tickets[key].sourceHash !== inventory.get(key).fingerprint));
    for (const issue of issues) {
      if (issue.kind !== 'implementation') continue;
      const key = issue.path.slice(base.length);
      if (!inventory.has(key) || !Object.hasOwn(doc.tickets, key)) continue;
      if (changed.has(key)) issue.assessmentStale = true;
      else {
        const { sourceHash: omitted, ...display } = doc.tickets[key];
        issue.assessment = display;
      }
    }
    return { status: changed.size ? 'partial' : 'valid', assessedAt: doc.assessedAt };
  } catch (error) {
    return { status: 'invalid', reason: error.assessmentReason ?? 'read' };
  }
}
