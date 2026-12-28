import { uiIcon } from './icons.mjs';
import { formatDate } from './i18n.mjs';

/** Format a byte count into a human-readable decimal size string. */
export function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = num;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const fixed = index === 0 ? 0 : (value >= 100 ? 0 : 1);
  return `${value.toFixed(fixed)} ${units[index]}`;
}

/**
 * Render the clickable version trigger markup inside the sidebar footer.
 * When `updateState.hasBadge` is true, appends a compact update pill badge.
 */
export function formatVersionTrigger({ version, buildStamp, updateState, t, esc }) {
  const base = (version ? 'v' + version : '') + (buildStamp ? ' · ' + t('app.buildStamp', { stamp: buildStamp }) : '');
  const label = base || t('update.checkNow');
  const showBadge = Boolean(updateState?.hasBadge && updateState?.release?.latestVersion);
  if (!showBadge) {
    return '<span class="app-version-text">' + esc(label) + '</span>';
  }
  const nextVer = updateState.release.latestVersion;
  return '<span class="app-version-text">' + esc(label) + '</span>'
    + '<span class="update-pill">' + uiIcon('download', 'update-pill-icon') + esc(t('update.badge', { version: nextVer })) + '</span>';
}

function assetKindLabel(kind, t) {
  switch (kind) {
    case 'windows-nsis': return t('update.assetKind.windowsNsis');
    case 'windows-portable': return t('update.assetKind.windowsPortable');
    case 'macos-dmg': return t('update.assetKind.macosDmg');
    case 'linux-appimage': return t('update.assetKind.linuxAppimage');
    case 'linux-deb': return t('update.assetKind.linuxDeb');
    default: return '';
  }
}

function installHintText(kind, t) {
  switch (kind) {
    case 'windows-nsis': return t('update.hint.windowsNsis');
    case 'windows-portable': return t('update.hint.windowsPortable');
    case 'macos-dmg': return t('update.hint.macosDmg');
    case 'linux-appimage': return t('update.hint.linuxAppimage');
    case 'linux-deb': return t('update.hint.linuxDeb');
    default: return '';
  }
}

/**
 * Build the HTML markup for the in-app update dialog. Strictly free of inline
 * styles and inline event handlers so the app's CSP holds; progress uses the
 * native `<progress>` element.
 */
