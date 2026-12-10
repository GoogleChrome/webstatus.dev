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

// Matches the compressible asset types served by the frontend (including PNG
// icons asserted by E2E compression checks).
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

export interface CachedAsset {
  readonly body: Buffer;
  readonly gzip?: Buffer;
  readonly contentType: string;
  readonly etag: string;
  readonly cacheControl: string;
}

export interface AssetStore {
  readonly index: CachedAsset;
  readonly files: ReadonlyMap<string, CachedAsset>;
}

function computeWeakEtag(body: Buffer): string {
  const digest = createHash('sha256').update(body).digest('base64url');
  return `W/"${digest.slice(0, 22)}"`;
}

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
