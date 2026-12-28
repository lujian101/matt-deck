import { getLocale, normalizeLocale, t } from './i18n.mjs';

// Canonical English capability graph. Structural fields (`id`, `lane`,
// `stepOrder`, `supportStatus`, `matchSkillIds`, `tone`, `done`) stay static;
// user-facing copy lives in the shared dictionaries under `capability.*` and is
// resolved per call so switching language updates every label and summary.
export const CAPABILITY_LANES = [
  {
    id: 'pipeline',
    title: 'Main pipeline: from idea to delivery',
    subtitle: 'The primary path from tracker setup, design grilling, specs, and ticket slicing to per-ticket implementation, code review, and retrospectives.',
  },
  {
    id: 'entry',
    title: 'Three scenario entry lanes',
    subtitle: 'Dedicated entry points for open-ended discovery, external request triage, and hard bug reproduction.',
  },
  {
    id: 'support',
    title: 'Cross-cutting support & memory',
    subtitle: 'Domain vocabulary, primary-source research, prototypes, handoffs, and cross-session delegation memory across every stage.',
  },
  {
    id: 'automation',
    title: 'Standalone & automation lanes',
    subtitle: 'Repeatable workflow design, codebase deepening audits, and stateless interactive facilitation tools.',
  },
];

export const SUPPORT_STATUSES = {
  visualized: {
    id: 'visualized',
    label: 'Visualized',
    filterLabel: 'Visualized',
    tone: 'green',
  },
  partial: {
    id: 'partial',
    label: 'Basic read · to enhance',
    filterLabel: 'Basic read · to enhance',
    tone: 'amber',
  },
  planned: {
    id: 'planned',
    label: 'On the roadmap',
    filterLabel: 'On the roadmap',
    tone: 'purple',
  },
  'session-only': {
    id: 'session-only',
    label: 'Session-only · no visualization needed',
    filterLabel: 'Session-only',
    tone: '',
  },
};

