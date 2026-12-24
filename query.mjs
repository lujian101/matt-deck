#!/usr/bin/env node
// Read-only local query command: it reads the same project registration as the
// desktop workbench (no desktop process needed) and lists registered projects,
// specs and tickets with the shared current-action judgment. Nothing is written:
// queries never touch the registration or any project file.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectCatalog, slash } from './catalog.mjs';
import { ISSUE_ACTION_IDS, issueAction, parseTicketRef, ticketRef } from './public/actions.mjs';
import { detectSystemLocale, normalizeLocale, resolveLocale, t } from './public/i18n.mjs';

const moduleRoot = path.dirname(fileURLToPath(import.meta.url));

const EXIT = Object.freeze({ OK: 0, READ_FAILED: 1, NOT_FOUND: 2, AMBIGUOUS: 3, USAGE: 4 });

export function helpText(locale = 'en') {
  const resolved = normalizeLocale(locale) || 'en';
  const actions = ISSUE_ACTION_IDS.join(t('common.listSeparator', undefined, resolved));
  return t('cli.help', { actions }, resolved);
}

/**
 * Resolve the CLI output locale: explicit `--lang` > explicit option > system
 * locale environment (`LC_ALL` / `LC_MESSAGES` / `LANG`) or OS locale.
 * `zh*` maps to `zh-CN`; every other locale maps to `en`.
 */
export function resolveCliLocale({ lang, locale, env = process.env } = {}) {
  const explicit = normalizeLocale(lang) || normalizeLocale(locale);
  if (explicit) return explicit;
  const system = env?.LC_ALL || env?.LC_MESSAGES || env?.LANG || detectSystemLocale();
  return resolveLocale({ systemLocale: system });
}

function localizeCatalogError(message, locale) {
  if (message === '当前设备无法访问该项目目录') return t('backend.errors.projectUnreachable', undefined, locale);
  if (message === '暂时无法读取项目记录') return t('backend.errors.projectReadFailed', undefined, locale);
  return message;
}

const APP_DIR_NAME = 'matt-deck';

/**
 * The packaged local data dir the desktop app writes to on each platform
 * (Electron's appData plus the app folder): `%APPDATA%` on Windows,
 * `~/Library/Application Support` on macOS, `$XDG_CONFIG_HOME` or `~/.config`
 * on Linux. Returns '' when the platform's variable is missing, so callers
 * skip the candidate instead of guessing.
 */
export function resolvePackagedDataDir({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') return env.APPDATA ? path.join(String(env.APPDATA), APP_DIR_NAME) : '';
  const home = String(env.HOME ?? '').trim();
  if (!home) return '';
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_DIR_NAME);
  if (platform === 'linux') {
    const xdg = String(env.XDG_CONFIG_HOME ?? '').trim();
    // The XDG spec ignores relative values and falls back to ~/.config.
    return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.config'), APP_DIR_NAME);
  }
  return '';
}

/**
 * Ordered registration candidates: explicit data-dir override, the repo-local
 * development data dir, the packaged local data dir, then the browser-mode
 * file at the repo root. Only the override is required to exist.
 */
export function registryCandidates({ repoRoot = moduleRoot, env = process.env, platform = process.platform } = {}) {
  const candidates = [];
  const override = String(env.MATT_DECK_DATA_DIR ?? '').trim();
  if (override) candidates.push({ file: path.join(path.resolve(override), 'deck.json'), required: true });
  candidates.push({ file: path.join(repoRoot, '.desktop-data', 'deck.json'), required: false });
  const packagedDataDir = resolvePackagedDataDir({ platform, env });
  if (packagedDataDir) candidates.push({ file: path.join(packagedDataDir, 'deck.json'), required: false });
  candidates.push({ file: path.join(repoRoot, 'deck.local.json'), required: false });
  return candidates;
}

/**
 * Locate the deck registration the desktop workbench would read, in the order
 * `registryCandidates` lists. `platform` decides which packaged data dir counts.
 */
