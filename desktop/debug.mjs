/**
 * Debug-mode helpers. Chromium only honors --remote-debugging-port at process
 * start, so the toggle persists an intent in desktop-settings.json and takes
 * effect on the next launch; the tray relaunches the app with the flag added
 * or removed. The port binds to localhost only (Chromium default).
 */
export const DEBUG_PORT = 9333;

export const DEBUG_SWITCH_PREFIX = '--remote-debugging-port';

export function debugSwitch(port = DEBUG_PORT) {
  return `${DEBUG_SWITCH_PREFIX}=${port}`;
}

/**
 * Current-session truth: the switch Chromium actually parsed, not the saved intent.
 */
export function isDebugActive(commandLine) {
  return Boolean(commandLine?.hasSwitch?.(DEBUG_SWITCH_PREFIX));
}

/**
 * Rebuild launch arguments for app.relaunch(): drop any existing debug switch,
 * then append the desired one. Keeps every other argument (dev app path,
 * --autostart) in place.
 */
export function buildRelaunchArgs(argv, enabled, port = DEBUG_PORT) {
  const rest = (argv ?? []).filter(arg => !String(arg).startsWith(DEBUG_SWITCH_PREFIX));
  return enabled ? [...rest, debugSwitch(port)] : rest;
}
