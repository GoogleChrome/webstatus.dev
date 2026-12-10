/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * @fileoverview Frontend HTTP server handling static assets, declarative SPA
 * routing, compression, conditional caching, redirects, and security headers.
 */

import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from 'node:http';

import {APP_ROUTES, type AppRoute} from '../common/routes.js';
import {
  NOT_FOUND_CACHE_CONTROL,
  WEAK_ETAG_PREFIX,
  type AssetStore,
  type CachedAsset,
  loadAssets,
} from './assets.js';
import {SECURITY_HEADERS, type ServerConfig} from './config.js';

const HTTP_STATUS = {
  OK: 200,
  MOVED_PERMANENTLY: 301,
  NOT_MODIFIED: 304,
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
} as const;

const HTTP_METHODS = {
  GET: 'GET',
  HEAD: 'HEAD',
} as const;

const HTTP_HEADERS = {
  ACCEPT_ENCODING: 'accept-encoding',
  ALLOW: 'Allow',
  CACHE_CONTROL: 'Cache-Control',
  CONTENT_ENCODING: 'Content-Encoding',
  CONTENT_LENGTH: 'Content-Length',
  CONTENT_TYPE: 'Content-Type',
  ETAG: 'ETag',
  IF_NONE_MATCH: 'if-none-match',
  LOCATION: 'Location',
  VARY: 'Vary',
  X_FORWARDED_PROTO: 'x-forwarded-proto',
} as const;

const ALLOWED_METHODS = `${HTTP_METHODS.GET}, ${HTTP_METHODS.HEAD}`;
const GZIP_ENCODING = 'gzip';
const VARY_ACCEPT_ENCODING = 'Accept-Encoding';
const WILDCARD_ETAG = '*';
const BAD_REQUEST_BODY = 'Bad Request';
const DEFAULT_BASE_URL = 'http://localhost';

const WWW_HOST_PATTERN = /^www\.(.+)$/i;
const UNSAFE_HOST_CHARS_PATTERN = /[\s/@]/;
const ABSOLUTE_HTTP_URL_PATTERN = /^https?:\/\//i;
const REPEATED_SLASH_PATTERN = /\/{2,}/g;
const GZIP_TOKEN_PATTERN = /\bgzip\b/i;
const GZIP_DISABLED_PATTERN = /(?:^|,)\s*gzip\s*;\s*q=0(?:\.0*)?\s*(?:,|$)/i;

