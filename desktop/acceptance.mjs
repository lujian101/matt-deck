import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileInside, issueRecord, MAX_DOC_BYTES, parseTriageLabelsDoc, projectCatalog, readMarkdown, resolveAuthorizedRoots, slash, within } from '../catalog.mjs';
import { getLocale, normalizeLocale, t } from '../public/i18n.mjs';

const statusLine = /^([ \t]*(?:\*\*)?Status(?:\*\*)?[ \t]*[:：](?:\*\*)?[ \t]*)(.+)$/i;
const revision = buffer => createHash('sha256').update(buffer).digest('hex');
const staleResult = locale => ({ ok: false, code: 'stale', error: t('desktop.acceptance.stale', undefined, locale) });
// Criteria sections share the catalog's recognition so the reject action
// unchecks exactly the checkboxes the parser reads.
const criteriaHeading = /^##[ \t]+(?:验收标准|验收条件|验收准则|验收要求|acceptance criteria|acceptance requirements|acceptance checklist)[ \t]*$/im;
const humanAcceptanceFieldLine = /^[ \t]*(?:\*\*)?(?:需人工验收|Human Acceptance)(?:\*\*)?[ \t]*[:：]/i;
const humanAcceptanceHeading = /^##[ \t]+(?:需人工验收|Human Acceptance)[ \t]*$/i;
const humanRecordHeading = /^##[ \t]+(?:人工验收记录|人工拍板记录|人工重开记录)[ \t]*$/;
const reviewStatus = /^(awaiting[-_ ]human[-_ ]acceptance|needs[-_ ]human[-_ ]acceptance|pending[-_ ]acceptance|待人工验收)$/i;
const MAX_HUMAN_NOTE_LENGTH = 500;

// The three human results a maintainer can register from the desktop detail
// panel. Each action names the triage roles its status word must come from
// (with a fallback for projects without a status-word table) and the record
// section plus line it appends.
const RESULT_ACTIONS = {
  accept: {
    prerequisite: issue => Boolean(issue.requiresHumanAcceptance && issue.acceptance),
    roles: ['resolved', 'done'],
    fallback: 'resolved',
    recordSection: '人工验收记录',
    recordLine: '人工验收通过',
    verify: (parsed, status) => parsed.complete && !parsed.acceptance && parsed.status === status,
    verifyKey: 'desktop.acceptance.verifyResolved',
    deniedKey: 'desktop.acceptance.denyNotAwaiting',
  },
  reject: {
    // Rejecting means the criteria were not met, so the checkboxes are
    // unchecked as well: with them still checked the ticket would derive
    // straight back into the pending-acceptance queue.
    prerequisite: issue => Boolean(issue.requiresHumanAcceptance && issue.acceptance),
    roles: ['ready-for-agent'],
    fallback: 'ready-for-agent',
    recordSection: '人工验收记录',
    recordLine: '人工验收不通过',
    uncheckCriteria: true,
    verify: (parsed, status) => !parsed.complete && !parsed.cancelled && parsed.status === status,
    verifyKey: 'desktop.acceptance.verifyReady',
    deniedKey: 'desktop.acceptance.denyNotAwaiting',
  },
  wontfix: {
    prerequisite: issue => Boolean(!issue.complete && !issue.cancelled),
    roles: ['wontfix'],
    fallback: 'wontfix',
    recordSection: '人工拍板记录',
    recordLine: '人工拍板不实施',
    verify: (parsed, status) => parsed.cancelled && parsed.status === status,
    verifyKey: 'desktop.acceptance.verifyWontfix',
    deniedKey: 'desktop.acceptance.denySettledWontfix',
  },
  reopen: {
    // Reopening a settled (complete or cancelled) ticket is the reversal path
    // for a mistaken acceptance or a decision that changed. Criteria checkboxes
    // are unchecked like a rejection: a completed ticket whose checkboxes stay
    // checked would derive straight back to complete.
    prerequisite: issue => Boolean(issue.complete || issue.cancelled),
    roles: ['ready-for-agent'],
    fallback: 'ready-for-agent',
    recordSection: '人工重开记录',
    recordLine: '人工重新打开',
    uncheckCriteria: true,
    verify: (parsed, status) => !parsed.complete && !parsed.cancelled && parsed.status === status,
    verifyKey: 'desktop.acceptance.verifyReady',
    deniedKey: 'desktop.acceptance.denyReopen',
  },
};

