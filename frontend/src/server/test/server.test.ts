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
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from 'node:http';
import {type AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, describe, it} from 'node:test';
import {gunzipSync} from 'node:zlib';

import {APP_ROUTES} from '../../common/routes.js';
import {
  HTML_CACHE_CONTROL,
  NOT_FOUND_CACHE_CONTROL,
  STATIC_ASSET_CACHE_CONTROL,
} from '../assets.js';
import {
  ENV_VARS,
  KEEP_ALIVE_TIMEOUT_MS,
  SECURITY_HEADERS,
  loadServerConfig,
} from '../config.js';
import {createAppServer} from '../server.js';

interface TestResponse {
  statusCode: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

function sendRequest(
  port: number,
  path: string,
  options: {method?: string; headers?: Record<string, string>} = {},
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function assertSecurityHeaders(headers: IncomingHttpHeaders): void {
  for (const [name, expected] of Object.entries(SECURITY_HEADERS)) {
    assert.equal(headers[name.toLowerCase()], expected);
  }
}

describe('frontend HTTP server', () => {
  let staticDir: string;
  let server: Server;
  let port: number;

  before(async () => {
    staticDir = mkdtempSync(join(tmpdir(), 'webstatus-frontend-test-'));
    mkdirSync(join(staticDir, 'public', 'js'), {recursive: true});
    mkdirSync(join(staticDir, 'public', 'css'), {recursive: true});
    mkdirSync(join(staticDir, 'public', 'img'), {recursive: true});

    writeFileSync(
      join(staticDir, 'public', 'js', 'index.js'),
      'console.log("webstatus");\n'.repeat(20),
    );
    writeFileSync(
      join(staticDir, 'public', 'css', 'styles.css'),
      'body { color: #000; }\n'.repeat(20),
    );
    writeFileSync(
      join(staticDir, 'public', 'img', 'favicon.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    const config = loadServerConfig({
      [ENV_VARS.PORT.name]: '0',
      [ENV_VARS.STATIC_DIR.name]: staticDir,
      [ENV_VARS.API_URL.name]: 'http://localhost:8080',
      [ENV_VARS.FIREBASE_APP_API_KEY.name]: 'local',
      [ENV_VARS.FIREBASE_APP_AUTH_DOMAIN.name]: 'local',
      [ENV_VARS.FIREBASE_AUTH_EMULATOR_URL.name]: 'http://localhost:9099',
      [ENV_VARS.K_REVISION.name]: 'local',
      [ENV_VARS.GOOGLE_ANALYTICS_ID.name]: 'G-TEST',
    });

    server = createAppServer(config);
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address() as AddressInfo;
    port = address.port;
  });

  after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(staticDir, {recursive: true, force: true});
  });

  it('configures keepAliveTimeout above upstream idle timeouts while keeping default headersTimeout', () => {
    assert.equal(server.keepAliveTimeout, KEEP_ALIVE_TIMEOUT_MS);
    assert.equal(server.headersTimeout, 60_000);
    assert.ok(server.keepAliveTimeout > 600_000);
  });

  it('keeps APP_ROUTES restricted to literal segments and :param placeholders', () => {
    const allowedPattern =
      /^\/(?:(?:[a-z0-9-]+|:[A-Za-z][A-Za-z0-9_]*)(?:\/(?:[a-z0-9-]+|:[A-Za-z][A-Za-z0-9_]*))*)?$/;
    for (const route of APP_ROUTES) {
      assert.match(
        route.path,
        allowedPattern,
        `Route "${route.path}" must only use literal segments and :param placeholders`,
      );
    }
  });

  it('serves HTTP 200 with HTML shell for every route declared in APP_ROUTES', async () => {
    const samplePaths = APP_ROUTES.map(route =>
      route.path.replace(/:[^/]+/g, 'sample'),
    );

    for (const path of samplePaths) {
      const res = await sendRequest(port, path, {
        headers: {'Accept-Encoding': 'gzip', Via: '1.1 google'},
      });
      assert.equal(res.statusCode, 200, `Expected 200 for ${path}`);
      assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
      assert.equal(res.headers['content-encoding'], 'gzip');
      assert.equal(res.headers['vary'], 'Accept-Encoding');
      assert.equal(res.headers['cache-control'], HTML_CACHE_CONTROL);
      assert.match(res.headers['etag'] ?? '', /^W\/"[A-Za-z0-9_-]+"$/);
      assertSecurityHeaders(res.headers);

      const html = gunzipSync(res.body).toString('utf8');
      assert.match(html, /<webstatus-app settings=/);
    }
  });

  it('matches routes with query strings', async () => {
    const res = await sendRequest(port, '/features/grid?q=baseline', {
      headers: {'Accept-Encoding': 'identity'},
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.headers['vary'], 'Accept-Encoding');
    assert.match(res.body.toString('utf8'), /<webstatus-app settings=/);
  });

  it('serves static assets with MIME types, query-string cache-busting, and gzip', async () => {
    const cases = [
      {
        path: '/public/js/index.js?v=bG9jYWw',
        contentType: 'application/javascript; charset=utf-8',
        expectedText: 'console.log("webstatus");',
      },
      {
        path: '/public/css/styles.css',
        contentType: 'text/css; charset=utf-8',
        expectedText: 'body { color: #000; }',
      },
      {
        path: '/public/img/favicon.png',
        contentType: 'image/png',
      },
    ];

    for (const tc of cases) {
      const res = await sendRequest(port, tc.path, {
        headers: {'Accept-Encoding': 'gzip, deflate', Via: '1.1 google'},
      });
      assert.equal(res.statusCode, 200, `Expected 200 for ${tc.path}`);
      assert.equal(res.headers['content-type'], tc.contentType);
      assert.equal(res.headers['content-encoding'], 'gzip');
      assert.equal(res.headers['vary'], 'Accept-Encoding');
      assert.equal(res.headers['cache-control'], STATIC_ASSET_CACHE_CONTROL);
      assert.match(res.headers['etag'] ?? '', /^W\/"[A-Za-z0-9_-]+"$/);
      assertSecurityHeaders(res.headers);

      const decoded = gunzipSync(res.body);
      if (tc.expectedText !== undefined) {
        assert.ok(decoded.toString('utf8').includes(tc.expectedText));
      }
    }
  });

  it('returns 304 Not Modified when If-None-Match matches a 200 asset ETag', async () => {
    const initial = await sendRequest(port, '/public/js/index.js', {
      headers: {'Accept-Encoding': 'gzip'},
    });
    const etag = initial.headers['etag'];
    assert.ok(etag, 'Expected ETag header on static asset');

    const strongVariant = etag.replace(/^W\//, '');
    for (const ifNoneMatch of [etag, `"other", ${strongVariant}`, '*']) {
      const cached = await sendRequest(port, '/public/js/index.js', {
        headers: {'If-None-Match': ifNoneMatch, 'Accept-Encoding': 'gzip'},
      });
      assert.equal(cached.statusCode, 304);
      assert.equal(cached.body.length, 0);
      assert.equal(cached.headers['etag'], etag);
      assert.equal(cached.headers['cache-control'], STATIC_ASSET_CACHE_CONTROL);
      assert.equal(cached.headers['vary'], 'Accept-Encoding');
      assertSecurityHeaders(cached.headers);
    }

    const mismatch = await sendRequest(port, '/public/js/index.js', {
      headers: {'If-None-Match': 'W/"stale-etag"'},
    });
    assert.equal(mismatch.statusCode, 200);
    assert.ok(mismatch.body.length > 0);
  });

  it('returns 304 Not Modified when If-None-Match matches an SPA HTML route ETag', async () => {
    const initial = await sendRequest(port, '/', {
      headers: {'Accept-Encoding': 'gzip'},
    });
    const etag = initial.headers['etag'];
    assert.ok(etag, 'Expected ETag header on SPA route');

    const cached = await sendRequest(port, '/stats', {
      headers: {'If-None-Match': etag, 'Accept-Encoding': 'gzip'},
    });
    assert.equal(cached.statusCode, 304);
    assert.equal(cached.body.length, 0);
    assert.equal(cached.headers['etag'], etag);
    assert.equal(cached.headers['cache-control'], HTML_CACHE_CONTROL);
    assert.equal(cached.headers['vary'], 'Accept-Encoding');
    assertSecurityHeaders(cached.headers);
  });

  it('handles repeated slashes, scheme-relative paths, backslashes, and absolute-form targets safely', async () => {
    // Leading // must not be parsed as a scheme-relative host (e.g. //stats -> /).
    for (const validPath of [
      '//stats',
      '//features/grid',
      '/features//grid',
      '//public/js/index.js',
      'http://webstatus.dev/stats',
    ]) {
      const res = await sendRequest(port, validPath, {
        headers: {'Accept-Encoding': 'identity'},
      });
      assert.equal(res.statusCode, 200, `Expected 200 for ${validPath}`);
    }

    for (const invalidPath of [
      '//bad_url',
      '//evil.com/stats',
      '/.//evil.com',
      '/\\\\evil.com',
    ]) {
      const res = await sendRequest(port, invalidPath, {
        headers: {'Accept-Encoding': 'identity'},
      });
      assert.equal(res.statusCode, 404, `Expected 404 for ${invalidPath}`);
    }
  });

  it('respects Accept-Encoding: gzip;q=0 by sending uncompressed body', async () => {
    const res = await sendRequest(port, '/public/js/index.js', {
      headers: {'Accept-Encoding': 'gzip;q=0'},
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.headers['vary'], 'Accept-Encoding');
    assert.ok(res.body.toString('utf8').includes('console.log("webstatus");'));
  });

  it('returns HTTP 404 with SPA HTML shell for unknown routes, missing /public assets, and traversal', async () => {
    const badPaths = [
      '/bad_url',
      '/public/junk',
      '/features/grid/extra',
      '/public/../../etc/passwd',
      '/%2e%2e/etc/passwd',
    ];

    for (const badPath of badPaths) {
      const res = await sendRequest(port, badPath, {
        headers: {'Accept-Encoding': 'identity', 'If-None-Match': '*'},
      });
      assert.equal(res.statusCode, 404, `Expected 404 for ${badPath}`);
      assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
      assert.equal(res.headers['cache-control'], NOT_FOUND_CACHE_CONTROL);
      assert.equal(res.headers['etag'], undefined);
      assertSecurityHeaders(res.headers);
      assert.match(res.body.toString('utf8'), /<webstatus-app settings=/);
    }
  });

  it('redirects www. hosts to apex preserving path, query, and X-Forwarded-Proto', async () => {
    const httpsRes = await sendRequest(port, '/features/grid?q=css', {
      headers: {
        Host: 'www.webstatus.dev',
        'X-Forwarded-Proto': 'https',
      },
    });
    assert.equal(httpsRes.statusCode, 301);
    assert.equal(
      httpsRes.headers['location'],
      'https://webstatus.dev/features/grid?q=css',
    );
    assertSecurityHeaders(httpsRes.headers);

    const httpRes = await sendRequest(port, '/stats', {
      headers: {Host: 'WWW.webstatus.dev'},
    });
    assert.equal(httpRes.statusCode, 301);
    assert.equal(httpRes.headers['location'], 'http://webstatus.dev/stats');

    // Non-www staging/proxy host must not redirect.
    const stagingRes = await sendRequest(port, '/', {
      headers: {
        Host: 'staging.webstatus.dev',
        'X-Forwarded-Proto': 'https',
        Via: '1.1 google',
      },
    });
    assert.equal(stagingRes.statusCode, 200);

    // Malformed www. Host headers must not produce a 301 redirect.
    for (const badHost of [
      'www.evil.com\\x',
      'www.evil.com?x',
      'www.evil.com/path',
    ]) {
      const res = await sendRequest(port, '/', {headers: {Host: badHost}});
      assert.equal(res.statusCode, 200, `Expected no redirect for ${badHost}`);
      assert.equal(res.headers['location'], undefined);
    }
  });

  it('supports HEAD requests on static, SPA, and 404 routes and rejects non-GET/HEAD methods with 405', async () => {
    const staticHead = await sendRequest(port, '/public/js/index.js', {
      method: 'HEAD',
      headers: {'Accept-Encoding': 'gzip'},
    });
    assert.equal(staticHead.statusCode, 200);
    assert.equal(staticHead.body.length, 0);
    assert.equal(staticHead.headers['content-encoding'], 'gzip');
    assert.ok(Number(staticHead.headers['content-length']) > 0);
    assertSecurityHeaders(staticHead.headers);

    const spaHead = await sendRequest(port, '/stats', {
      method: 'HEAD',
      headers: {'Accept-Encoding': 'gzip'},
    });
    assert.equal(spaHead.statusCode, 200);
    assert.equal(spaHead.body.length, 0);
    assert.equal(spaHead.headers['content-encoding'], 'gzip');
    assert.equal(spaHead.headers['cache-control'], HTML_CACHE_CONTROL);
    assert.ok(Number(spaHead.headers['content-length']) > 0);
    assertSecurityHeaders(spaHead.headers);

    const notFoundHead = await sendRequest(port, '/bad_url', {
      method: 'HEAD',
      headers: {'Accept-Encoding': 'identity'},
    });
    assert.equal(notFoundHead.statusCode, 404);
    assert.equal(notFoundHead.body.length, 0);
    assert.equal(
      notFoundHead.headers['cache-control'],
      NOT_FOUND_CACHE_CONTROL,
    );
    assert.equal(notFoundHead.headers['etag'], undefined);
    assert.ok(Number(notFoundHead.headers['content-length']) > 0);
    assertSecurityHeaders(notFoundHead.headers);

    const postRes = await sendRequest(port, '/', {method: 'POST'});
    assert.equal(postRes.statusCode, 405);
    assert.equal(postRes.headers['allow'], 'GET, HEAD');
    assertSecurityHeaders(postRes.headers);
  });
});
