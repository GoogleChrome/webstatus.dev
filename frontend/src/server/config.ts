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

import {type AppSettings} from '../common/app-settings.js';

export const ENV_VARS = {
  PORT: 'PORT',
  STATIC_DIR: 'STATIC_DIR',
  API_URL: 'API_URL',
  GOOGLE_ANALYTICS_ID: 'GOOGLE_ANALYTICS_ID',
  FIREBASE_APP_API_KEY: 'FIREBASE_APP_API_KEY',
  FIREBASE_APP_AUTH_DOMAIN: 'FIREBASE_APP_AUTH_DOMAIN',
  FIREBASE_AUTH_EMULATOR_URL: 'FIREBASE_AUTH_EMULATOR_URL',
  FIREBASE_AUTH_TENANT_ID: 'FIREBASE_AUTH_TENANT_ID',
  K_REVISION: 'K_REVISION',
} as const;

export const DEFAULT_HOST = '0.0.0.0';
export const DEFAULT_PORT = 5555;
export const DEFAULT_STATIC_DIR = '/app/static';

// Exceed the Google Cloud External HTTP(S) Load Balancer 600s idle keep-alive
// timeout so the origin never closes an idle socket out from under the proxy.
export const KEEP_ALIVE_TIMEOUT_MS = 620_000;
export const HEADERS_TIMEOUT_MS = 621_000;

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
};

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly staticDir: string;
  readonly keepAliveTimeoutMs: number;
  readonly headersTimeoutMs: number;
  readonly version: string;
  readonly googleAnalyticsId: string;
  readonly appSettings: AppSettings;
}

export type EnvMap = Readonly<Record<string, string | undefined>>;

function readTrimmed(env: EnvMap, name: string): string {
  return (env[name] ?? '').trim();
}

function parsePort(rawPort: string): number {
  if (rawPort === '') {
    return DEFAULT_PORT;
  }
  if (!/^\d+$/.test(rawPort)) {
    throw new Error(`Invalid ${ENV_VARS.PORT} value: "${rawPort}"`);
  }
  const port = Number(rawPort);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Out-of-range ${ENV_VARS.PORT} value: "${rawPort}"`);
  }
  return port;
}

function validateHttpUrl(envName: string, rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL for ${envName}: "${rawUrl}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported protocol for ${envName}: "${parsed.protocol}" (expected http: or https:)`,
    );
  }
  return rawUrl;
}

export function loadServerConfig(env: EnvMap): ServerConfig {
  const requiredNames = [
    ENV_VARS.API_URL,
    ENV_VARS.FIREBASE_APP_API_KEY,
    ENV_VARS.FIREBASE_APP_AUTH_DOMAIN,
    ENV_VARS.K_REVISION,
  ] as const;

  const missing = requiredNames.filter(name => readTrimmed(env, name) === '');
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}`,
    );
  }

  const apiUrl = validateHttpUrl(
    ENV_VARS.API_URL,
    readTrimmed(env, ENV_VARS.API_URL),
  );
  const firebaseApiKey = readTrimmed(env, ENV_VARS.FIREBASE_APP_API_KEY);
  const firebaseAuthDomain = readTrimmed(
    env,
    ENV_VARS.FIREBASE_APP_AUTH_DOMAIN,
  );
  const kRevision = readTrimmed(env, ENV_VARS.K_REVISION);

  const emulatorURL = readTrimmed(env, ENV_VARS.FIREBASE_AUTH_EMULATOR_URL);
  const tenantID = readTrimmed(env, ENV_VARS.FIREBASE_AUTH_TENANT_ID);

  if (emulatorURL === '' && tenantID === '') {
    throw new Error(
      `At least one of ${ENV_VARS.FIREBASE_AUTH_EMULATOR_URL} or ${ENV_VARS.FIREBASE_AUTH_TENANT_ID} must be set`,
    );
  }
  if (emulatorURL !== '') {
    validateHttpUrl(ENV_VARS.FIREBASE_AUTH_EMULATOR_URL, emulatorURL);
  }

  return {
    host: DEFAULT_HOST,
    port: parsePort(readTrimmed(env, ENV_VARS.PORT)),
    staticDir: readTrimmed(env, ENV_VARS.STATIC_DIR) || DEFAULT_STATIC_DIR,
    keepAliveTimeoutMs: KEEP_ALIVE_TIMEOUT_MS,
    headersTimeoutMs: HEADERS_TIMEOUT_MS,
    version: Buffer.from(kRevision, 'utf8').toString('base64url'),
    googleAnalyticsId: readTrimmed(env, ENV_VARS.GOOGLE_ANALYTICS_ID),
    appSettings: {
      apiUrl,
      firebase: {
        app: {
          apiKey: firebaseApiKey,
          authDomain: firebaseAuthDomain,
        },
        auth: {
          emulatorURL,
          tenantID,
        },
      },
    },
  };
}
