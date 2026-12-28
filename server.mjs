import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changeConfig, createRouter, localeFromAcceptLanguage, localizeBackendError, parseDefaultProjects, readConfig, securityHeaders, upsertProject } from './routes.mjs';
import { resolveLocale, t } from './public/i18n.mjs';

export { changeConfig, parseDefaultProjects, readConfig, upsertProject };

const moduleAppRoot = path.dirname(fileURLToPath(import.meta.url));
const defaultConfigPath = path.join(moduleAppRoot, 'deck.local.json');
const defaultPort = Number(process.env.MATT_DECK_PORT || 4317);
const defaultHostname = '127.0.0.1';
const maxBodyLength = 32768;

function errorResponse(error) {
  return {
    status: 400,
    headers: { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ error: localizeBackendError(error) }),
  };
}

/**
 * Create the Matt Deck HTTP server instance without binding a port.
 */
export function createDeckServer({
  configPath = defaultConfigPath,
  appRoot = moduleAppRoot,
  skillRoot,
  hostname = defaultHostname,
  port = defaultPort,
  defaultProjectsEnv = process.env.MATT_DECK_DEFAULT_PROJECTS,
} = {}) {
  // The router resolves the active skill root per request through skills.mjs
  // resolveSkillRoot (env → config → auto-detect), so directory switches in
  // browser mode apply without restarting the server.
  const route = createRouter({
    configPath,
    appRoot,
    skillRoot,
    defaultProjectsEnv,
    assetRoot: path.join(moduleAppRoot, 'public'),
    // Browser mode keeps the ticket overlay beside its own local config, under
    // the same ignore rule, and stores local read-only overlay files in the
    // system temp folder instead of polluting the checkout root.
    ticketOverlayPath: path.join(moduleAppRoot, 'deck.local.ticket-overlay.json'),
    localOverlaysDir: path.join(os.tmpdir(), 'matt-deck-overlays'),
  });
  const server = createServer(async (request, response) => {
    const activePort = server.address()?.port ?? port;
    const host = request.headers.host;
    const allowed = [hostname + ':' + activePort, 'localhost:' + activePort].includes(host)
      && !(request.headers.origin && request.headers.origin !== 'http://' + host)
      && request.headers['sec-fetch-site'] !== 'cross-site';
    if (!allowed) {
      const locale = resolveLocale({ preferred: localeFromAcceptLanguage(request.headers['accept-language']) });
      response.writeHead(403, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: t('desktop.error.localOnly', undefined, locale) }));
      return;
    }
    try {
      const url = new URL(request.url, 'http://' + host);
      let rawBody = '';
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        for await (const part of request) {
          if (rawBody.length <= maxBodyLength) rawBody += part;
        }
      }
      const result = await route({
        method: request.method,
        pathname: url.pathname,
        searchParams: url.searchParams,
        contentType: request.headers['content-type'],
        rawBody,
        acceptLanguage: request.headers['accept-language'] ?? '',
      });
      response.writeHead(result.status, result.headers);
      response.end(result.body);
    } catch (error) {
      const result = errorResponse(error);
      response.writeHead(result.status, result.headers);
      response.end(result.body);
    }
  });
  return server;
}

const isMain = Boolean(process.argv[1]) && path.relative(path.resolve(process.argv[1]), fileURLToPath(import.meta.url)) === '';
if (isMain) {
  const server = createDeckServer();
  server.listen(defaultPort, defaultHostname, () => console.log('Matt 工作台 http://' + defaultHostname + ':' + defaultPort));
}
