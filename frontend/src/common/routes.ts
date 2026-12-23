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

/** @fileoverview Shared route manifest and matcher for client and server. */

/** Parameter values extracted from a matched route pathname. */
export type RouteParams = Readonly<Record<string, string | undefined>>;

/** Normalized location passed by the router to rendered page components. */
export interface RouteLocation {
  readonly pathname: string;
  readonly search: string;
  readonly params: RouteParams;
}

/** Semantic route ID returned when no route in `APP_ROUTES` matches. */
export const NOT_FOUND_ROUTE_ID = 'notFound';

interface AppRouteDefinition {
  readonly id: string;
  readonly path: string;
}

/**
 * Single declarative route manifest shared by the client router and the
 * frontend HTTP server. Keep paths limited to literal segments and `:param`
 * placeholders so native `URLPattern` and the segment-matching fallback stay
 * strictly equivalent across server and browser runtimes.
 */
export const APP_ROUTES = [
  {
    id: 'overview',
    path: '/',
  },
  {
    id: 'feature',
    path: '/features/:featureId',
  },
  {
    id: 'stats',
    path: '/stats',
  },
  {
    id: 'notificationChannels',
    path: '/settings/notification-channels',
  },
  {
    id: 'subscriptions',
    path: '/settings/subscriptions',
  },
  {
    id: 'codeSubscriptions',
    path: '/settings/code-subscriptions',
  },
  {
    id: 'featureGoneSplit',
    path: '/errors-410/feature-gone-split',
  },
] as const satisfies readonly AppRouteDefinition[];

/** Semantic route IDs derived directly from `APP_ROUTES`. */
export type AppRouteId = (typeof APP_ROUTES)[number]['id'];

/** Any route ID renderable by the application, including 404 not-found. */
export type PageRouteId = AppRouteId | typeof NOT_FOUND_ROUTE_ID;

/** Declarative mapping from a semantic route ID to a URL pathname pattern. */
export interface AppRoute {
  readonly id: AppRouteId;
  readonly path: string;
}

/** Result of matching a pathname against `APP_ROUTES`. */
export interface MatchedRoute {
  readonly id: PageRouteId;
  readonly params: RouteParams;
  readonly matched: boolean;
}

/** Compiled route entry capable of matching a canonicalized pathname. */
export interface CompiledRouteMatcher {
  readonly route: AppRoute;
  match(pathname: string): RouteParams | undefined;
}

/** Options controlling how declarative routes are compiled into matchers. */
export interface RouteMatcherOptions {
  /**
   * Whether to use native `URLPattern` when available. Defaults to `true`;
   * set to `false` to exercise the pure-JS segment-matching fallback in tests.
   */
  readonly useUrlPattern?: boolean;
}

const CANONICAL_BASE_ORIGIN = 'http://localhost';
const REPEATED_SLASH_PATTERN = /\/{2,}/g;
const PARAM_PREFIX = ':';
const VALID_PARAM_SEGMENT_PATTERN = /^:[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Canonicalizes a URL pathname by resolving dot-segments (`.` and `..`) and
 * collapsing repeated slashes. Returns `''` if `pathname` is not a valid
 * slash-prefixed pathname (for example empty, missing leading `/`, or
 * containing `?` / `#`).
 */
export function canonicalizePathname(pathname: string): string {
  if (
    !pathname.startsWith('/') ||
    pathname.includes('?') ||
    pathname.includes('#')
  ) {
    return '';
  }
  try {
    const resolved = new URL(`${CANONICAL_BASE_ORIGIN}${pathname}`).pathname;
    return resolved.replace(REPEATED_SLASH_PATTERN, '/');
  } catch {
    return '';
  }
}

function decodeParamValue(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    // Keep the raw segment if percent-encoding is malformed so route matching
    // never throws URIError on user-typed URLs.
    return value;
  }
}

function decodeRouteParams(params: RouteParams): RouteParams {
  const decoded: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(params)) {
    decoded[key] = decodeParamValue(value);
  }
  return decoded;
}

/**
 * Fallback segment matcher for browsers without native `URLPattern` support.
 * Expects a canonicalized pathname and matches literal segments and `:param`
 * placeholders with strict trailing-slash and case semantics matching
 * `URLPattern({pathname})`.
 */
function matchRouteSegments(
  patternPath: string,
  pathname: string,
): RouteParams | undefined {
  if (patternPath === '/') {
    return pathname === '/' ? {} : undefined;
  }
  const patternParts = patternPath.split('/');
  const pathParts = pathname.split('/');
  if (patternParts.length !== pathParts.length) {
    return undefined;
  }
  const params: Record<string, string | undefined> = {};
  for (let i = 0; i < patternParts.length; i++) {
    const patternPart = patternParts[i];
    const pathPart = pathParts[i];
    if (
      patternPart.startsWith(PARAM_PREFIX) &&
      patternPart.length > PARAM_PREFIX.length
    ) {
      if (pathPart === '') {
        return undefined;
      }
      params[patternPart.slice(PARAM_PREFIX.length)] = pathPart;
    } else if (patternPart !== pathPart) {
      return undefined;
    }
  }
  return params;
}

/** Compiles declarative `AppRoute` entries into pathname matchers. */
export function createRouteMatchers(
  routes: readonly AppRoute[] = APP_ROUTES,
  options: RouteMatcherOptions = {},
): readonly CompiledRouteMatcher[] {
  const shouldUseUrlPattern =
    (options.useUrlPattern ?? true) && typeof URLPattern === 'function';
  return routes.map(route => {
    if (shouldUseUrlPattern) {
      const pattern = new URLPattern({pathname: route.path});
      return {
        route,
        match(pathname: string): RouteParams | undefined {
          const result = pattern.exec({pathname});
          return result ? result.pathname.groups : undefined;
        },
      };
    }
    for (const segment of route.path.split('/')) {
      if (
        segment.startsWith(PARAM_PREFIX) &&
        !VALID_PARAM_SEGMENT_PATTERN.test(segment)
      ) {
        throw new TypeError(
          `Invalid route parameter segment "${segment}" in "${route.path}"`,
        );
      }
    }
    return {
      route,
      match(pathname: string): RouteParams | undefined {
        return matchRouteSegments(route.path, pathname);
      },
    };
  });
}

const DEFAULT_ROUTE_MATCHERS = createRouteMatchers(APP_ROUTES);

/**
 * Canonicalizes `pathname`, matches it against `APP_ROUTES`, and decodes
 * extracted `:param` segments uniformly across native `URLPattern` and the
 * segment-matching fallback. Falls back to `NOT_FOUND_ROUTE_ID`.
 */
export function matchRoute(
  pathname: string,
  matchers: readonly CompiledRouteMatcher[] = DEFAULT_ROUTE_MATCHERS,
): MatchedRoute {
  const canonicalPathname = canonicalizePathname(pathname);
  if (canonicalPathname !== '') {
    for (const matcher of matchers) {
      const params = matcher.match(canonicalPathname);
      if (params !== undefined) {
        return {
          id: matcher.route.id,
          params: decodeRouteParams(params),
          matched: true,
        };
      }
    }
  }
  return {
    id: NOT_FOUND_ROUTE_ID,
    params: {},
    matched: false,
  };
}
