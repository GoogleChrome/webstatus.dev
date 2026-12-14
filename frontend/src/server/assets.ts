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
 * @fileoverview Boot-time static asset loader, asset type registry, weak ETag
 * computation, and pre-compression cache.
 */

import {createHash} from 'node:crypto';
import {readdirSync, readFileSync} from 'node:fs';
import {extname, join} from 'node:path';
import {constants as zlibConstants, gzipSync} from 'node:zlib';

import {type ServerConfig} from './config.js';
import {renderAppHtml} from './html.js';

export const HTML_CONTENT_TYPE = 'text/html; charset=utf-8';
// Filenames under /public/ are not content-hashed yet, so HTML and static
// assets require revalidation (served cheaply via weak ETag / 304) to ensure
// deploys take effect immediately; 404 responses are never cached.
export const HTML_CACHE_CONTROL = 'no-cache';
export const STATIC_ASSET_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
export const NOT_FOUND_CACHE_CONTROL = 'no-store';
export const WEAK_ETAG_PREFIX = 'W/';

const ETAG_HASH_ALGORITHM = 'sha256';
// 22 base64url chars encode 132 bits of SHA-256, giving negligible collision
// risk while keeping the ETag header compact.
const ETAG_DIGEST_LENGTH = 22;

/** Content type and pre-compression policy for a served static extension. */
export interface AssetType {
  readonly contentType: string;
  readonly compressible: boolean;
}

/**
 * Supported static asset extensions mapped to Content-Type and pre-compression
 * policy. Files in `STATIC_DIR` with unlisted extensions fail fast at startup
 * rather than silently falling back to `application/octet-stream`.
 *
 * Note: `.png` is marked compressible to satisfy E2E gzip checks on `/public/*`
 * assets (including icons).
 */
export const ASSET_TYPES: ReadonlyMap<string, AssetType> = new Map([
  [
    '.js',
    {contentType: 'application/javascript; charset=utf-8', compressible: true},
  ],
  ['.css', {contentType: 'text/css; charset=utf-8', compressible: true}],
  ['.svg', {contentType: 'image/svg+xml', compressible: true}],
  ['.png', {contentType: 'image/png', compressible: true}],
  [
    '.map',
    {contentType: 'application/json; charset=utf-8', compressible: true},
  ],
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
    // Skip hidden dotfiles/directories (e.g. .DS_Store) from local build trees.
    if (entry.name.startsWith('.')) {
      continue;
    }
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
    const assetType = ASSET_TYPES.get(ext);
    if (assetType === undefined) {
      const extLabel = ext || '(none)';
      throw new Error(
        `Unsupported static asset extension "${extLabel}" for "${urlPath}". ` +
          'Register it in ASSET_TYPES (frontend/src/server/assets.ts).',
      );
    }
    const body = readFileSync(fullPath);
    files.set(
      urlPath,
      createCachedAsset(
        body,
        assetType.contentType,
        assetType.compressible,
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
