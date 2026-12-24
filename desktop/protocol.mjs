import { resolveLocale, t } from '../public/i18n.mjs';
import { localeFromAcceptLanguage } from '../routes.mjs';

const INTERNAL_SCHEME = 'app';
const INTERNAL_HOST = 'matt';

export function isInternalUrl(value, { scheme = INTERNAL_SCHEME, host = INTERNAL_HOST } = {}) {
  try {
    const url = new URL(value);
    return url.protocol === scheme + ':' && url.host === host;
  } catch {
    return false;
  }
}

/**
 * Adapt the transport-agnostic router to Electron's protocol.handle contract using plain Request/Response objects.
 */
export function createProtocolHandler(route, { scheme = INTERNAL_SCHEME, host = INTERNAL_HOST, getDefaultLocale } = {}) {
  return async function handle(request) {
    const url = new URL(request.url);
    const acceptLanguage = request.headers?.get?.('accept-language') ?? '';
    const locale = resolveLocale({
      preferred: localeFromAcceptLanguage(acceptLanguage),
      systemLocale: typeof getDefaultLocale === 'function' ? getDefaultLocale() : getDefaultLocale,
    });
    if (url.protocol !== scheme + ':' || url.host !== host) {
      return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    const origin = request.initiatorOrigin;
    if (origin && origin !== scheme + '://' + host) {
      return new Response(JSON.stringify({ error: t('desktop.error.foreignOrigin', undefined, locale) }), {
        status: 403,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    let rawBody = '';
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      try {
        rawBody = await request.text();
      } catch {
        rawBody = '';
      }
    }
    const result = await route({
      method: request.method,
      pathname: url.pathname,
      searchParams: url.searchParams,
      contentType: request.headers.get('content-type') ?? '',
      rawBody,
      acceptLanguage,
    });
    return new Response(result.body, { status: result.status, headers: result.headers });
  };
}
