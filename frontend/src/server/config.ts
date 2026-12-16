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
 * @fileoverview Environment variable schema, startup validation, and immutable
 * server configuration for the frontend HTTP server.
 */

import {type AppSettings} from '../common/app-settings.js';

export const DEFAULT_HOST = '0.0.0.0';
export const DEFAULT_PORT = 5555;
export const DEFAULT_STATIC_DIR = '/app/static';

/**
 * Keep idle connections open longer than upstream proxy idle timeouts (such as
 * Cloud Run's proxy and GCP's 600s load-balancer idle timeout) so the origin
 * does not close an idle socket out from under a forwarded request.
 * `headersTimeout` is intentionally left at Node's 60s default so slow-header
 * clients cannot hold sockets open.
 */
export const KEEP_ALIVE_TIMEOUT_MS = 620_000;

/** Security response headers attached to every HTTP response. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
};

const MIN_PORT = 0;
const MAX_PORT = 65535;
const PORT_PATTERN = /^\d+$/;
const GA_MEASUREMENT_ID_PATTERN = /^G-[A-Z0-9]+$/;
const ALLOWED_URL_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/** Specification for a required string environment variable. */
export interface RequiredStringEnvVar {
  readonly name: string;
  readonly required: true;
  readonly parse?: (raw: string, name: string) => string;
}

/** Specification for an optional string environment variable with a default. */
export interface OptionalStringEnvVar {
  readonly name: string;
  readonly required: false;
  readonly defaultValue: string;
  readonly parse?: (raw: string, name: string) => string;
}

/** Specification for a required non-string environment variable. */
export interface RequiredParsedEnvVar<T> {
  readonly name: string;
  readonly required: true;
  readonly parse: (raw: string, name: string) => T;
}

/** Specification for an optional non-string environment variable. */
export interface OptionalParsedEnvVar<T> {
  readonly name: string;
  readonly required: false;
  readonly defaultValue: T;
  readonly parse: (raw: string, name: string) => T;
}

export type StringEnvVarSpec = RequiredStringEnvVar | OptionalStringEnvVar;
export type ParsedEnvVarSpec<T> =
  RequiredParsedEnvVar<T> | OptionalParsedEnvVar<T>;
export type EnvVarSpec = StringEnvVarSpec | ParsedEnvVarSpec<number>;

function parsePort(rawPort: string, envName: string): number {
  if (!PORT_PATTERN.test(rawPort)) {
    throw new Error(`Invalid ${envName} value: "${rawPort}"`);
  }
  const port = Number(rawPort);
  if (!Number.isSafeInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    throw new Error(`Out-of-range ${envName} value: "${rawPort}"`);
  }
  return port;
}

function validateHttpUrl(rawUrl: string, envName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL for ${envName}: "${rawUrl}"`);
  }
  if (!ALLOWED_URL_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Unsupported protocol for ${envName}: "${parsed.protocol}" (expected http: or https:)`,
    );
  }
  return rawUrl;
}

function validateGoogleAnalyticsId(rawId: string, envName: string): string {
  if (!GA_MEASUREMENT_ID_PATTERN.test(rawId)) {
    throw new Error(
      `Invalid ${envName} value: "${rawId}" (expected GA4 measurement ID matching G-XXXXXXXXXX)`,
    );
  }
  return rawId;
}

/**
 * Declarative registry of all environment variables read by the server,
 * including requiredness, defaults, and parsers.
 */
export const ENV_VARS = {
  PORT: {
    name: 'PORT',
    required: false,
    defaultValue: DEFAULT_PORT,
    parse: parsePort,
  },
  STATIC_DIR: {
    name: 'STATIC_DIR',
    required: false,
    defaultValue: DEFAULT_STATIC_DIR,
  },
  API_URL: {
    name: 'API_URL',
    required: true,
    parse: validateHttpUrl,
  },
  GOOGLE_ANALYTICS_ID: {
    name: 'GOOGLE_ANALYTICS_ID',
    required: false,
    defaultValue: '',
    parse: validateGoogleAnalyticsId,
  },
  FIREBASE_APP_API_KEY: {
    name: 'FIREBASE_APP_API_KEY',
    required: true,
  },
  FIREBASE_APP_AUTH_DOMAIN: {
    name: 'FIREBASE_APP_AUTH_DOMAIN',
    required: true,
  },
  FIREBASE_AUTH_EMULATOR_URL: {
    name: 'FIREBASE_AUTH_EMULATOR_URL',
    required: false,
    defaultValue: '',
    parse: validateHttpUrl,
  },
  FIREBASE_AUTH_TENANT_ID: {
    name: 'FIREBASE_AUTH_TENANT_ID',
    required: false,
    defaultValue: '',
  },
  K_REVISION: {
    name: 'K_REVISION',
    required: true,
  },
} as const satisfies Record<string, EnvVarSpec>;

