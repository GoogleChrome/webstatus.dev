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
  DEFAULT_PORT,
  DEFAULT_STATIC_DIR,
  ENV_VARS,
  HEADERS_TIMEOUT_MS,
  KEEP_ALIVE_TIMEOUT_MS,
  loadServerConfig,
} from '../config.js';

const BASE_CLOUD_RUN_ENV = {
  [ENV_VARS.API_URL]: 'https://api.webstatus.dev',
  [ENV_VARS.FIREBASE_APP_API_KEY]: 'test-api-key',
  [ENV_VARS.FIREBASE_APP_AUTH_DOMAIN]: 'webstatus-dev.firebaseapp.com',
  [ENV_VARS.FIREBASE_AUTH_TENANT_ID]: 'tenant-123',
  [ENV_VARS.K_REVISION]: 'prod-frontend-00042-xyz',
  [ENV_VARS.GOOGLE_ANALYTICS_ID]: 'G-TEST1234',
};

const BASE_LOCAL_ENV = {
  [ENV_VARS.API_URL]: 'http://localhost:8080',
  [ENV_VARS.FIREBASE_APP_API_KEY]: 'local',
  [ENV_VARS.FIREBASE_APP_AUTH_DOMAIN]: 'local',
  [ENV_VARS.FIREBASE_AUTH_EMULATOR_URL]: 'http://localhost:9099',
  [ENV_VARS.K_REVISION]: 'local',
};

describe('loadServerConfig', () => {
  it('loads a valid Cloud Run configuration with tenant ID', () => {
    const config = loadServerConfig(BASE_CLOUD_RUN_ENV);
    assert.equal(config.port, DEFAULT_PORT);
    assert.equal(config.staticDir, DEFAULT_STATIC_DIR);
    assert.equal(config.keepAliveTimeoutMs, KEEP_ALIVE_TIMEOUT_MS);
    assert.equal(config.headersTimeoutMs, HEADERS_TIMEOUT_MS);
    assert.equal(
      config.version,
      Buffer.from('prod-frontend-00042-xyz', 'utf8').toString('base64url'),
    );
    assert.equal(config.googleAnalyticsId, 'G-TEST1234');
    assert.deepEqual(config.appSettings, {
      apiUrl: 'https://api.webstatus.dev',
      firebase: {
        app: {
          apiKey: 'test-api-key',
          authDomain: 'webstatus-dev.firebaseapp.com',
        },
        auth: {
          emulatorURL: '',
          tenantID: 'tenant-123',
        },
      },
    });
  });

  it('loads a valid local configuration with emulator URL and no GA ID', () => {
    const config = loadServerConfig({
      ...BASE_LOCAL_ENV,
      [ENV_VARS.PORT]: '8081',
      [ENV_VARS.STATIC_DIR]: '/tmp/static',
    });
    assert.equal(config.port, 8081);
    assert.equal(config.staticDir, '/tmp/static');
    assert.equal(config.googleAnalyticsId, '');
    assert.equal(
      config.appSettings.firebase.auth.emulatorURL,
      'http://localhost:9099',
    );
    assert.equal(config.appSettings.firebase.auth.tenantID, '');
  });

  it('fails fast listing all missing required variables', () => {
    assert.throws(
      () => loadServerConfig({}),
      /Missing required environment variable\(s\): API_URL, FIREBASE_APP_API_KEY, FIREBASE_APP_AUTH_DOMAIN, K_REVISION/,
    );
  });

  it('fails fast when neither Firebase emulator URL nor tenant ID is set', () => {
    assert.throws(
      () =>
        loadServerConfig({
          [ENV_VARS.API_URL]: 'https://api.webstatus.dev',
          [ENV_VARS.FIREBASE_APP_API_KEY]: 'key',
          [ENV_VARS.FIREBASE_APP_AUTH_DOMAIN]: 'domain',
          [ENV_VARS.K_REVISION]: 'rev-1',
        }),
      /At least one of FIREBASE_AUTH_EMULATOR_URL or FIREBASE_AUTH_TENANT_ID must be set/,
    );
  });

  it('rejects invalid API_URL values and non-HTTP protocols', () => {
    assert.throws(
      () =>
        loadServerConfig({
          ...BASE_LOCAL_ENV,
          [ENV_VARS.API_URL]: 'not-a-url',
        }),
      /Invalid URL for API_URL/,
    );
    assert.throws(
      () =>
        loadServerConfig({
          ...BASE_LOCAL_ENV,
          [ENV_VARS.API_URL]: 'javascript:alert(1)',
        }),
      /Unsupported protocol for API_URL/,
    );
  });

  it('rejects invalid emulator URL and port values', () => {
    assert.throws(
      () =>
        loadServerConfig({
          ...BASE_LOCAL_ENV,
          [ENV_VARS.FIREBASE_AUTH_EMULATOR_URL]: 'ftp://localhost:9099',
        }),
      /Unsupported protocol for FIREBASE_AUTH_EMULATOR_URL/,
    );
    assert.throws(
      () =>
        loadServerConfig({
          ...BASE_LOCAL_ENV,
          [ENV_VARS.PORT]: 'abc',
        }),
      /Invalid PORT value/,
    );
    assert.throws(
      () =>
        loadServerConfig({
          ...BASE_LOCAL_ENV,
          [ENV_VARS.PORT]: '70000',
        }),
      /Out-of-range PORT value/,
    );
  });
});