export async function resolveRegistryPath({ repoRoot = moduleRoot, env = process.env, platform = process.platform, locale } = {}) {
  for (const candidate of registryCandidates({ repoRoot, env, platform })) {
    try {
      await fs.access(candidate.file);
      return candidate.file;
    } catch (error) {
      if (candidate.required) {
        throw queryError(EXIT.READ_FAILED, 'read-failed', t('cli.errors.registryDirMissing', { path: candidate.file }, locale));
      }
    }
  }
  throw queryError(EXIT.READ_FAILED, 'read-failed', t('cli.errors.registryMissing', undefined, locale));
}

async function readRegistry(configPath, locale) {
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(configPath, 'utf8'));
  } catch (error) {
    const reason = error.code === 'ENOENT'
      ? t('cli.errors.registryInvalidJson', undefined, locale)
      : t('cli.errors.registryInvalidSyntax', undefined, locale);
    throw queryError(EXIT.READ_FAILED, 'read-failed', t('cli.errors.registryReadFailed', { reason }, locale));
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw queryError(EXIT.READ_FAILED, 'read-failed', t('cli.errors.registryInvalidShape', undefined, locale));
  }
  if (!Array.isArray(parsed.projects)) parsed.projects = [];
  return parsed;
}

function queryError(exitCode, code, message, extra = {}) {
  const error = new Error(message);
  error.exitCode = exitCode;
  error.errorBody = { code, message, ...extra };
  return error;
}

/**
 * Resolve one entry by unique id, then by exact display name, then by unique
 * partial display name. Anything else reports missing or ambiguous candidates.
 */
export function resolveByName(entries, raw, { idOf, nameOf }) {
  const needle = String(raw ?? '').trim().toLowerCase();
  if (!needle) return { missing: true };
  const byId = entries.find(entry => String(idOf(entry)).toLowerCase() === needle);
  if (byId) return { item: byId };
  const exact = entries.filter(entry => String(nameOf(entry)).trim().toLowerCase() === needle);
  if (exact.length === 1) return { item: exact[0] };
  if (exact.length > 1) return { ambiguous: exact };
  const partial = entries.filter(entry => String(nameOf(entry)).trim().toLowerCase().includes(needle));
  if (partial.length === 1) return { item: partial[0] };
  if (partial.length > 1) return { ambiguous: partial };
  return { missing: true };
}

const KNOWN_FLAGS = new Set(['project', 'spec', 'type', 'action', 'ref', 'lang', 'help']);

function parseArgs(argv) {
  const args = [...argv];
  const command = args.length && !args[0].startsWith('-') ? args.shift() : '';
  const flags = {};
  while (args.length) {
    const token = args.shift();
    if (!token.startsWith('--')) return { errorKey: 'cli.errors.unknownArg', errorParams: { arg: token } };
    const eq = token.indexOf('=');
    if (eq !== -1) {
      const key = token.slice(2, eq);
      if (!KNOWN_FLAGS.has(key)) return { errorKey: 'cli.errors.unknownArg', errorParams: { arg: token.slice(0, eq) } };
      flags[key] = token.slice(eq + 1);
    } else {
      const key = token.slice(2);
      if (!KNOWN_FLAGS.has(key)) return { errorKey: 'cli.errors.unknownArg', errorParams: { arg: token } };
      // A missing value is a usage error, never a name that fails to resolve:
      // `--spec` at the end must not read as "spec named true".
      if (key !== 'help' && (args[0] === undefined || args[0].startsWith('--'))) {
        return { errorKey: 'cli.errors.missingValue', errorParams: { key }, flags };
      }
      const value = key === 'help' ? 'true' : args.shift();
      flags[key] = value;
    }
  }
  return { command, flags };
}

const TICKET_TYPES = new Set(['implementation', 'exploration', 'research', 'prototype', 'grilling', 'task']);