export const CAPABILITY_NODES = [
  {
    id: 'setup-matt-pocock-skills',
    command: 'setup-matt-pocock-skills',
    matchSkillIds: ['setup-matt-pocock-skills'],
    lane: 'pipeline',
    stepOrder: 1,
    title: 'Configure project issue tracking',
    summary: 'Registers the issue tracker, status-word mapping, and domain doc entry points that underpin cross-project scanning.',
    whenToUse: 'Run when adopting the Matt skills workflow in a repository for the first time or switching tracker entry points.',
    argsHint: 'No required arguments; detects the current repository layout and writes the config files.',
    artifactsHint: 'docs/agents/issue-tracker.md, docs/agents/triage-labels.md, docs/agents/domain.md',
    promptTemplate: 'Use setup-matt-pocock-skills to inspect and configure the issue tracker, triage status mapping, and domain doc entry points for this repository.',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Config check entry in the project header and docked report grouped by tracker, triage labels, domain docs, and workbench overrides)',
  },
  {
    id: 'grill-with-docs',
    command: 'grill-with-docs',
    matchSkillIds: ['grill-with-docs'],
    lane: 'pipeline',
    stepOrder: 2,
    title: 'Grill and record the design',
    summary: 'Probes edge cases and design trade-offs through focused questions, then commits agreed terms and key architecture decisions.',
    whenToUse: 'Early feature ideation, unresolved design disagreements, or turning verbal conclusions into a glossary and ADRs.',
    argsHint: 'Pass a natural-language idea, design question, or relevant document paths.',
    artifactsHint: 'GLOSSARY.md, docs/adr/*.md',
    promptTemplate: 'Use grill-with-docs to grill the following requirement and record confirmed terms and key architecture decisions:\n',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (ADRs feed into Decisions; the glossary is browsable under Project docs)',
  },
  {
    id: 'to-spec',
    command: 'to-spec',
    matchSkillIds: ['to-spec'],
    lane: 'pipeline',
    stepOrder: 3,
    title: 'Synthesize the delivery spec',
    summary: 'Turns design grilling and technical decisions into a standard spec with problem statement, solution, user stories, testing decisions, and out-of-scope boundaries.',
    whenToUse: 'Once the design has converged, before slicing tickets or starting implementation.',
    argsHint: 'Usually no extra arguments; synthesizes the current conversation, optionally with a feature directory name.',
    artifactsHint: '.scratch/<feature>/spec.md',
    promptTemplate: 'Use to-spec to synthesize our current discussion into a delivery spec covering implementation decisions, testing strategy, and out-of-scope boundaries.',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Spec summary, dates and progress, User stories / Testing decisions / Out of scope chips, implementation decisions in Decisions)',
  },
  {
    id: 'to-tickets',
    command: 'to-tickets',
    matchSkillIds: ['to-tickets'],
    lane: 'pipeline',
    stepOrder: 4,
    title: 'Slice implementation tickets',
    summary: 'Splits a delivery spec into single-responsibility, dependency-aware tickets with acceptance criteria for sequential or parallel delivery.',
    whenToUse: 'After the spec is confirmed and the work needs trackable, verifiable units.',
    argsHint: 'Optional: pass a spec path (e.g. .scratch/<feature>/spec.md) or an existing issue reference.',
    artifactsHint: '.scratch/<feature>/issues/<NN>-<slug>.md',
    promptTemplate: 'Use to-tickets to break the following spec into clear, single-responsibility tickets with acceptance criteria and blocking edges:\n',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Ticket list, status filters, checkbox progress, dependency graph, and actionable frontier)',
  },
  {
    id: 'implement',
    command: 'implement',
    matchSkillIds: ['implement'],
    lane: 'pipeline',
    stepOrder: 5,
    title: 'Implement a single work item',
    summary: 'Implements one ticket to its contract and acceptance criteria, runs verification, and updates ticket checkboxes and status.',
    whenToUse: 'Claiming individual implementation tickets or pushing one specific ticket to completion.',
    argsHint: 'Required: path to a single implementation ticket or an explicit issue reference.',
    artifactsHint: 'Code changes plus checkbox and Status updates in the ticket file',
    promptTemplate: 'Use implement to implement the following ticket, complete its tests and acceptance checks, and update its status:\n',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Connected via ticket status, checkbox progress, and right-click quick commands)',
  },
  {
    id: 'implement-spec',
    command: 'implement-spec',
    matchSkillIds: ['implement-spec'],
    lane: 'pipeline',
    stepOrder: 6,
    title: 'Implement a whole spec ticket by ticket',
    summary: 'Works through all tickets of a spec in dependency order, then summarizes acceptance and commit results.',
    whenToUse: 'When all tickets of a spec are ready and you want to deliver the full feature along the dependency frontier.',
    argsHint: 'Required: path to the spec file (e.g. .scratch/<feature>/spec.md).',
    artifactsHint: 'Status updates across the ticket set, code and test changes, and integration commits',
    promptTemplate: 'Use implement-spec to implement all tickets of the following spec in dependency order:\n',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Connected via the dependency graph, actionable frontier, and spec right-click quick commands)',
  },
  {
    id: 'tdd',
    command: 'tdd',
    matchSkillIds: ['tdd'],
    lane: 'pipeline',
    stepOrder: 7,
    title: 'Test-driven development',
    summary: 'Writes a failing test that expresses the expected behavior, makes it pass with minimal code, and refactors in vertical slices.',
    whenToUse: 'Adding new behavior, fixing a reproducible bug, or working in a red-green-refactor rhythm.',
    argsHint: 'Pass the behavior to verify, a function contract, or target test paths.',
    artifactsHint: 'Repository test code and the corresponding production implementation',
    promptTemplate: 'Use tdd to implement and verify the following behavior with a red-green-refactor cycle:\n',
    supportStatus: 'session-only',
    supportLabel: 'Session-only · no visualization needed (test code and verification runs live in the dev session)',
  },
  {
    id: 'code-review',
    command: 'code-review',
    matchSkillIds: ['code-review'],
    lane: 'pipeline',
    stepOrder: 8,
    title: 'Dual-axis standards & spec review',
    summary: 'Reviews changes since a base point along two independent axes: repository coding standards and spec conformance.',
    whenToUse: 'Quality gate before merging a finished feature or opening a pull request.',
    argsHint: 'Required: Git base point (commit / branch / tag / merge-base); optional: spec or ticket path.',
    artifactsHint: 'Dual-axis review report (printed in session; copyable from the spec right-click menu)',
    promptTemplate: 'Use code-review to run a standards and spec review on changes since this base point:\n',
    supportStatus: 'session-only',
    supportLabel: 'Session-only · no visualization needed (one-click review command copy in the spec right-click menu)',
  },
  {
    id: 'pr',
    command: 'pr',
    matchSkillIds: ['pr'],
    lane: 'pipeline',
    stepOrder: 9,
    title: 'Write the pull request description',
    summary: 'Drafts a clear pull request body from the branch diff, core changes, and hands-on verification evidence.',
    whenToUse: 'When submitting a branch for team review or opening a merge request.',
    argsHint: 'Optionally pass the target branch, related spec, or a summary of branch verification.',
    artifactsHint: 'PR title and description body',
    promptTemplate: 'Use pr to summarize the current branch changes and verification evidence into a pull request description.',
    supportStatus: 'session-only',
    supportLabel: 'Session-only · no visualization needed',
  },
  {
    id: 'retro',
    command: 'retro',
    matchSkillIds: ['retro'],
    lane: 'pipeline',
    stepOrder: 10,
    title: 'Run a session retrospective',
    summary: 'Reviews rework, blockers, and environment pitfalls from delivery, turning reusable lessons into rules or automated checks.',
    whenToUse: 'After finishing a phase or feature, to capture lessons so the same pitfalls do not recur.',
    argsHint: 'Optional: session context, symptom descriptions, or the name of the feature just delivered.',
    artifactsHint: 'AGENTS.md, check scripts, or project convention docs',
    promptTemplate: 'Use retro to review this development session, identify root causes of rework, and propose rules or checks to codify.',
    supportStatus: 'session-only',
    supportLabel: 'Session-only · no visualization needed',
  },
  {
    id: 'wayfinder',
    command: 'wayfinder',
    matchSkillIds: ['wayfinder'],
    lane: 'entry',
    stepOrder: 11,
    title: 'Chart and advance the exploration map',
    summary: 'For high-uncertainty open questions, builds an exploration map and prerequisite decision tickets, converging decisions before writing a spec.',
    whenToUse: 'When requirements are still fluid or technical options hinge on unknowns that need research or prototypes first.',
    argsHint: 'New map: pass a fuzzy idea. Continuing: pass the map.md path or the exploration ticket to advance.',
    artifactsHint: '.scratch/<topic>/map.md and exploration tickets issues/*.md',
    promptTemplate: 'Use wayfinder to chart or continue an exploration map for this uncertain topic:\n',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Exploration map and ticket dependency graph; exploration ticket type and human/AI division badges)',
  },
  {
    id: 'triage',
    command: 'triage',
    matchSkillIds: ['triage'],
    lane: 'entry',
    stepOrder: 12,
    title: 'Triage external issues and requests',
    summary: 'Triages issues and external requests across tracker roles, verifies claims, writes agent briefs, and archives rejected enhancements in .out-of-scope/.',
    whenToUse: 'When incoming issues, external requests, or ad-hoc ideas need classification, verification, or an out-of-scope decision.',
    argsHint: 'Pass a natural-language request or a ticket/record path.',
    artifactsHint: '.scratch/*/issues/*.md (Status roles & agent briefs) and .out-of-scope/*.md; the workbench also reads optional local inbox/ and bugs/ folders',
    promptTemplate: 'Use triage to evaluate the following issue or request, apply the triage role, and record an agent brief or .out-of-scope/ entry:\n',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Ticket triage roles, .out-of-scope/ archives in Decisions, plus optional local inbox & bugs views)',
  },
  {
    id: 'diagnosing-bugs',
    command: 'diagnosing-bugs',
    matchSkillIds: ['diagnosing-bugs'],
    lane: 'entry',
    stepOrder: 13,
    title: 'Reproduce and close hard bugs',
    summary: 'Runs an evidence-first, root-cause, regression-verified loop for error logs, flaky failures, and performance regressions.',
    whenToUse: 'When hitting hard-to-pinpoint errors, broken behavior, or performance regressions.',
    argsHint: 'Pass bug symptoms, stack traces, reproduction steps, or the bug record path.',
    artifactsHint: 'Regression tests and bug folder status updates (auto-detects bugs/, docs/bugs/, etc., with per-project overrides)',
    promptTemplate: 'Use diagnosing-bugs to diagnose and fix the following bug end to end, add a regression test, and update the bug status:\n',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Bug list shows investigating, fixing, needs-verification, and fixed states)',
  },
  {
    id: 'domain-modeling',
    command: 'domain-modeling',
    matchSkillIds: ['domain-modeling'],
    lane: 'support',
    stepOrder: 14,
    title: 'Align domain terms and architecture decisions',
    summary: 'Maintains the project glossary, bounded-context map, and ADRs to eliminate terminology drift across people and sessions.',
    whenToUse: 'When names are used inconsistently, business concepts need clarification, or key architecture choices need recording.',
    argsHint: 'Pass the domain concept topic, documents to calibrate, or decision context.',
    artifactsHint: 'GLOSSARY.md, GLOSSARY-MAP.md, docs/adr/*.md',
    promptTemplate: 'Use domain-modeling to align the core domain terms, bounded contexts, and architecture decisions of this project.',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (ADRs feed into Decisions; the Glossary tab offers term search, category filters, and source links)',
  },
  {
    id: 'research',
    command: 'research',
    matchSkillIds: ['research'],
    lane: 'support',
    stepOrder: 15,
    title: 'Research primary sources in the background',
    summary: 'Investigates official docs, source code, and primary references, writing a cited research report.',
    whenToUse: 'Comparing third-party libraries, verifying API behavior, or evaluating an unfamiliar stack.',
    argsHint: 'Pass the specific research question, technical topic, and suggested output directory.',
    artifactsHint: 'Research reports & knowledge Markdown (auto-detects docs/research/, research/, docs/knowledge/, etc., with per-project overrides)',
    promptTemplate: 'Use research to check primary sources for the following technical question and write a cited report:\n',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Knowledge & research tab aggregates research tickets, knowledge docs, and deep logs)',
  },
  {
    id: 'prototype',
    command: 'prototype',
    matchSkillIds: ['prototype'],
    lane: 'support',
    stepOrder: 16,
    title: 'Validate a logic or UI prototype',
    summary: 'Builds a disposable lightweight prototype to test state transitions or interaction feel, keeping only the findings.',
    whenToUse: 'When reading docs alone cannot tell whether an interaction or state machine feels right.',
    argsHint: 'Pass the state model, layout, or exploration ticket reference to validate.',
    artifactsHint: 'Standalone prototype branch or temporary demo files (linked from exploration tickets)',
    promptTemplate: 'Use prototype to build a minimal throwaway prototype validating this interaction or state-transition assumption:\n',
    supportStatus: 'session-only',
    supportLabel: 'Session-only · no visualization needed',
  },
  {
    id: 'handoff',
    command: 'handoff',
    matchSkillIds: ['handoff'],
    lane: 'support',
    stepOrder: 17,
    title: 'Hand off to a fresh session',
    summary: 'Creates a structured handoff document with current progress, blockers, and next entry points near context limits or phase handovers.',
    whenToUse: 'Starting a new session, switching assistants, or pausing a phase with a written checkpoint.',
    argsHint: 'Optional: the specific goal or remaining-work hint for the next session.',
    artifactsHint: 'Handoff Markdown in the OS temp directory (registrable on the Handoffs page)',
    promptTemplate: 'Use handoff to write a structured handoff document with current progress, verified results, and starting pointers for the next session.',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Top-level Handoffs registry, availability checks, and source reader)',
  },
  {
    id: 'chief-of-staff',
    command: 'chief-of-staff',
    matchSkillIds: ['chief-of-staff'],
    lane: 'support',
    stepOrder: 18,
    title: 'Delegate execution and log phase progress',
    summary: 'Coordinates subagent delegation, phase checkpoints, and dated task tracking so cross-session work stays auditable.',
    whenToUse: 'Coordinating multiple workstreams, tracking feature phase progress, or checkpointing global state.',
    argsHint: 'Pass the target goal, feature progress path, or task context to summarize.',
    artifactsHint: 'Progress files in the tasks folder (auto-detects tasks/, docs/tasks/, etc., with per-project overrides) and task board',
    promptTemplate: 'Use chief-of-staff to summarize current phase progress, blockers, and the next delegatable actions.',
    supportStatus: 'visualized',
    supportLabel: 'Visualized (Progress tab: task board rows, five-state counts, status filter, board source link, progress file links, and unlisted progress)',
  },
  {
    id: 'loop-me',
    command: 'loop-me',
    matchSkillIds: ['loop-me'],
    lane: 'automation',
    stepOrder: 19,
    title: 'Design repeatable workflow specs',
    summary: 'Turns recurring inspection, sync, or delivery routines into workflow docs with triggers and human checkpoints.',
    whenToUse: 'When the same multi-step manual routine keeps recurring and needs a standard, repeatable workflow.',
    argsHint: 'Optional: workflow topic to design and expected trigger timing.',
    artifactsHint: 'Workspace workflows/*.md, NOTES.md',
    promptTemplate: 'Use loop-me to design an automation workflow with triggers, checkpoints, and acceptance criteria for this recurring process:\n',
    supportStatus: 'planned',
    supportLabel: 'On the roadmap (workflows/*.md scanning and trigger display planned)',
  },
  {
    id: 'improve-codebase-architecture',
    command: 'improve-codebase-architecture',
    matchSkillIds: ['improve-codebase-architecture'],
    lane: 'automation',
    stepOrder: 20,
    title: 'Audit codebase deepening opportunities',
    summary: 'Scans module boundaries and shallow-wrapper coupling to find candidates for deep-module refactors.',
    whenToUse: 'When glue code and cross-module coupling have grown and you are preparing a refactor design.',
    argsHint: 'Optional: target directory, module name, or scope to audit.',
    artifactsHint: 'Candidate refactor list (can continue into grill-with-docs)',
    promptTemplate: 'Use improve-codebase-architecture to inspect module boundaries in this codebase and identify refactoring candidates worth deepening.',
    supportStatus: 'session-only',
    supportLabel: 'Session-only · no visualization needed',
  },
  {
    id: 'stateless-facilitation',
    command: 'grill-me / grilling / wait-what / to-questionnaire / wizard',
    matchSkillIds: ['grill-me', 'grilling', 'wait-what', 'to-questionnaire', 'wizard'],
    lane: 'automation',
    stepOrder: 21,
    title: 'Stateless grilling & manual step wizards',
    summary: 'Covers interactive design grilling, clarifying fuzzy wording, generating structured questionnaires, and writing manual operation wizards.',
    whenToUse: 'Quickly clarifying an idea, removing requirement ambiguity, or guiding a person through setup and cutover steps.',
    argsHint: 'Pass the question to grill, text to clarify, or manual procedure topic.',
    artifactsHint: 'Session output, temporary questionnaire, or one-off manual guide script',
    promptTemplate: 'Use grill-me (or wizard) to question me step by step on the following problem and clarify the decision boundaries:\n',
    supportStatus: 'session-only',
    supportLabel: 'Session-only · no visualization needed',
  },
];