/** Validated, immutable runtime configuration for the frontend server. */
export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly staticDir: string;
  readonly keepAliveTimeoutMs: number;
  readonly version: string;
  readonly googleAnalyticsId: string;
  readonly appSettings: AppSettings;
}

export type EnvMap = Readonly<Record<string, string | undefined>>;

function readTrimmed(env: EnvMap, name: string): string {
  return (env[name] ?? '').trim();
}

function resolveEnvVar(env: EnvMap, spec: StringEnvVarSpec): string;
function resolveEnvVar<T>(env: EnvMap, spec: ParsedEnvVarSpec<T>): T;
function resolveEnvVar<T>(
  env: EnvMap,
  spec: StringEnvVarSpec | ParsedEnvVarSpec<T>,
): string | T {
  const raw = readTrimmed(env, spec.name);
  if (raw === '') {
    if (spec.required) {
      throw new Error(`Missing required environment variable: ${spec.name}`);
    }
    return spec.defaultValue;
  }
  return spec.parse ? spec.parse(raw, spec.name) : raw;
}

/**
 * Validates and parses the process environment into a `ServerConfig`.
 * Fails fast if any required variable is missing, malformed, or if neither
 * Firebase Auth emulator URL nor tenant ID is configured.
 */
export function loadServerConfig(env: EnvMap): ServerConfig {
  const missing = Object.values(ENV_VARS)
    .filter(spec => spec.required && readTrimmed(env, spec.name) === '')
    .map(spec => spec.name);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}`,
    );
  }

  const port = resolveEnvVar(env, ENV_VARS.PORT);
  const staticDir = resolveEnvVar(env, ENV_VARS.STATIC_DIR);
  const apiUrl = resolveEnvVar(env, ENV_VARS.API_URL);
  const googleAnalyticsId = resolveEnvVar(env, ENV_VARS.GOOGLE_ANALYTICS_ID);
  const firebaseApiKey = resolveEnvVar(env, ENV_VARS.FIREBASE_APP_API_KEY);
  const firebaseAuthDomain = resolveEnvVar(
    env,
    ENV_VARS.FIREBASE_APP_AUTH_DOMAIN,
  );
  const emulatorUrl = resolveEnvVar(env, ENV_VARS.FIREBASE_AUTH_EMULATOR_URL);
  const tenantId = resolveEnvVar(env, ENV_VARS.FIREBASE_AUTH_TENANT_ID);
  const kRevision = resolveEnvVar(env, ENV_VARS.K_REVISION);

  // Local dev uses the Firebase Auth emulator while Cloud Run uses a tenant ID.
  if (emulatorUrl === '' && tenantId === '') {
    throw new Error(
      `At least one of ${ENV_VARS.FIREBASE_AUTH_EMULATOR_URL.name} or ${ENV_VARS.FIREBASE_AUTH_TENANT_ID.name} must be set`,
    );
  }

  return {
    host: DEFAULT_HOST,
    port,
    staticDir,
    keepAliveTimeoutMs: KEEP_ALIVE_TIMEOUT_MS,
    // Encode K_REVISION as URL-safe base64url for `/public/js/index.js?v=...`
    // cache busting without exposing raw Cloud Run revision names in HTML.
    version: Buffer.from(kRevision, 'utf8').toString('base64url'),
    googleAnalyticsId,
    appSettings: {
      apiUrl,
      firebase: {
        app: {
          apiKey: firebaseApiKey,
          authDomain: firebaseAuthDomain,
        },
        auth: {
          emulatorURL: emulatorUrl,
          tenantID: tenantId,
        },
      },
    },
  };
}
