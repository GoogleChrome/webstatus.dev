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
 * @fileoverview Frontend HTTP server request pipeline: method gating, `www.`
 * apex redirect, static asset lookup, and declarative SPA route matching.
 */

import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from 'node:http';

import {APP_ROUTES, type AppRoute} from '../common/routes.js';
import {type AssetStore, loadAssets} from './assets.js';
import {SECURITY_HEADERS, type ServerConfig} from './config.js';
import {
  ALLOWED_METHODS,
  BAD_REQUEST_BODY,
  HTTP_HEADERS,
  HTTP_METHODS,
  HTTP_STATUS,
  parseRequestUrl,
  resolveForwardedProto,
  writeAssetResponse,
} from './http.js';

// Matches valid www.<host>[:port] Host headers for canonical apex redirect.
const WWW_HOST_PATTERN = /^www\.([a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d{1,5})?)$/i;

/** Compiles declarative `AppRoute` entries into `URLPattern` matchers. */
export function createRouteMatchers(
  routes: readonly AppRoute[],
): readonly URLPattern[] {
  return routes.map(route => new URLPattern({pathname: route.path}));
}

/** Creates the HTTP request listener serving static assets and SPA routes. */
export function createRequestHandler(
  assets: AssetStore,
  routeMatchers: readonly URLPattern[] = createRouteMatchers(APP_ROUTES),
): RequestListener {
  return (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method !== HTTP_METHODS.GET && req.method !== HTTP_METHODS.HEAD) {
      res.writeHead(HTTP_STATUS.METHOD_NOT_ALLOWED, {
        ...SECURITY_HEADERS,
        [HTTP_HEADERS.ALLOW]: ALLOWED_METHODS,
      });
      res.end();
      return;
    }

    const parsedUrl = parseRequestUrl(req.url ?? '/');
    if (parsedUrl === undefined) {
      res.writeHead(HTTP_STATUS.BAD_REQUEST, SECURITY_HEADERS);
      res.end(BAD_REQUEST_BODY);
      return;
    }

    const wwwMatch = WWW_HOST_PATTERN.exec(req.headers.host ?? '');
    if (wwwMatch !== null) {
      const proto = resolveForwardedProto(req.headers);
      res.writeHead(HTTP_STATUS.MOVED_PERMANENTLY, {
        ...SECURITY_HEADERS,
        [HTTP_HEADERS.LOCATION]: `${proto}://${wwwMatch[1]}${parsedUrl.pathname}${parsedUrl.search}`,
      });
      res.end();
      return;
    }

    const {pathname} = parsedUrl;

    const staticAsset = assets.files.get(pathname);
    if (staticAsset !== undefined) {
      writeAssetResponse(req, res, HTTP_STATUS.OK, staticAsset);
      return;
    }

    // Return HTTP 404 with the SPA HTML shell for unknown paths so the client
    // router renders the styled not-found component while preserving 404 status.
    const isKnownRoute = routeMatchers.some(pattern =>
      pattern.test({pathname}),
    );
    writeAssetResponse(
      req,
      res,
      isKnownRoute ? HTTP_STATUS.OK : HTTP_STATUS.NOT_FOUND,
      assets.index,
    );
  };
}

/** Creates and configures the frontend Node.js HTTP server instance. */
export function createAppServer(
  config: ServerConfig,
  assets: AssetStore = loadAssets(config),
): Server {
  const handler = createRequestHandler(assets);
  const server = createServer(handler);
  server.keepAliveTimeout = config.keepAliveTimeoutMs;
  return server;
}
