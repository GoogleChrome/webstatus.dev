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

import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {gunzipSync} from 'node:zlib';

import {
  ASSET_TYPES,
  HTML_CACHE_CONTROL,
  HTML_CONTENT_TYPE,
  STATIC_ASSET_CACHE_CONTROL,
  WEAK_ETAG_PREFIX,
  createCachedAsset,
  loadAssets,
} from '../assets.js';
import {ENV_VARS, loadServerConfig} from '../config.js';

function createConfig(staticDir: string) {
  return loadServerConfig({
    [ENV_VARS.PORT.name]: '0',
    [ENV_VARS.STATIC_DIR.name]: staticDir,
    [ENV_VARS.API_URL.name]: 'http://localhost:8080',
    [ENV_VARS.FIREBASE_APP_API_KEY.name]: 'local',
    [ENV_VARS.FIREBASE_APP_AUTH_DOMAIN.name]: 'local',
    [ENV_VARS.FIREBASE_AUTH_EMULATOR_URL.name]: 'http://localhost:9099',
    [ENV_VARS.K_REVISION.name]: 'local',
  });
}

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'webstatus-assets-test-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

describe('createCachedAsset', () => {
  it('computes a deterministic weak ETag and pre-compresses when enabled', () => {
    const body = Buffer.from('hello world '.repeat(20), 'utf8');
    const asset = createCachedAsset(
      body,
      'text/plain; charset=utf-8',
      true,
      STATIC_ASSET_CACHE_CONTROL,
    );
    const same = createCachedAsset(
      body,
      'text/plain; charset=utf-8',
      false,
      STATIC_ASSET_CACHE_CONTROL,
    );

    assert.ok(asset.etag.startsWith(WEAK_ETAG_PREFIX));
    assert.equal(asset.etag, same.etag);
    assert.ok(asset.gzip);
    assert.deepEqual(gunzipSync(asset.gzip), body);
    assert.equal(same.gzip, undefined);
  });
});

describe('loadAssets', () => {
  it('loads all supported extensions case-insensitively and renders index HTML', () => {
    withTempDir(dir => {
      mkdirSync(join(dir, 'public', 'js'), {recursive: true});
      mkdirSync(join(dir, 'public', 'css'), {recursive: true});
      mkdirSync(join(dir, 'public', 'img'), {recursive: true});

      writeFileSync(join(dir, 'public', 'js', 'index.js'), 'export {};\n');
      writeFileSync(join(dir, 'public', 'js', 'index.js.map'), '{}');
      writeFileSync(join(dir, 'public', 'css', 'styles.css'), 'body {}');
      writeFileSync(join(dir, 'public', 'img', 'icon.svg'), '<svg/>');
      writeFileSync(join(dir, 'public', 'img', 'LOGO.PNG'), Buffer.from([1]));

      const store = loadAssets(createConfig(dir));

      assert.equal(store.index.contentType, HTML_CONTENT_TYPE);
      assert.equal(store.index.cacheControl, HTML_CACHE_CONTROL);
      assert.ok(store.index.gzip);

      const expected: Array<[string, string]> = [
        ['/public/js/index.js', '.js'],
        ['/public/js/index.js.map', '.map'],
        ['/public/css/styles.css', '.css'],
        ['/public/img/icon.svg', '.svg'],
        ['/public/img/LOGO.PNG', '.png'],
      ];
      assert.equal(store.files.size, expected.length);
      for (const [urlPath, ext] of expected) {
        const asset = store.files.get(urlPath);
        const type = ASSET_TYPES.get(ext);
        assert.ok(asset, `Expected loaded asset ${urlPath}`);
        assert.ok(type);
        assert.equal(asset.contentType, type.contentType);
        assert.equal(asset.cacheControl, STATIC_ASSET_CACHE_CONTROL);
        assert.equal(asset.gzip !== undefined, type.compressible);
      }
    });
  });

  it('fails fast on unsupported or missing file extensions', () => {
    withTempDir(dir => {
      mkdirSync(join(dir, 'public', 'img'), {recursive: true});
      writeFileSync(join(dir, 'public', 'img', 'banner.webp'), 'data');

      assert.throws(
        () => loadAssets(createConfig(dir)),
        /Unsupported static asset extension "\.webp" for "\/public\/img\/banner\.webp"/,
      );
    });

    withTempDir(dir => {
      mkdirSync(join(dir, 'public'), {recursive: true});
      writeFileSync(join(dir, 'public', 'README'), 'hello');

      assert.throws(
        () => loadAssets(createConfig(dir)),
        /Unsupported static asset extension "\(none\)" for "\/public\/README"/,
      );
    });
  });

  it('skips symlinks and hidden dotfiles inside STATIC_DIR', () => {
    withTempDir(dir => {
      const externalFile = join(dir, 'secret.txt');
      const staticDir = join(dir, 'static');
      mkdirSync(join(staticDir, 'public', 'img'), {recursive: true});
      writeFileSync(externalFile, 'secret');
      symlinkSync(externalFile, join(staticDir, 'public', 'leak.js'));
      writeFileSync(join(staticDir, 'public', 'img', '.DS_Store'), 'junk');

      const store = loadAssets(createConfig(staticDir));
      assert.equal(store.files.size, 0);
    });
  });
});
