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
  type AssetStore,
  type CachedAsset,
  loadAssets,
} from './assets.js';
import {SECURITY_HEADERS, type ServerConfig} from './config.js';

const ALLOWED_METHODS = 'GET, HEAD';
const WWW_HOST_PATTERN = /^www\.(.+)$/i;
const ABSOLUTE_HTTP_URL_PATTERN = /^https?:\/\//i;
const DEFAULT_BASE_URL = 'http://localhost';

function parseRequestUrl(rawUrl: string): URL | undefined {
  try {
    const input = ABSOLUTE_HTTP_URL_PATTERN.test(rawUrl)
      ? rawUrl
      : `${DEFAULT_BASE_URL}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
    const parsed = new URL(input, DEFAULT_BASE_URL);
    // Collapse repeated slashes (matching Nginx's default merge_slashes on) so
    // paths like //stats or /features//grid resolve consistently and pathname
    // can never begin with "//".
    parsed.pathname = parsed.pathname.replace(/\/{2,}/g, '/');
    return parsed;
  } catch {
    return undefined;
  }
}

export function createRouteMatchers(
  routes: readonly AppRoute[],
): readonly URLPattern[] {
  return routes.map(route => new URLPattern({pathname: route.path}));
}

function resolveForwardedProto(req: IncomingMessage): 'http' | 'https' {
  const rawHeader = req.headers['x-forwarded-proto'];
  const headerValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const firstProto = (headerValue ?? '').split(',')[0].trim().toLowerCase();
  return firstProto === 'https' ? 'https' : 'http';
}

function acceptsGzip(req: IncomingMessage): boolean {
  const rawHeader = req.headers['accept-encoding'];
  const headerValue = Array.isArray(rawHeader)
    ? rawHeader.join(',')
    : (rawHeader ?? '');
  if (!/\bgzip\b/i.test(headerValue)) {
    return false;
  }
  return !/(?:^|,)\s*gzip\s*;\s*q=0(?:\.0*)?\s*(?:,|$)/i.test(headerValue);
}

function stripWeakPrefix(etag: string): string {
  return etag.startsWith('W/') ? etag.slice(2) : etag;
}

function matchesIfNoneMatch(req: IncomingMessage, etag: string): boolean {
  const rawHeader = req.headers['if-none-match'];
  if (rawHeader === undefined) {
    return false;
  }
  const headerValue = Array.isArray(rawHeader)
    ? rawHeader.join(',')
    : rawHeader;
  const target = stripWeakPrefix(etag);
  return headerValue.split(',').some(candidate => {
    const trimmed = candidate.trim();
    return trimmed === '*' || stripWeakPrefix(trimmed) === target;
  });
}

function writeAssetResponse(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  asset: CachedAsset,
): void {
  const isNotFound = statusCode === 404;
  const cacheControl = isNotFound
    ? NOT_FOUND_CACHE_CONTROL
    : asset.cacheControl;

  if (statusCode === 200 && matchesIfNoneMatch(req, asset.etag)) {
    const headers: Record<string, string> = {
      ...SECURITY_HEADERS,
      ETag: asset.etag,
      'Cache-Control': cacheControl,
    };
    if (asset.gzip !== undefined) {
      headers['Vary'] = 'Accept-Encoding';
    }
    res.writeHead(304, headers);
    res.end();
    return;
  }

  const gzipBody = acceptsGzip(req) ? asset.gzip : undefined;
  const payload = gzipBody ?? asset.body;

  const headers: Record<string, string | number> = {
    ...SECURITY_HEADERS,
    'Content-Type': asset.contentType,
    'Content-Length': payload.length,
    'Cache-Control': cacheControl,
  };

  if (!isNotFound) {
    headers['ETag'] = asset.etag;
  }
  if (asset.gzip !== undefined) {
    headers['Vary'] = 'Accept-Encoding';
  }
  if (gzipBody !== undefined) {
    headers['Content-Encoding'] = 'gzip';
  }

  res.writeHead(statusCode, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(payload);
}

export function createRequestHandler(
  assets: AssetStore,
  routeMatchers: readonly URLPattern[] = createRouteMatchers(APP_ROUTES),
): RequestListener {
  return (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, {
        ...SECURITY_HEADERS,
        Allow: ALLOWED_METHODS,
      });
      res.end();
      return;
    }

    const parsedUrl = parseRequestUrl(req.url ?? '/');
    if (parsedUrl === undefined) {
      res.writeHead(400, SECURITY_HEADERS);
      res.end('Bad Request');
      return;
    }

    const host = req.headers.host ?? '';
    const wwwMatch = WWW_HOST_PATTERN.exec(host);
    if (wwwMatch !== null) {
      const proto = resolveForwardedProto(req);
      const targetHost = wwwMatch[1];
      if (!/[\s/@]/.test(targetHost)) {
        res.writeHead(301, {
          ...SECURITY_HEADERS,
          Location: `${proto}://${targetHost}${parsedUrl.pathname}${parsedUrl.search}`,
        });
        res.end();
        return;
      }
    }

    const {pathname} = parsedUrl;

    const staticAsset = assets.files.get(pathname);
    if (staticAsset !== undefined) {
      writeAssetResponse(req, res, 200, staticAsset);
      return;
    }

    const isKnownRoute = routeMatchers.some(pattern =>
      pattern.test({pathname}),
    );
    writeAssetResponse(req, res, isKnownRoute ? 200 : 404, assets.index);
  };
}

export function createAppServer(
  config: ServerConfig,
  assets: AssetStore = loadAssets(config),
): Server {
  const handler = createRequestHandler(assets);
  const server = createServer(handler);
  server.keepAliveTimeout = config.keepAliveTimeoutMs;
  return server;
}