export const PRODUCT_ROADMAP = [
  {
    id: 'phase-1',
    key: 'phase1',
    phase: 'Phase 1',
    title: 'Delivered foundation',
    status: 'delivered',
    statusLabel: 'Delivered',
    tone: 'green',
    items: [
      {
        key: 'workbench',
        title: 'First cross-project read-only workbench',
        description: 'Auto-discovers specs, exploration maps, tickets, and ADRs, with overview, decisions, handoffs, and basic skills views.',
        done: true,
      },
      {
        key: 'discovery',
        title: 'Cross-project discovery & browser UX',
        description: 'Tracker/domain/triage-label parsing, inbox & bugs views, global search (Ctrl+K or /), ticket filters, dependency chain highlighting, and silent refresh on focus.',
        done: true,
      },
      {
        key: 'desktop',
        title: 'Electron desktop workbench',
        description: 'Port-free app://matt protocol, local config persistence, native folder picker, window state memory, tray residency, and Windows installer.',
        done: true,
      },
      {
        key: 'graphQuickWins',
        title: 'Desktop efficiency & dependency graph quick wins',
        description: 'Project and document context menus, fullscreen dependency graph, blank-space panning, click-to-lock chains, and dual-layer edge routing.',
        done: true,
      },
    ],
  },
  {
    id: 'phase-2',
    key: 'phase2',
    phase: 'Phase 2',
    title: 'Capability map & advanced canvas',
    status: 'delivered',
    statusLabel: 'Delivered',
    tone: 'green',
    items: [
      {
        key: 'capabilityMap',
        title: 'In-app capability map & project lighting',
        description: 'Turns the four skill lanes into an interactive graph with per-node install state, lit-project counts, argument/artifact quick reference, and one-click prompt templates.',
        done: true,
      },
      {
        key: 'advancedCanvas',
        title: 'Advanced dependency canvas',
        description: 'Zoom controls (− / 100% reset / + / fit to view / Ctrl+wheel around pointer), outer-channel obstacle routing for long edges, card drag handles, and one-click layout reset.',
        done: true,
      },
    ],
  },
  {
    id: 'phase-3',
    key: 'phase3',
    phase: 'Phase 3',
    title: 'Lighting remaining visualization nodes',
    status: 'planned',
    statusLabel: 'Planned',
    tone: 'purple',
    items: [
      {
        key: 'explorationTypes',
        title: 'Exploration ticket Type & human/AI badges',
        description: 'Parses and displays research, prototype, grilling, and task badges on exploration maps and cards, separating parallelizable research from human decisions.',
        done: true,
      },
      {
        key: 'outOfScope',
        title: 'Out-of-scope archive (.out-of-scope/*.md)',
        description: 'Collect declined out-of-scope requests and reasons into Decisions or a dedicated boundary view. Paused on 2026-12-07 because no registered project had instances; revisit once instances exist.',
        done: false,
      },
      {
        key: 'glossary',
        title: 'Glossary',
        description: 'Parses single-line, multi-line, and table layouts in GLOSSARY.md and CONTEXT.md into a searchable Glossary tab with category filters and multi-file switching.',
        done: true,
      },
      {
        key: 'progressAndResearch',
        title: 'Task phase progress & research aggregation',
        description: 'Parses five-state task board rows into a Progress tab, plus a Knowledge & research tab aggregating research tickets, deep logs, and knowledge docs.',
        done: true,
      },
      {
        key: 'workflows',
        title: 'Automation workflows folder (workflows/*.md)',
        description: 'Dedicated view for loop-me triggers, checkpoints, and briefing notes once enabled. Detection must key on NOTES.md or frontmatter rather than directory presence, since workflows/ may hold external tool JSON.',
        done: false,
      },
    ],
  },
];