function matchesType(issue, type) {
  const wanted = String(type).trim().toLowerCase();
  if (wanted === 'implementation') return issue.kind !== 'exploration';
  if (wanted === 'exploration') return issue.kind === 'exploration';
  return String(issue.type ?? '').trim().toLowerCase() === wanted;
}

function specRecord(feature) {
  return { id: feature.id, name: feature.name, tickets: (feature.issues ?? []).length };
}

function ticketRecord(project, feature, issue, locale) {
  const action = issueAction(issue, { issues: feature.issues ?? [], locale });
  return {
    ref: ticketRef(project.id, feature.id, issue.id),
    id: issue.id,
    name: issue.name,
    kind: issue.kind,
    type: issue.type || '',
    status: issue.status || '',
    requiresHumanAcceptance: Boolean(issue.requiresHumanAcceptance),
    path: issue.path,
    action: { id: action.id, label: action.label },
    reasons: action.reasons,
    // The human requirement as written in the record; empty when the record
    // names none, so a dispatching agent can tell "unspecified" from "missing".
    request: String(issue.requestText ?? '').trim(),
    spec: { id: feature.id, name: feature.name },
    project: { id: project.id, name: project.name || project.id },
  };
}

async function queryProjects(registry, now, locale) {
  const projects = [];
  for (const project of registry.projects) {
    const catalog = await projectCatalog(project);
    if (catalog.error) {
      projects.push({ id: project.id, name: project.name || project.id, root: project.root, error: localizeCatalogError(catalog.error, locale) });
      continue;
    }
    projects.push({
      id: project.id,
      name: project.name || project.id,
      root: project.root,
      specs: (catalog.features ?? []).map(feature => specRecord(feature)),
    });
  }
  return { ok: true, queriedAt: now(), projects };
}

async function queryTickets(registry, flags, now, locale) {
  if (!flags.project) throw queryError(EXIT.USAGE, 'usage', t('cli.errors.missingProjectFlag', undefined, locale));
  const resolvedProject = resolveByName(registry.projects, flags.project, {
    idOf: item => item.id,
    nameOf: item => item.name || item.id,
  });
  const listSeparator = t('common.listSeparator', undefined, locale);
  if (resolvedProject.ambiguous) {
    throw queryError(EXIT.AMBIGUOUS, 'ambiguous-project', t('cli.errors.ambiguousProject', { name: flags.project }, locale), {
      candidates: resolvedProject.ambiguous.map(item => ({ id: item.id, name: item.name || item.id })),
    });
  }
  if (resolvedProject.missing) {
    throw queryError(EXIT.NOT_FOUND, 'project-not-found', t('cli.errors.projectNotFound', { project: flags.project }, locale));
  }
  if (flags.type && !TICKET_TYPES.has(String(flags.type).trim().toLowerCase())) {
    throw queryError(EXIT.USAGE, 'usage', t('cli.errors.invalidType', { type: flags.type, allowed: [...TICKET_TYPES].join(listSeparator) }, locale));
  }
  if (flags.action && !ISSUE_ACTION_IDS.includes(String(flags.action).trim().toLowerCase())) {
    throw queryError(EXIT.USAGE, 'usage', t('cli.errors.invalidAction', { action: flags.action, allowed: ISSUE_ACTION_IDS.join(listSeparator) }, locale));
  }
  const project = resolvedProject.item;
  const catalog = await projectCatalog(project);
  if (catalog.error) {
    throw queryError(EXIT.READ_FAILED, 'read-failed', t('cli.errors.projectReadFailed', {
      project: project.name || project.id,
      error: localizeCatalogError(catalog.error, locale),
    }, locale));
  }
  let features = catalog.features ?? [];
  let spec;
  if (flags.spec) {
    const resolvedSpec = resolveByName(features, flags.spec, {
      idOf: item => item.id,
      nameOf: item => item.name || item.id,
    });
    if (resolvedSpec.ambiguous) {
      throw queryError(EXIT.AMBIGUOUS, 'ambiguous-spec', t('cli.errors.ambiguousSpec', { name: flags.spec }, locale), {
        candidates: resolvedSpec.ambiguous.map(item => ({ id: item.id, name: item.name || item.id })),
      });
    }
    if (resolvedSpec.missing) {
      throw queryError(EXIT.NOT_FOUND, 'spec-not-found', t('cli.errors.specNotFound', { project: project.name || project.id, spec: flags.spec }, locale));
    }
    spec = resolvedSpec.item;
    features = [spec];
  }
  let tickets = features.flatMap(feature => (feature.issues ?? []).map(issue => ticketRecord(project, feature, issue, locale)));
  if (flags.type) tickets = tickets.filter(ticket => matchesType(ticket, flags.type));
  if (flags.action) {
    const wanted = String(flags.action).trim().toLowerCase();
    tickets = tickets.filter(ticket => ticket.action.id === wanted);
  }
  return {
    ok: true,
    queriedAt: now(),
    project: { id: project.id, name: project.name || project.id },
    ...(spec ? { spec: { id: spec.id, name: spec.name } } : {}),
    count: tickets.length,
    tickets,
  };
}

