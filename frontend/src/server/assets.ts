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
 * @fileoverview Boot-time static asset loader, MIME registry, weak ETag
 * computation, and pre-compression cache.
 */

import {createHash} from 'node:crypto';
import {readdirSync, readFileSync} from 'node:fs';
import {extname, join} from 'node:path';
import {constants as zlibConstants, gzipSync} from 'node:zlib';

import {type ServerConfig} from './config.js';
import {renderAppHtml} from './html.js';

export const DEFAULT_CONTENT_TYPE = 'application/octet-stream';
export const HTML_CONTENT_TYPE = 'text/html; charset=utf-8';
export const HTML_CACHE_CONTROL = 'no-cache';
export const STATIC_ASSET_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
export const NOT_FOUND_CACHE_CONTROL = 'no-store';
export const WEAK_ETAG_PREFIX = 'W/';

const ETAG_HASH_ALGORITHM = 'sha256';
// 22 base64url chars encode 132 bits of SHA-256, giving negligible collision
// risk while keeping the ETag header compact.
const ETAG_DIGEST_LENGTH = 22;

/** Mapping from lowercase file extension to HTTP `Content-Type` value. */
export const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': HTML_CONTENT_TYPE,
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

/**
 * File extensions pre-compressed with gzip at startup (including PNG icons
 * asserted by E2E compression checks).
 */
export const COMPRESSIBLE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.svg',
  '.png',
  '.json',
  '.map',
  '.txt',
  '.xml',
]);

/** Immutable in-memory representation of a served asset. */
export interface CachedAsset {
  readonly body: Buffer;
  readonly gzip?: Buffer;
  readonly contentType: string;
  readonly etag: string;
  readonly cacheControl: string;
}

/** Pre-loaded SPA HTML shell and static file map keyed by URL pathname. */
export interface AssetStore {
  readonly index: CachedAsset;
  readonly files: ReadonlyMap<string, CachedAsset>;
}

/**
 * Computes an RFC 9110 weak ETag from uncompressed bytes so the same validator
 * applies across both gzip and identity representations.
 */
function computeWeakEtag(body: Buffer): string {
  const digest = createHash(ETAG_HASH_ALGORITHM)
    .update(body)
    .digest('base64url');
  return `${WEAK_ETAG_PREFIX}"${digest.slice(0, ETAG_DIGEST_LENGTH)}"`;
}

/** Creates an immutable `CachedAsset` with content-hash ETag and optional gzip. */
export function createCachedAsset(
  body: Buffer,
  contentType: string,
  compressible: boolean,
  cacheControl: string,
): CachedAsset {
  const etag = computeWeakEtag(body);
  if (!compressible) {
    return {body, contentType, etag, cacheControl};
  }
  return {
    body,
    gzip: gzipSync(body, {level: zlibConstants.Z_BEST_COMPRESSION}),
    contentType,
    etag,
    cacheControl,
  };
}

function collectStaticFiles(
  rootDir: string,
  files: Map<string, CachedAsset>,
  urlPrefix = '',
): void {
  const entries = readdirSync(rootDir, {withFileTypes: true});
  for (const entry of entries) {
    const fullPath = join(rootDir, entry.name);
    const urlPath = `${urlPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      collectStaticFiles(fullPath, files, urlPath);
      continue;
    }
    // Intentionally skip symlinks and special files to avoid escaping rootDir.
    if (!entry.isFile()) {
      continue;
    }
    const ext = extname(entry.name).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? DEFAULT_CONTENT_TYPE;
    const body = readFileSync(fullPath);
    files.set(
      urlPath,
      createCachedAsset(
        body,
        contentType,
        COMPRESSIBLE_EXTENSIONS.has(ext),
        STATIC_ASSET_CACHE_CONTROL,
      ),
    );
  }
}

/** Loads static files from `config.staticDir` and renders the SPA HTML shell. */
export function loadAssets(config: ServerConfig): AssetStore {
  const files = new Map<string, CachedAsset>();
  collectStaticFiles(config.staticDir, files);

  const indexBody = Buffer.from(renderAppHtml(config), 'utf8');
  const index = createCachedAsset(
    indexBody,
    HTML_CONTENT_TYPE,
    true,
    HTML_CACHE_CONTROL,
  );
  return {index, files};
}
