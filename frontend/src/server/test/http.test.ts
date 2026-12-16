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
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from 'node:http';
import {type AddressInfo} from 'node:net';
import {after, before, describe, it} from 'node:test';
import {gunzipSync} from 'node:zlib';

import {
  HTML_CACHE_CONTROL,
  HTML_CONTENT_TYPE,
  NOT_FOUND_CACHE_CONTROL,
  createCachedAsset,
} from '../assets.js';
import {SECURITY_HEADERS} from '../config.js';
import {
  HTTP_STATUS,
  acceptsGzip,
  matchesIfNoneMatch,
  parseRequestUrl,
  resolveForwardedProto,
  writeAssetResponse,
} from '../http.js';

describe('parseRequestUrl', () => {
  it('parses origin-form URLs and collapses repeated slashes', () => {
    const parsed = parseRequestUrl('//features//grid?q=css');
    assert.ok(parsed);
    assert.equal(parsed.pathname, '/features/grid');
    assert.equal(parsed.search, '?q=css');
  });

  it('prevents leading double slashes from being treated as a host', () => {
    const stats = parseRequestUrl('//stats');
    assert.ok(stats);
    assert.equal(stats.hostname, 'localhost');
    assert.equal(stats.pathname, '/stats');

    const dotSlash = parseRequestUrl('/.//evil.com');
    assert.ok(dotSlash);
    assert.equal(dotSlash.hostname, 'localhost');
    assert.equal(dotSlash.pathname, '/evil.com');
  });

  it('parses absolute-form HTTP(S) targets and returns undefined on malformed URLs', () => {
    const absolute = parseRequestUrl('https://webstatus.dev/stats?view=all');
    assert.ok(absolute);
    assert.equal(absolute.pathname, '/stats');
    assert.equal(absolute.search, '?view=all');

    assert.equal(parseRequestUrl('http://[invalid'), undefined);
  });
});

describe('resolveForwardedProto', () => {
  it('returns https when X-Forwarded-Proto starts with https', () => {
    assert.equal(
      resolveForwardedProto({'x-forwarded-proto': 'https'}),
      'https',
    );
    assert.equal(
      resolveForwardedProto({'x-forwarded-proto': 'HTTPS, http'}),
      'https',
    );
    assert.equal(
      resolveForwardedProto({'x-forwarded-proto': ['https', 'http']}),
      'https',
    );
  });

  it('defaults to http when absent or non-https', () => {
    assert.equal(resolveForwardedProto({}), 'http');
    assert.equal(resolveForwardedProto({'x-forwarded-proto': 'http'}), 'http');
    assert.equal(resolveForwardedProto({'x-forwarded-proto': 'ftp'}), 'http');
  });
});

describe('acceptsGzip', () => {
  it('returns true when gzip is accepted and not disabled', () => {
    assert.equal(acceptsGzip({'accept-encoding': 'gzip'}), true);
    assert.equal(acceptsGzip({'accept-encoding': 'br, gzip, deflate'}), true);
    assert.equal(acceptsGzip({'accept-encoding': 'gzip;q=0.5'}), true);
    assert.equal(acceptsGzip({'accept-encoding': 'deflate, GZIP'}), true);
  });

  it('returns false when absent, unsupported, or disabled with q=0', () => {
    assert.equal(acceptsGzip({}), false);
    assert.equal(acceptsGzip({'accept-encoding': 'identity'}), false);
    assert.equal(acceptsGzip({'accept-encoding': 'br'}), false);
    assert.equal(acceptsGzip({'accept-encoding': 'gzip;q=0'}), false);
    assert.equal(acceptsGzip({'accept-encoding': 'br, gzip;q=0.000'}), false);
  });
});

describe('matchesIfNoneMatch', () => {
  const etag = 'W/"abc123"';

  it('matches weak, strong, comma-separated, and wildcard ETags', () => {
    assert.equal(matchesIfNoneMatch({'if-none-match': etag}, etag), true);
    assert.equal(matchesIfNoneMatch({'if-none-match': '"abc123"'}, etag), true);
    assert.equal(
      matchesIfNoneMatch({'if-none-match': '"other", W/"abc123"'}, etag),
      true,
    );
    assert.equal(matchesIfNoneMatch({'if-none-match': '*'}, etag), true);
  });

  it('returns false when header is missing or does not match', () => {
    assert.equal(matchesIfNoneMatch({}, etag), false);
    assert.equal(
      matchesIfNoneMatch({'if-none-match': 'W/"different"'}, etag),
      false,
    );
  });
});

describe('writeAssetResponse', () => {
  const compressibleAsset = createCachedAsset(
    Buffer.from('<html>hello world</html>'.repeat(10), 'utf8'),
    HTML_CONTENT_TYPE,
    true,
    HTML_CACHE_CONTROL,
  );
  const incompressibleAsset = createCachedAsset(
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    'image/jpeg',
    false,
    'public, max-age=0, must-revalidate',
  );

  let server: Server;
  let port: number;

  function fetchTest(
    path: string,
    options: {method?: string; headers?: Record<string, string>} = {},
  ): Promise<{statusCode: number; headers: IncomingHttpHeaders; body: Buffer}> {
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

  before(async () => {
    server = createServer((req, res) => {
      if (req.url === '/incompressible') {
        writeAssetResponse(req, res, HTTP_STATUS.OK, incompressibleAsset);
        return;
      }
      if (req.url === '/not-found') {
        writeAssetResponse(req, res, HTTP_STATUS.NOT_FOUND, compressibleAsset);
        return;
      }
      writeAssetResponse(req, res, HTTP_STATUS.OK, compressibleAsset);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('serves gzipped body with ETag, Vary, Cache-Control, and security headers', async () => {
    const res = await fetchTest('/', {headers: {'Accept-Encoding': 'gzip'}});
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.equal(res.headers['vary'], 'Accept-Encoding');
    assert.equal(res.headers['etag'], compressibleAsset.etag);
    assert.equal(res.headers['cache-control'], HTML_CACHE_CONTROL);
    for (const [name, expected] of Object.entries(SECURITY_HEADERS)) {
      assert.equal(res.headers[name.toLowerCase()], expected);
    }
    assert.deepEqual(gunzipSync(res.body), compressibleAsset.body);
  });

  it('omits Content-Encoding and Vary for incompressible assets', async () => {
    const res = await fetchTest('/incompressible', {
      headers: {'Accept-Encoding': 'gzip'},
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'image/jpeg');
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.headers['vary'], undefined);
    assert.deepEqual(res.body, incompressibleAsset.body);
  });

  it('returns 304 on matching If-None-Match for 200, but never for 404', async () => {
    const cached = await fetchTest('/', {
      headers: {'If-None-Match': compressibleAsset.etag},
    });
    assert.equal(cached.statusCode, 304);
    assert.equal(cached.body.length, 0);
    assert.equal(cached.headers['etag'], compressibleAsset.etag);

    const notFound = await fetchTest('/not-found', {
      headers: {'If-None-Match': compressibleAsset.etag},
    });
    assert.equal(notFound.statusCode, 404);
    assert.equal(notFound.headers['etag'], undefined);
    assert.equal(notFound.headers['cache-control'], NOT_FOUND_CACHE_CONTROL);
  });
});
