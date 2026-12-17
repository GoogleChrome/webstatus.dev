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

/** @fileoverview Shared SPA route manifest and matcher for client and server. */

/** Parameter values extracted from a matched route pathname. */
export type RouteParams = Readonly<Record<string, string | undefined>>;

/** Normalized location passed by the router to rendered page components. */
export interface RouteLocation {
  readonly pathname: string;
  readonly search: string;
  readonly params: RouteParams;
}

/** Custom element tag rendered when no route in `APP_ROUTES` matches. */
export const NOT_FOUND_COMPONENT = 'webstatus-notfound-error-page' as const;

/** Custom element tags mapped to declared routes in `APP_ROUTES`. */
export type AppRouteComponent =
  | 'webstatus-overview-page'
  | 'webstatus-feature-page'
  | 'webstatus-stats-page'
  | 'webstatus-notification-channels-page'
  | 'webstatus-subscriptions-page'
  | 'webstatus-code-subscriptions-page'
  | 'webstatus-feature-gone-split-page';

/** Any page custom element tag renderable by `<webstatus-app>`. */
export type PageComponent = AppRouteComponent | typeof NOT_FOUND_COMPONENT;

/** Declarative mapping from a URL pathname pattern to a page custom element. */
export interface AppRoute {
  readonly path: string;
  readonly component: AppRouteComponent;
}

/** Result of matching a pathname against `APP_ROUTES`. */
export interface MatchedRoute {
  readonly component: PageComponent;
  readonly params: RouteParams;
  readonly matched: boolean;
}

/** Compiled route entry capable of matching a canonicalized pathname. */
export interface CompiledRouteMatcher {
  readonly route: AppRoute;
  match(pathname: string): RouteParams | null;
}

/** Options controlling how declarative routes are compiled into matchers. */
export interface RouteMatcherOptions {
  /**
   * Override the `URLPattern` constructor used to compile matchers. Pass
   * `null` to force the pure-JS `matchRouteSegments` fallback (e.g. in tests).
   */
  readonly urlPattern?: typeof URLPattern | null;
}

const REPEATED_SLASH_PATTERN = /\/{2,}/g;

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
    const resolved = new URL(`http://localhost${pathname}`).pathname;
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
 * Single declarative route manifest shared by the client router and the
 * frontend HTTP server. Keep paths limited to literal segments and `:param`
 * placeholders so native `URLPattern` and the segment-matching fallback stay
 * strictly equivalent across server and browser runtimes.
 */
export const APP_ROUTES: readonly AppRoute[] = [
  {
    path: '/',
    component: 'webstatus-overview-page',
  },
  {
    path: '/features/:featureId',
    component: 'webstatus-feature-page',
  },
  {
    path: '/stats',
    component: 'webstatus-stats-page',
  },
  {
    path: '/settings/notification-channels',
    component: 'webstatus-notification-channels-page',
  },
  {
    path: '/settings/subscriptions',
    component: 'webstatus-subscriptions-page',
  },
  {
    path: '/settings/code-subscriptions',
    component: 'webstatus-code-subscriptions-page',
  },
  {
    path: '/errors-410/feature-gone-split',
    component: 'webstatus-feature-gone-split-page',
  },
];

/**
 * Fallback segment matcher for browsers without native `URLPattern` support.
 * Expects a canonicalized pathname and matches literal segments and `:param`
 * placeholders with strict trailing-slash and case semantics matching
 * `URLPattern({pathname})`.
 */
export function matchRouteSegments(
  patternPath: string,
  pathname: string,
): RouteParams | null {
  if (patternPath === '/') {
    return pathname === '/' ? {} : null;
  }
  const patternParts = patternPath.split('/');
  const pathParts = pathname.split('/');
  if (patternParts.length !== pathParts.length) {
    return null;
  }
  const params: Record<string, string | undefined> = {};
  for (let i = 0; i < patternParts.length; i++) {
    const patternPart = patternParts[i];
    const pathPart = pathParts[i];
    if (patternPart.startsWith(':') && patternPart.length > 1) {
      if (pathPart === '') {
        return null;
      }
      params[patternPart.slice(1)] = pathPart;
    } else if (patternPart !== pathPart) {
      return null;
    }
  }
  return params;
}

/** Compiles declarative `AppRoute` entries into pathname matchers. */
export function createRouteMatchers(
  routes: readonly AppRoute[] = APP_ROUTES,
  options: RouteMatcherOptions = {},
): readonly CompiledRouteMatcher[] {
  const urlPatternCtor =
    options.urlPattern !== undefined
      ? options.urlPattern
      : typeof URLPattern === 'function'
        ? URLPattern
        : null;
  return routes.map(route => {
    if (urlPatternCtor !== null) {
      const pattern = new urlPatternCtor({pathname: route.path});
      return {
        route,
        match(pathname: string): RouteParams | null {
          const result = pattern.exec({pathname});
          return result ? result.pathname.groups : null;
        },
      };
    }
    return {
      route,
      match: (pathname: string) => matchRouteSegments(route.path, pathname),
    };
  });
}

let defaultRouteMatchers: readonly CompiledRouteMatcher[] | undefined;

function getDefaultRouteMatchers(): readonly CompiledRouteMatcher[] {
  if (defaultRouteMatchers === undefined) {
    defaultRouteMatchers = createRouteMatchers(APP_ROUTES);
  }
  return defaultRouteMatchers;
}

/**
 * Canonicalizes `pathname`, matches it against `APP_ROUTES`, and decodes
 * extracted `:param` segments uniformly across native `URLPattern` and the
 * segment-matching fallback. Falls back to `NOT_FOUND_COMPONENT`.
 */
export function matchRoute(
  pathname: string,
  matchers: readonly CompiledRouteMatcher[] = getDefaultRouteMatchers(),
): MatchedRoute {
  const canonicalPathname = canonicalizePathname(pathname);
  if (canonicalPathname !== '') {
    for (const matcher of matchers) {
      const params = matcher.match(canonicalPathname);
      if (params !== null) {
        return {
          component: matcher.route.component,
          params: decodeRouteParams(params),
          matched: true,
        };
      }
    }
  }
  return {
    component: NOT_FOUND_COMPONENT,
    params: {},
    matched: false,
  };
}