async function readStatusMap(root, allowedLinks = []) {
  const relative = 'docs/agents/triage-labels.md';
  try {
    return parseTriageLabelsDoc(await readMarkdown(await fileInside(root, relative, { allowedLinks })));
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return new Map();
    throw error;
  }
}

// Uncheck every checkbox inside the criteria sections (from the heading to the
// next heading), leaving the rest of the record untouched.
function uncheckCriteria(markdown) {
  const heading = criteriaHeading.exec(markdown);
  if (!heading) return markdown;
  const start = heading.index + heading[0].length;
  const next = markdown.slice(start).match(/^##[ \t]/m);
  const end = start + (next ? next.index : markdown.length - start);
  const section = markdown.slice(start, end).replace(/^([ \t]*[-*][ \t]+\[)[xX](\][ \t])/gm, '$1 $2');
  return markdown.slice(0, start) + section + markdown.slice(end);
}

function statusForRoles(statusMap, roles, fallback) {
  return [...statusMap].find(([, role]) => roles.includes(role))?.[0] ?? fallback;
}

function updateTicketStatus(markdown, issue, status, locale) {
  const newline = markdown.match(/\r?\n/)?.[0] ?? '\n';
  const parts = markdown.split(/(\r?\n)/);
  const header = parts.slice(0, 59);
  const statusRows = header.map((line, index) => ({
    index,
    match: index % 2 === 0 ? statusLine.exec(line.replace(/^\uFEFF/, '')) : null,
  })).filter(row => row.match);
  if (statusRows.length > 1) throw new Error(t('desktop.acceptance.duplicateStatus', undefined, locale));

  const row = statusRows[0];
  if (row?.match[2].trim() === issue.status) {
    const bom = parts[row.index].startsWith('\uFEFF') ? '\uFEFF' : '';
    parts[row.index] = bom + row.match[1] + status;
    return parts.join('');
  }
  if (!row && !issue.status) {
    const titleIndex = header.findIndex((line, index) => index % 2 === 0 && /^\uFEFF?[ \t]*#\s+\S/.test(line));
    if (titleIndex < 0 || titleIndex >= 58) throw new Error(t('desktop.acceptance.missingStatusAnchor', undefined, locale));
    parts.splice(titleIndex + 1, 0, newline, '**Status:** ' + status);
    return parts.join('');
  }
  throw new Error(t('desktop.acceptance.invalidStatusHeader', undefined, locale));
}

// Result notes stay on the appended log line: trim, fold line breaks into single spaces and cap at 500 chars.
function normalizeResultNote(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s*\r?\n\s*/g, ' ').slice(0, MAX_HUMAN_NOTE_LENGTH).trimEnd();
}

// Acceptance instructions keep multi-line layout inside the section body.
function normalizeSectionNote(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').trim().slice(0, MAX_HUMAN_NOTE_LENGTH).trimEnd();
}

function writeHumanResult(markdown, issue, statusMap, action, timestamp, note = '', locale) {
  const definition = RESULT_ACTIONS[action];
  const newline = markdown.match(/\r?\n/)?.[0] ?? '\n';
  const status = statusForRoles(statusMap, definition.roles, definition.fallback);
  let updated = updateTicketStatus(markdown, issue, status, locale);
  if (definition.uncheckCriteria) updated = uncheckCriteria(updated);
  const parsed = issueRecord(updated, path.basename(issue.path), issue.path, 0, issue.kind === 'exploration', statusMap);
  if (!definition.verify(parsed, status)) throw new Error(t(definition.verifyKey, undefined, locale));
  const separator = updated.endsWith(newline + newline) ? '' : updated.endsWith(newline) ? newline : newline + newline;
  const suffix = note ? '：' + note : '';
  return updated + separator + ['## ' + definition.recordSection, '', '- ' + definition.recordLine + '（Matt 工作台 · ' + timestamp + '）' + suffix, ''].join(newline);
}

function splitMarkdownLines(markdown) {
  const raw = markdown.split(/(\r?\n)/);
  const lines = [];
  for (let index = 0; index < raw.length; index += 2) {
    if (index + 1 < raw.length) lines.push({ text: raw[index], sep: raw[index + 1] });
    else if (raw[index]) lines.push({ text: raw[index], sep: '' });
  }
  return lines;
}

function joinMarkdownLines(lines) {
  return lines.map(line => line.text + line.sep).join('');
}

function removeSections(lines, pattern) {
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!pattern.test(lines[index].text)) continue;
    let end = index + 1;
    while (end < lines.length && !/^##\s+/.test(lines[end].text)) end++;
    let removeEnd = end;
    if (end < lines.length) {
      while (removeEnd > index + 1 && lines[removeEnd - 1].text.trim() === '') removeEnd--;
    }
    const beforeBlank = index > 0 && lines[index - 1].text.trim() === '';
    if (end === lines.length && beforeBlank) {
      lines.splice(index - 1, removeEnd - index + 1);
      index -= 1;
    } else {
      lines.splice(index, removeEnd - index);
      if (beforeBlank && index < lines.length && lines[index].text.trim() === '') lines.splice(index, 1);
    }
  }
}