export function renderUpdateDialogMarkup({ updateState, version = '', isDesktop = false, locale = 'zh-CN', t, esc }) {
  const st = updateState ?? {};
  const status = st.status || 'idle';
  const currentVersion = st.currentVersion || version || '';
  const release = st.release ?? null;
  const releaseUrl = release?.releaseUrl || st.releaseUrl || 'https://github.com/lujian101/matt-deck/releases';
  const updateAvailable = Boolean(release?.updateAvailable);
  const canInstall = Boolean(isDesktop && st.canInstall);
  const autoCheck = st.autoCheckUpdates !== false;
  const isSkipped = Boolean(updateAvailable && release?.latestVersion && st.skippedVersion === release.latestVersion);
  const asset = release?.asset ?? null;
  const progress = st.progress ?? null;
  const lastCheckedText = st.lastCheckedAt
    ? formatDate(st.lastCheckedAt, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }, locale)
    : '';
  const publishedText = release?.publishedAt
    ? formatDate(release.publishedAt, { year: 'numeric', month: '2-digit', day: '2-digit' }, locale)
    : '';

  let statusClass = 'is-idle';
  let statusMessage = t('update.status.idle');
  if (status === 'checking') {
    statusClass = 'is-checking';
    statusMessage = t('update.status.checking');
  } else if (status === 'up-to-date') {
    statusClass = 'is-ok';
    statusMessage = t('update.status.upToDate', { version: currentVersion });
  } else if (status === 'available') {
    statusClass = 'is-available';
    statusMessage = t('update.status.available', { version: release?.latestVersion ?? '' });
  } else if (status === 'downloading') {
    statusClass = 'is-progress';
    statusMessage = t('update.status.downloading');
  } else if (status === 'verifying') {
    statusClass = 'is-progress';
    statusMessage = t('update.status.verifying');
  } else if (status === 'downloaded') {
    statusClass = 'is-ready';
    statusMessage = t('update.status.downloaded');
  } else if (status === 'installing') {
    statusClass = 'is-ready';
    statusMessage = t('update.status.installing');
  } else if (status === 'error') {
    statusClass = 'is-error';
    statusMessage = st.error || t('update.status.error');
  }

  let progressMarkup = '';
  if ((status === 'downloading' || status === 'verifying') && progress) {
    const pct = Number.isFinite(progress.percent) ? Math.max(0, Math.min(100, Math.round(progress.percent))) : null;
    const progressAttr = pct === null ? '' : ' value="' + pct + '"';
    const metaParts = [];
    if (progress.totalBytes) {
      metaParts.push(`${formatBytes(progress.receivedBytes)} / ${formatBytes(progress.totalBytes)}`);
    } else if (progress.receivedBytes) {
      metaParts.push(formatBytes(progress.receivedBytes));
    }
    if (pct !== null) metaParts.push(`${pct}%`);
    if (status === 'downloading' && progress.bytesPerSecond > 0) {
      metaParts.push(`${formatBytes(progress.bytesPerSecond)}/s`);
    }
    progressMarkup = '<div class="update-progress-wrap">'
      + '<progress class="update-progress" max="100"' + progressAttr + '></progress>'
      + '<div class="update-progress-meta">' + esc(metaParts.join(' · ')) + '</div>'
      + '</div>';
  }

  const versionRow = '<div class="update-version-row">'
    + '<span class="update-ver-chip">' + esc(t('update.currentVersion')) + ' <strong>v' + esc(currentVersion || '0.0.0') + '</strong></span>'
    + (updateAvailable && release?.latestVersion
      ? '<span class="update-ver-arrow" aria-hidden="true">→</span>'
        + '<span class="update-ver-chip is-target">' + esc(t('update.latestVersion')) + ' <strong>v' + esc(release.latestVersion) + '</strong></span>'
        + (isSkipped ? '<span class="badge">' + esc(t('update.skippedBadge')) + '</span>' : '')
      : '')
    + (publishedText ? '<span class="update-meta-date">' + esc(t('update.publishedAt', { date: publishedText })) + '</span>' : '')
    + '</div>';

  let assetMarkup = '';
  if (updateAvailable && asset) {
    const kindLabel = assetKindLabel(asset.kind, t);
    const sizeLabel = asset.size ? formatBytes(asset.size) : '';
    const hint = canInstall ? installHintText(asset.kind, t) : '';
    assetMarkup = '<div class="update-asset-row">'
      + '<span class="update-asset-name">' + uiIcon('download', 'update-inline-icon') + esc(asset.name) + '</span>'
      + (kindLabel ? '<span class="badge">' + esc(kindLabel) + '</span>' : '')
      + (sizeLabel ? '<span class="update-asset-size">' + esc(sizeLabel) + '</span>' : '')
      + '</div>'
      + (hint ? '<p class="update-install-hint">' + esc(hint) + '</p>' : '');
  }

  let devNoticeMarkup = '';
  if (updateAvailable && isDesktop && !canInstall) {
    devNoticeMarkup = '<p class="update-install-hint">' + esc(t('update.devModeNotice')) + '</p>';
  } else if (updateAvailable && !isDesktop) {
    devNoticeMarkup = '<p class="update-install-hint">' + esc(t('update.browserNotice')) + '</p>';
  }

  const notesMarkup = release?.notesHtml
    ? '<section class="update-notes-section">'
      + '<div class="update-notes-head">'
      + '<h3>' + esc(t('update.releaseNotes')) + '</h3>'
      + '<a class="update-ext-link" href="' + esc(releaseUrl) + '" target="_blank" rel="noreferrer noopener" data-update-external="true">'
      + esc(t('update.openOnGitHub')) + uiIcon('external-link', 'update-inline-icon')
      + '</a>'
      + '</div>'
      + '<div class="update-notes markdown-body">' + release.notesHtml + '</div>'
      + '</section>'
    : '';

  const primaryButtons = [];
  if (status === 'downloading' || status === 'verifying') {
    primaryButtons.push(
      '<button type="button" class="button" data-update-action="cancel"'
      + (status === 'verifying' ? ' disabled' : '') + '>'
      + esc(t('update.actions.cancel')) + '</button>',
    );
  } else if (status === 'downloaded' && canInstall) {
    const installLabel = st.downloaded?.assetKind === 'windows-nsis'
      ? t('update.actions.installAndRestart')
      : (st.downloaded?.assetKind === 'macos-dmg' || st.downloaded?.assetKind === 'linux-deb'
        ? t('update.actions.openInstaller')
        : t('update.actions.revealFile'));
    primaryButtons.push(
      '<button type="button" class="button primary" data-update-action="install">'
      + esc(installLabel) + '</button>',
    );
  } else if (updateAvailable && canInstall && asset) {
    primaryButtons.push(
      '<button type="button" class="button primary" data-update-action="download">'
      + uiIcon('download', 'update-inline-icon') + esc(t('update.actions.download')) + '</button>',
    );
  } else if (updateAvailable) {
    primaryButtons.push(
      '<button type="button" class="button primary" data-update-action="open-release">'
      + uiIcon('external-link', 'update-inline-icon') + esc(t('update.actions.openDownloadPage')) + '</button>',
    );
  }

  const secondaryButtons = [];
  if (updateAvailable && isDesktop && release?.latestVersion && status !== 'downloading' && status !== 'verifying' && status !== 'installing') {
    if (isSkipped) {
      secondaryButtons.push(
        '<button type="button" class="button" data-update-action="unskip">'
        + esc(t('update.actions.unskip')) + '</button>',
      );
    } else {
      secondaryButtons.push(
        '<button type="button" class="button" data-update-action="skip">'
        + esc(t('update.actions.skip')) + '</button>',
      );
    }
  }
  if (status !== 'downloading' && status !== 'verifying' && status !== 'installing') {
    secondaryButtons.push(
      '<button type="button" class="button" data-update-action="check"'
      + (status === 'checking' ? ' disabled' : '') + '>'
      + esc(status === 'checking' ? t('update.status.checking') : t('update.actions.recheck')) + '</button>',
    );
  }
  if (status === 'error' && releaseUrl) {
    secondaryButtons.push(
      '<button type="button" class="button" data-update-action="open-release">'
      + uiIcon('external-link', 'update-inline-icon') + esc(t('update.actions.openDownloadPage')) + '</button>',
    );
  }

  const autoCheckMarkup = isDesktop
    ? '<label class="update-autocheck">'
      + '<input type="checkbox" data-update-auto-check="true"' + (autoCheck ? ' checked' : '') + '>'
      + '<span>' + esc(t('update.autoCheckLabel')) + '</span>'
      + '</label>'
    : '';

  return '<div class="update-dialog">'
    + '<header class="update-header">'
    + '<div><h2>' + esc(t('update.dialogTitle')) + '</h2>'
    + (lastCheckedText ? '<p class="update-checked-at">' + esc(t('update.lastChecked', { time: lastCheckedText })) + '</p>' : '')
    + '</div>'
    + '<button type="button" class="icon update-close-btn" data-update-action="close" aria-label="' + esc(t('common.close')) + '">×</button>'
    + '</header>'
    + versionRow
    + '<div class="update-status-card ' + statusClass + '">'
    + '<p class="update-status-text">' + esc(statusMessage) + '</p>'
    + progressMarkup
    + assetMarkup
    + devNoticeMarkup
    + '</div>'
    + notesMarkup
    + '<footer class="update-footer">'
    + autoCheckMarkup
    + '<div class="update-actions">'
    + secondaryButtons.join('')
    + primaryButtons.join('')
    + '<button type="button" class="button" data-update-action="close">' + esc(t('common.close')) + '</button>'
    + '</div>'
    + '</footer>'
    + '</div>';
}