const NODE_TEXT_FIELDS = ['title', 'summary', 'whenToUse', 'argsHint', 'artifactsHint', 'promptTemplate', 'supportLabel'];
const DOMAIN_DOC_PATTERN = /(?:^|\/)(?:GLOSSARY|GLOSSARY-MAP|CONTEXT|CONTEXT-MAP|UBIQUITOUS_LANGUAGE|domain-model)\.md$/i;
const countVariant = (base, count) => base + (Number(count) === 1 ? 'One' : 'Other');

function resolveLocaleCode(locale) {
  return normalizeLocale(locale) || getLocale();
}

function localizeField(key, fallback, locale) {
  const value = t(key, undefined, locale);
  return value === key ? fallback : value;
}

export function getCapabilityLanes(locale = getLocale()) {
  const resolved = resolveLocaleCode(locale);
  return CAPABILITY_LANES.map(lane => ({
    ...lane,
    title: localizeField(`capability.lanes.${lane.id}.title`, lane.title, resolved),
    subtitle: localizeField(`capability.lanes.${lane.id}.subtitle`, lane.subtitle, resolved),
  }));
}

export function getSupportStatuses(locale = getLocale()) {
  const resolved = resolveLocaleCode(locale);
  return Object.fromEntries(Object.entries(SUPPORT_STATUSES).map(([id, status]) => [
    id,
    {
      ...status,
      label: localizeField(`capability.statuses.${id}.label`, status.label, resolved),
      filterLabel: localizeField(`capability.statuses.${id}.filterLabel`, status.filterLabel, resolved),
    },
  ]));
}