async function queryTicket(registry, flags, now, locale) {
  if (!flags.ref) throw queryError(EXIT.USAGE, 'usage', t('cli.errors.missingRefFlag', undefined, locale));
  const parsed = parseTicketRef(flags.ref);
  if (!parsed) throw queryError(EXIT.USAGE, 'usage', t('cli.errors.invalidRef', { ref: flags.ref }, locale));
  const project = registry.projects.find(item => String(item.id) === parsed.projectId);
  if (!project) throw queryError(EXIT.NOT_FOUND, 'project-not-found', t('cli.errors.projectNotFound', { project: parsed.projectId }, locale));
  const catalog = await projectCatalog(project);
  if (catalog.error) {
    throw queryError(EXIT.READ_FAILED, 'read-failed', t('cli.errors.projectReadFailed', {
      project: project.name || project.id,
      error: localizeCatalogError(catalog.error, locale),
    }, locale));
  }
  const feature = (catalog.features ?? []).find(item => String(item.id) === parsed.featureId);
  if (!feature) throw queryError(EXIT.NOT_FOUND, 'spec-not-found', t('cli.errors.specNotFound', { project: project.name || project.id, spec: parsed.featureId }, locale));
  const issue = (feature.issues ?? []).find(item => String(item.id) === parsed.issueId);
  if (!issue) throw queryError(EXIT.NOT_FOUND, 'ticket-not-found', t('cli.errors.ticketNotFound', { spec: feature.name || feature.id, id: parsed.issueId }, locale));
  const siblings = feature.issues ?? [];
  const blockers = (issue.blockerIds ?? []).map(id => {
    const found = siblings.find(item => String(item.id) === String(id));
    if (!found) return { id: String(id), missing: true };
    const action = issueAction(found, { issues: siblings, locale });
    return {
      id: String(id),
      ref: ticketRef(project.id, feature.id, found.id),
      name: found.name,
      status: found.status || '',
      action: { id: action.id, label: action.label },
    };
  });
  const criteriaItems = Array.isArray(issue.criteriaItems) ? issue.criteriaItems : [];
  return {
    ok: true,
    queriedAt: now(),
    ref: ticketRef(project.id, feature.id, issue.id),
    ticket: {
      ...ticketRecord(project, feature, issue, locale),
      canonicalStatus: issue.canonicalStatus || '',
      blockers,
      // Every acceptance criterion as written; an empty list reads as a
      // missing basis so the dispatcher knows to complete it before handoff.
      criteria: {
        items: criteriaItems,
        checked: issue.criteria?.checked ?? 0,
        total: issue.criteria?.total ?? 0,
        missing: criteriaItems.length === 0,
      },
      source: {
        path: issue.path,
        absolute: slash(path.join(project.root, issue.path)),
      },
    },
  };
}