function upsertSection(lines, pattern, title, note, newline, beforePattern) {
  const noteLines = note.split('\n').map(text => ({ text, sep: newline }));
  for (let index = 0; index < lines.length; index++) {
    if (!pattern.test(lines[index].text)) continue;
    let end = index + 1;
    while (end < lines.length && !/^##\s+/.test(lines[end].text)) end++;
    const replacement = [{ text: title, sep: newline }, { text: '', sep: newline }, ...noteLines];
    if (end < lines.length) replacement.push({ text: '', sep: newline });
    lines.splice(index, end - index, ...replacement);
    return;
  }
  const block = [{ text: title, sep: newline }, { text: '', sep: newline }, ...noteLines, { text: '', sep: newline }];
  const anchor = lines.findIndex(line => beforePattern.test(line.text));
  if (anchor >= 0) {
    if (anchor > 0 && lines[anchor - 1].text.trim() !== '') block.unshift({ text: '', sep: newline });
    lines.splice(anchor, 0, ...block);
    return;
  }
  block.pop();
  if (lines.length && lines[lines.length - 1].sep === '') lines[lines.length - 1].sep = newline;
  if (lines.length && lines[lines.length - 1].text.trim() !== '') lines.push({ text: '', sep: newline });
  lines.push(...block);
}

function writeHumanAcceptance(markdown, issue, statusMap, { required, note }, locale) {
  const hasBom = markdown.startsWith('\uFEFF');
  const source = hasBom ? markdown.slice(1) : markdown;
  const newline = source.match(/\r?\n/)?.[0] ?? '\n';
  const lines = splitMarkdownLines(source);
  const headerEnd = Math.min(30, lines.length);

  if (required) {
    const firstMarker = lines.slice(0, headerEnd).findIndex(line => humanAcceptanceFieldLine.test(line.text));
    if (firstMarker >= 0) {
      lines[firstMarker] = { text: '**需人工验收:** 是', sep: lines[firstMarker].sep || newline };
      for (let index = headerEnd - 1; index > firstMarker; index--) {
        if (humanAcceptanceFieldLine.test(lines[index].text)) lines.splice(index, 1);
      }
    } else {
      const statusIndex = lines.slice(0, headerEnd).findIndex(line => statusLine.test(line.text));
      const titleIndex = lines.slice(0, headerEnd).findIndex(line => /^#[ \t]+\S/.test(line.text));
      const anchor = statusIndex >= 0 ? statusIndex : titleIndex;
      if (anchor < 0) throw new Error(t('desktop.acceptance.missingAcceptanceAnchor', undefined, locale));
      lines.splice(anchor + 1, 0, { text: '**需人工验收:** 是', sep: newline });
    }
    if (note) upsertSection(lines, humanAcceptanceHeading, '## 需人工验收', note, newline, humanRecordHeading);
    else removeSections(lines, humanAcceptanceHeading);
  } else {
    for (let index = headerEnd - 1; index >= 0; index--) {
      if (humanAcceptanceFieldLine.test(lines[index].text)) lines.splice(index, 1);
    }
    removeSections(lines, humanAcceptanceHeading);
  }

  let updated = (hasBom ? '\uFEFF' : '') + joinMarkdownLines(lines);
  if (!required && (reviewStatus.test(issue.status) || reviewStatus.test(issue.canonicalStatus ?? ''))) {
    const status = statusForRoles(statusMap, ['ready-for-agent'], 'ready-for-agent');
    updated = updateTicketStatus(updated, issue, status, locale);
  }
  const parsed = issueRecord(updated, path.basename(issue.path), issue.path, 0, issue.kind === 'exploration', statusMap);
  if (required && !parsed.requiresHumanAcceptance) {
    throw new Error(t('desktop.acceptance.acceptanceMarkerFailed', undefined, locale));
  }
  if (!required && parsed.requiresHumanAcceptance) {
    throw new Error(t('desktop.acceptance.legacyReviewStillPresent', undefined, locale));
  }
  return updated;
}

export function createTicketWriter({ readConfigImpl, locale, getLocale: getLocaleImpl }) {
  const inFlight = new Set();
  const activeLocale = () => normalizeLocale(typeof getLocaleImpl === 'function' ? getLocaleImpl() : locale) || getLocale();

  return async function writeTicket(input, { prerequisite, deniedKey, build }) {
    const reqLocale = activeLocale();
    const { projectId, path: relative, sourceRevision } = input ?? {};
    if (typeof projectId !== 'string' || typeof relative !== 'string'
        || typeof sourceRevision !== 'string' || !/^[a-f0-9]{64}$/.test(sourceRevision)) {
      return { ok: false, error: t('desktop.acceptance.invalidIdentity', undefined, reqLocale) };
    }

    let key;
    let temporary;
    try {
      const config = await readConfigImpl();
      const project = config.projects?.find(item => item.id === projectId);
      if (!project) throw new Error(t('desktop.acceptance.projectNotFound', undefined, reqLocale));
      const catalog = await projectCatalog(project);
      const issue = catalog.features?.flatMap(feature => feature.issues).find(item => item.path === relative);
      if (!issue) throw new Error(t('desktop.acceptance.ticketNotFound', undefined, reqLocale));
      if (issue.sourceRevision !== sourceRevision) return staleResult(reqLocale);
      if (prerequisite && !prerequisite(issue)) throw new Error(t(deniedKey, undefined, reqLocale));

      const target = await fileInside(project.root, issue.path, { allowedLinks: project.allowedLinks });
      // Write-back admission keeps the original strict baseline for any link
      // component not covered by the registration: a plain (non-linked)
      // ticket resolves to the exact project path, otherwise the ticket must
      // sit strictly under a registered mount and its real path must stay
      // inside that mount's real root. fileInside above already rejected
      // unrelated, borrowed and second-level-escape links, so this is the
      // second line of defense, not a re-opening of internal soft links.
      const projectRealRoot = await fs.realpath(project.root);
      const expected = path.resolve(projectRealRoot, issue.path);
      if (path.relative(expected, target) !== '') {
        const boundary = await resolveAuthorizedRoots(project.root, project.allowedLinks);
        const logical = slash(issue.path);
        const covered = [...boundary.mounts.values()].some(({ relative: mount, mountReal }) => {
          const prefix = process.platform === 'win32' ? mount.toLowerCase() : mount;
          const file = process.platform === 'win32' ? logical.toLowerCase() : logical;
          return file.startsWith(prefix + '/') && within(mountReal, target);
        });
        if (!covered) throw new Error(t('desktop.acceptance.symlinkTicket', undefined, reqLocale));
      }
      const targetKey = process.platform === 'win32' ? target.toLowerCase() : target;
      if (inFlight.has(targetKey)) return { ok: false, error: t('desktop.acceptance.savingInFlight', undefined, reqLocale) };
      inFlight.add(targetKey);
      key = targetKey;

      await fs.access(target, constants.W_OK);
      const originalStat = await fs.lstat(target);
      if (!originalStat.isFile()) return staleResult(reqLocale);
      const original = await fs.readFile(target);
      if (revision(original) !== sourceRevision) return staleResult(reqLocale);
      const markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(original);
      const statusMap = await readStatusMap(project.root, project.allowedLinks);
      const updated = build({ markdown, issue, statusMap, project, locale: reqLocale });
      if (Buffer.byteLength(updated) > MAX_DOC_BYTES) throw new Error(t('desktop.acceptance.tooLarge', undefined, reqLocale));
      const candidate = path.join(path.dirname(target), '.matt-accept-' + randomUUID() + '.tmp');
      const handle = await fs.open(candidate, 'wx', originalStat.mode & 0o777);
      temporary = candidate;
      try {
        await handle.writeFile(updated, 'utf8');
        await handle.chmod(originalStat.mode & 0o777);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const currentStat = await fs.lstat(target);
      if (path.relative(target, await fs.realpath(target)) || !currentStat.isFile()
          || originalStat.dev !== currentStat.dev || originalStat.ino !== currentStat.ino
          || !original.equals(await fs.readFile(target))) return staleResult(reqLocale);
      await fs.rename(temporary, target);
      temporary = undefined;
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error?.code ? t('desktop.acceptance.saveFailed', undefined, reqLocale) : error.message };
    } finally {
      if (temporary) await fs.unlink(temporary).catch(() => {});
      if (key) inFlight.delete(key);
    }
  };
}

export function createTicketAcceptance({
  readConfigImpl,
  now = () => new Date(),
  locale,
  getLocale: getLocaleImpl,
  writer = createTicketWriter({ readConfigImpl, locale, getLocale: getLocaleImpl }),
}) {
  const activeLocale = () => normalizeLocale(typeof getLocaleImpl === 'function' ? getLocaleImpl() : locale) || getLocale();
  return async function acceptTicket(input) {
    const { projectId, path: relative, sourceRevision, action = 'accept', note = '' } = input ?? {};
    const definition = RESULT_ACTIONS[action];
    if (!definition) return { ok: false, error: t('desktop.acceptance.unsupportedAction', undefined, activeLocale()) };
    const normalizedNote = normalizeResultNote(note);
    return writer(
      { projectId, path: relative, sourceRevision },
      {
        prerequisite: definition.prerequisite,
        deniedKey: definition.deniedKey,
        build: ({ markdown, issue, statusMap, locale }) => writeHumanResult(markdown, issue, statusMap, action, now().toISOString(), normalizedNote, locale),
      },
    );
  };
}

export function createHumanAcceptanceEditor({ readConfigImpl, locale, getLocale: getLocaleImpl, writer = createTicketWriter({ readConfigImpl, locale, getLocale: getLocaleImpl }) }) {
  const activeLocale = () => normalizeLocale(typeof getLocaleImpl === 'function' ? getLocaleImpl() : locale) || getLocale();
  return async function setHumanAcceptance(input) {
    const { projectId, path: relative, sourceRevision, required, note = '' } = input ?? {};
    if (typeof required !== 'boolean') return { ok: false, error: t('desktop.acceptance.invalidRequired', undefined, activeLocale()) };
    if (note !== undefined && note !== null && typeof note !== 'string') {
      return { ok: false, error: t('desktop.acceptance.invalidNote', undefined, activeLocale()) };
    }
    const normalizedNote = normalizeSectionNote(note);
    return writer(
      { projectId, path: relative, sourceRevision },
      {
        prerequisite: issue => Boolean(!issue.complete && !issue.cancelled),
        deniedKey: 'desktop.acceptance.denySettledToggle',
        build: ({ markdown, issue, statusMap, locale: reqLocale }) => writeHumanAcceptance(markdown, issue, statusMap, { required, note: normalizedNote }, reqLocale),
      },
    );
  };
}