export function getCapabilityNodes(locale = getLocale()) {
  const resolved = resolveLocaleCode(locale);
  return CAPABILITY_NODES.map(node => {
    const localized = { ...node };
    for (const field of NODE_TEXT_FIELDS) {
      localized[field] = localizeField(`capability.nodes.${node.id}.${field}`, node[field], resolved);
    }
    return localized;
  });
}

export function getProductRoadmap(locale = getLocale()) {
  const resolved = resolveLocaleCode(locale);
  return PRODUCT_ROADMAP.map(phase => ({
    ...phase,
    phase: localizeField(`capability.roadmap.${phase.key}.phase`, phase.phase, resolved),
    title: localizeField(`capability.roadmap.${phase.key}.title`, phase.title, resolved),
    statusLabel: localizeField(`capability.roadmap.${phase.key}.statusLabel`, phase.statusLabel, resolved),
    items: phase.items.map(item => ({
      ...item,
      title: localizeField(`capability.roadmap.${phase.key}.items.${item.key}.title`, item.title, resolved),
      description: localizeField(`capability.roadmap.${phase.key}.items.${item.key}.description`, item.description, resolved),
    })),
  }));
}

function pickLatestFeatureId(features = []) {
  return features[0]?.id ?? '';
}

/**
 * One-line summary of a project's config check report, shared by the map's
 * quick reference and the project header: the counts that need attention,
 * errors first, or the localized "all checks passed" label. Returns '' without
 * a report.
 */
