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
 * @fileoverview Reusable HTTP protocol constants, header parsing helpers, URL
 * normalization, and cached asset response writing for the frontend server.
 */

import {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';

import {canonicalizePathname} from '../common/routes.js';
import {
  NOT_FOUND_CACHE_CONTROL,
  WEAK_ETAG_PREFIX,
  type CachedAsset,
} from './assets.js';
import {SECURITY_HEADERS} from './config.js';

export const HTTP_STATUS = {
  OK: 200,
  MOVED_PERMANENTLY: 301,
  NOT_MODIFIED: 304,
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
} as const;

export const HTTP_METHODS = {
  GET: 'GET',
  HEAD: 'HEAD',
} as const;

export const HTTP_HEADERS = {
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

export const ALLOWED_METHODS = `${HTTP_METHODS.GET}, ${HTTP_METHODS.HEAD}`;
export const GZIP_ENCODING = 'gzip';
export const VARY_ACCEPT_ENCODING = 'Accept-Encoding';
export const BAD_REQUEST_BODY = 'Bad Request';

const WILDCARD_ETAG = '*';
const DEFAULT_BASE_URL = 'http://localhost';
const ABSOLUTE_HTTP_URL_PATTERN = /^https?:\/\//i;
const GZIP_TOKEN_PATTERN = /\bgzip\b/i;
const GZIP_DISABLED_PATTERN = /(?:^|,)\s*gzip\s*;\s*q=0(?:\.0*)?\s*(?:,|$)/i;

/**
 * Parses a raw HTTP request target safely against a fixed local origin,
 * resolving dot-segments and collapsing repeated slashes via
 * `canonicalizePathname` so paths normalize cleanly for route matching.
 */
export function parseRequestUrl(rawUrl: string): URL | undefined {
  try {
    // Prefix non-absolute targets with DEFAULT_BASE_URL so leading "//" is not
    // misinterpreted as a scheme-relative host (e.g. "//stats" -> host "stats").
    const input = ABSOLUTE_HTTP_URL_PATTERN.test(rawUrl)
      ? rawUrl
      : `${DEFAULT_BASE_URL}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
    const parsed = new URL(input);
    // Canonicalize via shared pathname normalization so repeated slashes
    // (e.g. //stats or /features//grid) resolve identically on server & client.
    parsed.pathname = canonicalizePathname(parsed.pathname);
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the client-facing scheme from `X-Forwarded-Proto`. Cloud Run
 * terminates TLS upstream, so internal requests arrive over HTTP and need this
 * header to preserve `https://` on redirects.
 */
export function resolveForwardedProto(
  headers: IncomingHttpHeaders,
): 'http' | 'https' {
  const rawHeader = headers[HTTP_HEADERS.X_FORWARDED_PROTO];
  const headerValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const firstProto = (headerValue ?? '').split(',')[0].trim().toLowerCase();
  return firstProto === 'https' ? 'https' : 'http';
}

/** Returns true if `Accept-Encoding` permits gzip responses. */
export function acceptsGzip(headers: IncomingHttpHeaders): boolean {
  const rawHeader = headers[HTTP_HEADERS.ACCEPT_ENCODING];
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

/**
 * Evaluates an HTTP `If-None-Match` header against a cached asset's ETag using
 * RFC 9110 weak comparison.
 */
export function matchesIfNoneMatch(
  headers: IncomingHttpHeaders,
  etag: string,
): boolean {
  const rawHeader = headers[HTTP_HEADERS.IF_NONE_MATCH];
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

/**
 * Writes a `CachedAsset` HTTP response, handling conditional `304 Not Modified`,
 * gzip negotiation, `Cache-Control`, security headers, and `HEAD` requests.
 */
export function writeAssetResponse(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  asset: CachedAsset,
): void {
  const isNotFound = statusCode === HTTP_STATUS.NOT_FOUND;
  const cacheControl = isNotFound
    ? NOT_FOUND_CACHE_CONTROL
    : asset.cacheControl;

  // Never emit ETag or 304 for 404 responses so missing paths cannot be cached
  // as stale errors if a new route is deployed later.
  if (
    statusCode === HTTP_STATUS.OK &&
    matchesIfNoneMatch(req.headers, asset.etag)
  ) {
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

  const gzipBody = acceptsGzip(req.headers) ? asset.gzip : undefined;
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
  // Always include Vary on compressible assets (even uncompressed 200/304) so
  // shared caches key compressed and identity variants separately.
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
