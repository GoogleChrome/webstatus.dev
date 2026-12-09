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
import {describe, it} from 'node:test';

import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_STATIC_DIR,
  HEADERS_TIMEOUT_MS,
  KEEP_ALIVE_TIMEOUT_MS,
  type ServerConfig,
} from '../config.js';
import {escapeHtmlAttr, renderAppHtml} from '../html.js';

function makeConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    staticDir: DEFAULT_STATIC_DIR,
    keepAliveTimeoutMs: KEEP_ALIVE_TIMEOUT_MS,
    headersTimeoutMs: HEADERS_TIMEOUT_MS,
    version: 'bG9jYWw',
    googleAnalyticsId: 'G-TEST1234',
    appSettings: {
      apiUrl: 'http://localhost:8080',
      firebase: {
        app: {
          apiKey: 'local',
          authDomain: 'local',
        },
        auth: {
          emulatorURL: 'http://localhost:9099',
          tenantID: '',
        },
      },
    },
    ...overrides,
  };
}

function decodeHtmlAttr(encoded: string): string {
  return encoded
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

describe('renderAppHtml', () => {
  it('renders preconnect, versioned script, GA snippet, and AppSettings JSON', () => {
    const config = makeConfig();
    const html = renderAppHtml(config);

    assert.match(
      html,
      /<link rel="preconnect" href="http:\/\/localhost:8080" crossorigin="use-credentials" \/>/,
    );
    assert.match(
      html,
      /<script src="\/public\/js\/index\.js\?v=bG9jYWw"><\/script>/,
    );
    assert.match(
      html,
      /https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=G-TEST1234/,
    );
    assert.match(html, /gtag\('config', "G-TEST1234"\);/);

    const settingsMatch = html.match(
      /<webstatus-app settings='([^']+)'><\/webstatus-app>/,
    );
    assert.ok(settingsMatch, 'Expected <webstatus-app settings=...> element');
    assert.deepEqual(
      JSON.parse(decodeHtmlAttr(settingsMatch[1])),
      config.appSettings,
    );
  });

  it('omits Google Analytics script tags when googleAnalyticsId is empty', () => {
    const html = renderAppHtml(makeConfig({googleAnalyticsId: ''}));
    assert.doesNotMatch(html, /googletagmanager\.com/);
    assert.doesNotMatch(html, /gtag\(/);
  });

  it('escapes HTML special characters in settings and GA ID safely', () => {
    const config = makeConfig({
      googleAnalyticsId: 'G-1</script><script>alert(1)</script>',
      appSettings: {
        apiUrl: 'https://api.example.com/?a=1&b="2"',
        firebase: {
          app: {
            apiKey: "key'with<chars>",
            authDomain: 'auth.example.com',
          },
          auth: {
            emulatorURL: '',
            tenantID: 'tenant&id',
          },
        },
      },
    });

    const html = renderAppHtml(config);
    assert.doesNotMatch(html, /alert\(1\)<\/script>/);
    assert.equal(
      escapeHtmlAttr('a&b<c>d"e\'f'),
      'a&amp;b&lt;c&gt;d&quot;e&#39;f',
    );

    const settingsMatch = html.match(
      /<webstatus-app settings='([^']+)'><\/webstatus-app>/,
    );
    assert.ok(settingsMatch);
    assert.deepEqual(
      JSON.parse(decodeHtmlAttr(settingsMatch[1])),
      config.appSettings,
    );
  });
});