export function configCheckSummary(check, locale = getLocale()) {
  const summary = check?.summary;
  if (!summary) return '';
  const resolved = resolveLocaleCode(locale);
  const parts = [
    summary.error ? t(countVariant('capability.configErrors', summary.error), { count: summary.error }, resolved) : '',
    summary.info ? t(countVariant('capability.configWarnings', summary.info), { count: summary.info }, resolved) : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : t('capability.configHealthy', undefined, resolved);
}

function collectProjectHit(nodeId, project, locale) {
  const features = project.features ?? [];
  const adrs = project.adrs ?? [];
  const other = project.other ?? [];
  const inbox = project.inbox ?? [];
  const bugs = project.bugs ?? [];
  const domainDocs = other.filter(doc => DOMAIN_DOC_PATTERN.test(doc.path || ''));

  switch (nodeId) {
    // Lit by the tracker, triage and domain config files on disk; each file counts as one artifact.
    case 'setup-matt-pocock-skills': {
      const configFiles = project.configCheck?.configFiles ?? [];
      if (!configFiles.length) return null;
      return {
        featureId: pickLatestFeatureId(features),
        artifactCount: configFiles.length,
        checkSummary: configCheckSummary(project.configCheck, locale),
      };
    }
    case 'grill-with-docs': {
      const decisionCount = features.reduce((sum, f) => sum + (f.decisions?.length ?? 0), 0);
      const count = adrs.length + domainDocs.length + decisionCount;
      if (!count) return null;
      const featureWithDecision = features.find(f => f.decisions?.length);
      return {
        featureId: featureWithDecision?.id || pickLatestFeatureId(features),
        artifactCount: count,
      };
    }
    case 'to-spec': {
      const specFeatures = features.filter(f => Boolean(f.spec));
      if (!specFeatures.length) return null;
      return {
        featureId: specFeatures[0].id,
        artifactCount: specFeatures.length,
      };
    }
    case 'to-tickets': {
      const implTickets = features.flatMap(f => (f.issues ?? []).filter(i => i.kind !== 'exploration'));
      if (!implTickets.length) return null;
      const targetFeature = features.find(f => (f.issues ?? []).some(i => i.kind !== 'exploration'));
      return {
        featureId: targetFeature?.id || pickLatestFeatureId(features),
        artifactCount: implTickets.length,
      };
    }
    case 'implement': {
      const progressed = features.flatMap(f =>
        (f.issues ?? []).filter(
          i => i.kind !== 'exploration' && (i.complete || i.active || i.acceptance || (i.criteria?.checked ?? 0) > 0),
        ),
      );
      if (!progressed.length) return null;
      const targetFeature = features.find(f =>
        (f.issues ?? []).some(
          i => i.kind !== 'exploration' && (i.complete || i.active || i.acceptance || (i.criteria?.checked ?? 0) > 0),
        ),
      );
      return {
        featureId: targetFeature?.id || pickLatestFeatureId(features),
        artifactCount: progressed.length,
      };
    }
    case 'implement-spec': {
      const matchedFeatures = features.filter(
        f => Boolean(f.spec) && (f.issues ?? []).some(i => i.kind !== 'exploration'),
      );
      if (!matchedFeatures.length) return null;
      return {
        featureId: matchedFeatures[0].id,
        artifactCount: matchedFeatures.length,
      };
    }
    case 'wayfinder': {
      const wayfinderFeatures = features.filter(
        f => Boolean(f.map) || (f.issues ?? []).some(i => i.kind === 'exploration'),
      );
      if (!wayfinderFeatures.length) return null;
      const artifactCount = wayfinderFeatures.reduce(
        (sum, f) => sum + (f.map ? 1 : 0) + (f.issues ?? []).filter(i => i.kind === 'exploration').length,
        0,
      );
      return {
        featureId: wayfinderFeatures[0].id,
        artifactCount,
      };
    }
    case 'triage': {
      const outOfScope = project.outOfScope ?? [];
      const triageTickets = features.flatMap(f =>
        (f.issues ?? []).filter(i => {
          const role = String(i.status ?? '').trim().toLowerCase();
          return role === 'needs-triage' || role === 'needs-info' || role === 'wontfix';
        }),
      );
      const count = outOfScope.length + triageTickets.length + inbox.length + bugs.length;
      if (!count) return null;
      return {
        featureId: '',
        artifactCount: count,
      };
    }
    case 'diagnosing-bugs': {
      if (!bugs.length) return null;
      return {
        featureId: '',
        artifactCount: bugs.length,
      };
    }
    case 'domain-modeling': {
      const count = adrs.length + domainDocs.length;
      if (!count) return null;
      return {
        featureId: '',
        artifactCount: count,
      };
    }
    // Lit by the task rows read from a recognised task board or by the progress
    // files of the tasks directory; each row and each file counts as one artifact.
    case 'chief-of-staff': {
      const count = (project.taskBoard?.rows?.length ?? 0) + (project.progressFiles?.length ?? 0);
      if (!count) return null;
      return {
        featureId: '',
        artifactCount: count,
      };
    }
    // Lit by research tickets or by documents in either knowledge source
    // directory; each ticket and each document counts as one artifact.
    case 'research': {
      const knowledge = project.knowledge;
      if (!knowledge) return null;
      const count = (knowledge.tickets?.length ?? 0) + (knowledge.knowledgeCount ?? 0) + (knowledge.logCount ?? 0);
      if (!count) return null;
      return {
        featureId: '',
        artifactCount: count,
      };
    }
    default:
      return null;
  }
}

/**
 * Compute per-node local installation coverage and registered-project lighting statistics
 * from in-memory catalog state (`projects`, `skills`, `handoffs`) without touching disk.
 */
export function computeCapabilityCoverage({ projects = [], skills = [], handoffs = [], locale } = {}) {
  const resolved = resolveLocaleCode(locale);
  const validProjects = (Array.isArray(projects) ? projects : []).filter(p => p && !p.error);
  const installedSkills = (Array.isArray(skills) ? skills : []).filter(s => s && s.installed !== false);
  const validHandoffs = (Array.isArray(handoffs) ? handoffs : []).filter(h => h && h.exists !== false);
  const statuses = getSupportStatuses(resolved);

  const nodes = getCapabilityNodes(resolved).map(node => {
    const statusMeta = statuses[node.supportStatus] ?? statuses['session-only'];
    const matchSet = new Set(node.matchSkillIds ?? [node.id]);
    const matchedSkills = installedSkills.filter(skill => matchSet.has(skill.id));
    const installedGlobal = matchedSkills.some(skill => skill.scope !== 'project');
    const installedProjects = new Set(
      matchedSkills
        .filter(skill => skill.scope === 'project')
        .map(skill => skill.projectId || skill.projectName || skill.file)
        .filter(Boolean),
    );
    const installedProjectCount = installedProjects.size;
    const installed = installedGlobal || installedProjectCount > 0;

    if (node.supportStatus === 'planned') {
      return {
        ...node,
        statusMeta,
        installed,
        installedGlobal,
        installedProjectCount,
        matchedSkills,
        litProjects: [],
        litCount: 0,
        artifactCount: 0,
        litHandoffCount: 0,
        isLit: false,
        pendingScan: true,
        coverageNote: t('capability.coverage.pendingScan', undefined, resolved),
      };
    }

    if (node.supportStatus === 'session-only') {
      return {
        ...node,
        statusMeta,
        installed,
        installedGlobal,
        installedProjectCount,
        matchedSkills,
        litProjects: [],
        litCount: 0,
        artifactCount: 0,
        litHandoffCount: 0,
        isLit: false,
        pendingScan: false,
        coverageNote: t('capability.coverage.sessionOnly', undefined, resolved),
      };
    }

    if (node.id === 'handoff') {
      const litHandoffCount = validHandoffs.length;
      return {
        ...node,
        statusMeta,
        installed,
        installedGlobal,
        installedProjectCount,
        matchedSkills,
        litProjects: [],
        litCount: litHandoffCount > 0 ? 1 : 0,
        artifactCount: litHandoffCount,
        litHandoffCount,
        isLit: litHandoffCount > 0,
        pendingScan: false,
        coverageNote: litHandoffCount > 0
          ? t(countVariant('capability.coverage.handoffsLit', litHandoffCount), { count: litHandoffCount }, resolved)
          : t('capability.coverage.noHandoffs', undefined, resolved),
      };
    }

    const litProjects = [];
    const seenProjectKeys = new Set();
    let artifactCount = 0;

    for (const project of validProjects) {
      const key = project.id || project.root || project.name;
      if (!key || seenProjectKeys.has(key)) continue;
      const hit = collectProjectHit(node.id, project, resolved);
      if (!hit) continue;
      seenProjectKeys.add(key);
      artifactCount += hit.artifactCount;
      litProjects.push({
        id: project.id,
        name: project.name || project.id,
        featureId: hit.featureId || '',
        ...(hit.checkSummary ? { checkSummary: hit.checkSummary } : {}),
      });
    }

    return {
      ...node,
      statusMeta,
      installed,
      installedGlobal,
      installedProjectCount,
      matchedSkills,
      litProjects,
      litCount: litProjects.length,
      artifactCount,
      litHandoffCount: 0,
      isLit: litProjects.length > 0,
      pendingScan: false,
      coverageNote: litProjects.length
        ? t(countVariant('capability.coverage.lit', litProjects.length), { count: litProjects.length, artifacts: artifactCount }, resolved)
        : t('capability.coverage.unlit', undefined, resolved),
    };
  });

  const byId = new Map(nodes.map(node => [node.id, node]));
  const lanes = getCapabilityLanes(resolved).map(lane => ({
    ...lane,
    nodes: nodes.filter(node => node.lane === lane.id).sort((a, b) => a.stepOrder - b.stepOrder),
  }));

  const visualizedCount = nodes.filter(n => n.supportStatus === 'visualized').length;
  const partialCount = nodes.filter(n => n.supportStatus === 'partial').length;
  const plannedCount = nodes.filter(n => n.supportStatus === 'planned').length;
  const sessionOnlyCount = nodes.filter(n => n.supportStatus === 'session-only').length;

  return {
    lanes,
    nodes,
    byId,
    summary: {
      totalNodes: nodes.length,
      visualizedCount,
      partialCount,
      supportedCount: visualizedCount + partialCount,
      plannedCount,
      sessionOnlyCount,
      installedCount: nodes.filter(n => n.installed).length,
      litNodeCount: nodes.filter(n => n.isLit).length,
    },
  };
}