/**
 * Run one query. Returns { exitCode, locale, data?, error?, help? } without touching
 * stdout/stderr, so tests drive it directly; the CLI entry below only prints.
 */
function extractLangFlag(argv) {
  for (let i = 0; i < argv.length; i++) {
    const token = String(argv[i] ?? '');
    if (token === '--lang' && i + 1 < argv.length && !String(argv[i + 1]).startsWith('--')) return argv[i + 1];
    if (token.startsWith('--lang=')) return token.slice('--lang='.length);
  }
  return undefined;
}

export async function runQuery(argv, { repoRoot = moduleRoot, env = process.env, platform = process.platform, now = () => new Date().toISOString(), locale } = {}) {
  const fallbackLocale = resolveCliLocale({ locale, env });
  const langFlag = extractLangFlag(argv);
  const cliLocale = langFlag !== undefined
    ? normalizeLocale(langFlag) || fallbackLocale
    : fallbackLocale;
  if (langFlag !== undefined && !normalizeLocale(langFlag)) {
    return { exitCode: EXIT.USAGE, locale: cliLocale, error: { code: 'usage', message: t('cli.errors.invalidLang', { value: langFlag }, cliLocale) } };
  }
  const parsed = parseArgs(argv);
  if (parsed.errorKey) {
    return { exitCode: EXIT.USAGE, locale: cliLocale, error: { code: 'usage', message: t(parsed.errorKey, parsed.errorParams, cliLocale) } };
  }
  const { command, flags } = parsed;
  if (flags.help || command === 'help') {
    return { exitCode: EXIT.OK, locale: cliLocale, help: true };
  }
  if (!command) return { exitCode: EXIT.USAGE, locale: cliLocale, error: { code: 'usage', message: t('cli.errors.missingCommand', undefined, cliLocale) } };
  try {
    const configPath = await resolveRegistryPath({ repoRoot, env, platform, locale: cliLocale });
    const registry = await readRegistry(configPath, cliLocale);
    if (command === 'projects') return { exitCode: EXIT.OK, locale: cliLocale, data: await queryProjects(registry, now, cliLocale) };
    if (command === 'tickets') return { exitCode: EXIT.OK, locale: cliLocale, data: await queryTickets(registry, flags, now, cliLocale) };
    if (command === 'ticket') return { exitCode: EXIT.OK, locale: cliLocale, data: await queryTicket(registry, flags, now, cliLocale) };
    return { exitCode: EXIT.USAGE, locale: cliLocale, error: { code: 'usage', message: t('cli.errors.unknownCommand', { command }, cliLocale) } };
  } catch (error) {
    if (error?.errorBody) return { exitCode: error.exitCode, locale: cliLocale, error: error.errorBody };
    return { exitCode: EXIT.READ_FAILED, locale: cliLocale, error: { code: 'read-failed', message: t('cli.errors.queryFailed', { error: error?.message || String(error) }, cliLocale) } };
  }
}

const isMain = Boolean(process.argv[1]) && path.relative(path.resolve(process.argv[1]), fileURLToPath(import.meta.url)) === '';
if (isMain) {
  const argv = process.argv.slice(2);
  runQuery(argv).then(result => {
    if (result.help) {
      console.log(helpText(result.locale));
      return;
    }
    if (result.error) {
      console.error(JSON.stringify({ ok: false, error: result.error }, null, 2));
    } else {
      console.log(JSON.stringify(result.data, null, 2));
    }
    process.exitCode = result.exitCode;
  }).catch(error => {
    const locale = resolveCliLocale({ env: process.env });
    console.error(JSON.stringify({ ok: false, error: { code: 'read-failed', message: t('cli.errors.queryFailed', { error: error?.message || String(error) }, locale) } }, null, 2));
    process.exitCode = EXIT.READ_FAILED;
  });
}