function parseRequestUrl(rawUrl: string): URL | undefined {
  try {
    // Prefix non-absolute targets with DEFAULT_BASE_URL so leading "//" is not
    // misinterpreted as a scheme-relative host (e.g. "//stats" -> host "stats").
    const input = ABSOLUTE_HTTP_URL_PATTERN.test(rawUrl)
      ? rawUrl
      : `${DEFAULT_BASE_URL}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
    const parsed = new URL(input, DEFAULT_BASE_URL);
    // Collapse repeated slashes (matching Nginx's default merge_slashes on) so
    // paths like //stats or /features//grid resolve consistently and pathname
    // can never begin with "//".
    parsed.pathname = parsed.pathname.replace(REPEATED_SLASH_PATTERN, '/');
    return parsed;
  } catch {
    return undefined;
  }
}

/** Compiles declarative `AppRoute` entries into `URLPattern` matchers. */
export function createRouteMatchers(
  routes: readonly AppRoute[],
): readonly URLPattern[] {
  return routes.map(route => new URLPattern({pathname: route.path}));
}

function resolveForwardedProto(req: IncomingMessage): 'http' | 'https' {
  const rawHeader = req.headers[HTTP_HEADERS.X_FORWARDED_PROTO];
  const headerValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const firstProto = (headerValue ?? '').split(',')[0].trim().toLowerCase();
  return firstProto === 'https' ? 'https' : 'http';
}

function acceptsGzip(req: IncomingMessage): boolean {
  const rawHeader = req.headers[HTTP_HEADERS.ACCEPT_ENCODING];
  const headerValue = Array.isArray(rawHeader)
    ? rawHeader.join(',')
    : (rawHeader ?? '');
  if (!GZIP_TOKEN_PATTERN.test(headerValue)) {
    return false;
  }
  return !GZIP_DISABLED_PATTERN.test(headerValue);
}

function stripWeakPrefix(etag: string): string {
  return etag.startsWith(WEAK_ETAG_PREFIX)
    ? etag.slice(WEAK_ETAG_PREFIX.length)
    : etag;
}

function matchesIfNoneMatch(req: IncomingMessage, etag: string): boolean {
  const rawHeader = req.headers[HTTP_HEADERS.IF_NONE_MATCH];
  if (rawHeader === undefined) {
    return false;
  }
  const headerValue = Array.isArray(rawHeader)
    ? rawHeader.join(',')
    : rawHeader;
  const target = stripWeakPrefix(etag);
  return headerValue.split(',').some(candidate => {
    const trimmed = candidate.trim();
    return trimmed === WILDCARD_ETAG || stripWeakPrefix(trimmed) === target;
  });
}

function writeAssetResponse(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  asset: CachedAsset,
): void {
  const isNotFound = statusCode === HTTP_STATUS.NOT_FOUND;
  const cacheControl = isNotFound
    ? NOT_FOUND_CACHE_CONTROL
    : asset.cacheControl;

  if (statusCode === HTTP_STATUS.OK && matchesIfNoneMatch(req, asset.etag)) {
    const headers: Record<string, string> = {
      ...SECURITY_HEADERS,
      [HTTP_HEADERS.ETAG]: asset.etag,
      [HTTP_HEADERS.CACHE_CONTROL]: cacheControl,
    };
    if (asset.gzip !== undefined) {
      headers[HTTP_HEADERS.VARY] = VARY_ACCEPT_ENCODING;
    }
    res.writeHead(HTTP_STATUS.NOT_MODIFIED, headers);
    res.end();
    return;
  }

  const gzipBody = acceptsGzip(req) ? asset.gzip : undefined;
  const payload = gzipBody ?? asset.body;

  const headers: Record<string, string | number> = {
    ...SECURITY_HEADERS,
    [HTTP_HEADERS.CONTENT_TYPE]: asset.contentType,
    [HTTP_HEADERS.CONTENT_LENGTH]: payload.length,
    [HTTP_HEADERS.CACHE_CONTROL]: cacheControl,
  };

  if (!isNotFound) {
    headers[HTTP_HEADERS.ETAG] = asset.etag;
  }
  if (asset.gzip !== undefined) {
    headers[HTTP_HEADERS.VARY] = VARY_ACCEPT_ENCODING;
  }
  if (gzipBody !== undefined) {
    headers[HTTP_HEADERS.CONTENT_ENCODING] = GZIP_ENCODING;
  }

  res.writeHead(statusCode, headers);
  if (req.method === HTTP_METHODS.HEAD) {
    res.end();
    return;
  }
  res.end(payload);
}

/** Creates the HTTP request listener serving static assets and SPA routes. */
export function createRequestHandler(
  assets: AssetStore,
  routeMatchers: readonly URLPattern[] = createRouteMatchers(APP_ROUTES),
): RequestListener {
  return (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method !== HTTP_METHODS.GET && req.method !== HTTP_METHODS.HEAD) {
      res.writeHead(HTTP_STATUS.METHOD_NOT_ALLOWED, {
        ...SECURITY_HEADERS,
        [HTTP_HEADERS.ALLOW]: ALLOWED_METHODS,
      });
      res.end();
      return;
    }

    const parsedUrl = parseRequestUrl(req.url ?? '/');
    if (parsedUrl === undefined) {
      res.writeHead(HTTP_STATUS.BAD_REQUEST, SECURITY_HEADERS);
      res.end(BAD_REQUEST_BODY);
      return;
    }

    const host = req.headers.host ?? '';
    const wwwMatch = WWW_HOST_PATTERN.exec(host);
    if (wwwMatch !== null) {
      const proto = resolveForwardedProto(req);
      const targetHost = wwwMatch[1];
      if (!UNSAFE_HOST_CHARS_PATTERN.test(targetHost)) {
        res.writeHead(HTTP_STATUS.MOVED_PERMANENTLY, {
          ...SECURITY_HEADERS,
          [HTTP_HEADERS.LOCATION]: `${proto}://${targetHost}${parsedUrl.pathname}${parsedUrl.search}`,
        });
        res.end();
        return;
      }
    }

    const {pathname} = parsedUrl;

    const staticAsset = assets.files.get(pathname);
    if (staticAsset !== undefined) {
      writeAssetResponse(req, res, HTTP_STATUS.OK, staticAsset);
      return;
    }

    // Return HTTP 404 with the SPA HTML shell for unknown paths so the client
    // router renders the styled not-found component while preserving 404 status.
    const isKnownRoute = routeMatchers.some(pattern =>
      pattern.test({pathname}),
    );
    writeAssetResponse(
      req,
      res,
      isKnownRoute ? HTTP_STATUS.OK : HTTP_STATUS.NOT_FOUND,
      assets.index,
    );
  };
}

/** Creates and configures the frontend Node.js HTTP server instance. */
export function createAppServer(
  config: ServerConfig,
  assets: AssetStore = loadAssets(config),
): Server {
  const handler = createRequestHandler(assets);
  const server = createServer(handler);
  server.keepAliveTimeout = config.keepAliveTimeoutMs;
  return server;
}
