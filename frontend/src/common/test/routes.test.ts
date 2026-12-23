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
  APP_ROUTES,
  NOT_FOUND_ROUTE_ID,
  canonicalizePathname,
  createRouteMatchers,
  matchRoute,
  type AppRouteId,
  type PageRouteId,
  type RouteParams,
} from '../routes.js';

describe('common routes contract', () => {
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

  it('keeps APP_ROUTES paths and IDs unique and distinct from NOT_FOUND_ROUTE_ID', () => {
    const uniquePaths = new Set(APP_ROUTES.map(route => route.path));
    assert.equal(
      uniquePaths.size,
      APP_ROUTES.length,
      'APP_ROUTES must not contain duplicate paths',
    );

    const uniqueIds = new Set(APP_ROUTES.map(route => route.id));
    assert.equal(
      uniqueIds.size,
      APP_ROUTES.length,
      'APP_ROUTES must not contain duplicate route IDs',
    );

    for (const route of APP_ROUTES) {
      assert.notEqual(
        route.id,
        NOT_FOUND_ROUTE_ID,
        'APP_ROUTES must not reuse NOT_FOUND_ROUTE_ID',
      );
    }
  });

  it('canonicalizes valid pathnames and rejects non-pathname inputs', () => {
    assert.equal(canonicalizePathname('/'), '/');
    assert.equal(canonicalizePathname('//'), '/');
    assert.equal(canonicalizePathname('//stats'), '/stats');
    assert.equal(canonicalizePathname('/features//grid'), '/features/grid');
    assert.equal(
      canonicalizePathname('/features/old/../grid'),
      '/features/grid',
    );
    assert.equal(canonicalizePathname('/features/./grid'), '/features/grid');
    assert.equal(
      canonicalizePathname('/features/foo%2Fbar'),
      '/features/foo%2Fbar',
    );

    assert.equal(canonicalizePathname(''), '');
    assert.equal(canonicalizePathname('stats'), '');
    assert.equal(canonicalizePathname('/stats?q=1'), '');
    assert.equal(canonicalizePathname('/stats#top'), '');
  });

  it('matches every declared route in APP_ROUTES', () => {
    const cases = [
      {pathname: '/', id: 'overview', params: {}},
      {
        pathname: '/features/anchor-positioning',
        id: 'feature',
        params: {featureId: 'anchor-positioning'},
      },
      {pathname: '/stats', id: 'stats', params: {}},
      {
        pathname: '/settings/notification-channels',
        id: 'notificationChannels',
        params: {},
      },
      {
        pathname: '/settings/subscriptions',
        id: 'subscriptions',
        params: {},
      },
      {
        pathname: '/settings/code-subscriptions',
        id: 'codeSubscriptions',
        params: {},
      },
      {
        pathname: '/errors-410/feature-gone-split',
        id: 'featureGoneSplit',
        params: {},
      },
    ] satisfies readonly {
      pathname: string;
      id: AppRouteId;
      params: RouteParams;
    }[];

    assert.equal(cases.length, APP_ROUTES.length);

    for (const tc of cases) {
      const matched = matchRoute(tc.pathname);
      assert.equal(matched.matched, true, `Expected match for ${tc.pathname}`);
      assert.equal(matched.id, tc.id);
      assert.deepEqual(matched.params, tc.params);
    }
  });

  it('returns NOT_FOUND_ROUTE_ID for unknown, trailing-slash, wrong-case, and empty-param paths', () => {
    const unknownPaths = [
      '',
      'stats',
      '/bad_url',
      '/stats/',
      '/STATS',
      '/stats?q=1',
      '/stats#section',
      '/features',
      '/features/',
      '/features/grid/',
      '/features/grid/extra',
      '/public/junk',
      '/errors-404/feature-not-found',
    ];

    for (const pathname of unknownPaths) {
      const matched = matchRoute(pathname);
      assert.equal(matched.matched, false, `Expected 404 for ${pathname}`);
      assert.equal(matched.id, NOT_FOUND_ROUTE_ID);
      assert.deepEqual(matched.params, {});
    }
  });

  it('decodes percent-encoded params and preserves malformed sequences across both matchers', () => {
    const nativeMatchers = createRouteMatchers(APP_ROUTES);
    const fallbackMatchers = createRouteMatchers(APP_ROUTES, {
      useUrlPattern: false,
    });

    const paramCases = [
      {pathname: '/features/css%20grid', expectedId: 'css grid'},
      {pathname: '/features/foo%2Fbar', expectedId: 'foo/bar'},
      {pathname: '/features/%E0%A4%A', expectedId: '%E0%A4%A'},
      {pathname: '/features/100%', expectedId: '100%'},
    ];

    for (const tc of paramCases) {
      const nativeResult = matchRoute(tc.pathname, nativeMatchers);
      const fallbackResult = matchRoute(tc.pathname, fallbackMatchers);
      assert.equal(nativeResult.matched, true);
      assert.equal(nativeResult.id, 'feature');
      assert.equal(nativeResult.params['featureId'], tc.expectedId);
      assert.deepEqual(fallbackResult, nativeResult);
    }
  });

  it('matches identically between native URLPattern and segment-matcher fallback', () => {
    assert.equal(
      typeof URLPattern,
      'function',
      'Expected native URLPattern to be available in the Node test runtime',
    );
    const nativeMatchers = createRouteMatchers(APP_ROUTES);
    const fallbackMatchers = createRouteMatchers(APP_ROUTES, {
      useUrlPattern: false,
    });

    const testPaths = [
      '/',
      '//',
      '',
      'stats',
      '//stats',
      '/stats',
      '/stats/',
      '/STATS',
      '/stats?q=1',
      '/features',
      '/features/',
      '/features/grid',
      '/features//grid',
      '/features/old/../grid',
      '/features/grid/',
      '/features/grid/extra',
      '/features/css%20grid',
      '/features/%E0%A4%A',
      '/settings/notification-channels',
      '/settings/subscriptions',
      '/settings/code-subscriptions',
      '/errors-410/feature-gone-split',
      '/unknown',
    ];

    for (const pathname of testPaths) {
      const nativeResult = matchRoute(pathname, nativeMatchers);
      const fallbackResult = matchRoute(pathname, fallbackMatchers);
      assert.deepEqual(
        fallbackResult,
        nativeResult,
        `Mismatch for ${pathname}`,
      );
    }
  });

  it('rejects invalid parameter segments consistently across native URLPattern and fallback', () => {
    const invalidPatterns = ['/:', '/:123', '/features/:/details'];
    for (const path of invalidPatterns) {
      assert.throws(
        () => createRouteMatchers([{id: 'overview', path}]),
        TypeError,
        `Expected native URLPattern to reject "${path}"`,
      );
      assert.throws(
        () =>
          createRouteMatchers([{id: 'overview', path}], {useUrlPattern: false}),
        TypeError,
        `Expected fallback matcher to reject "${path}"`,
      );
    }
  });

  it('matches identically across 2,000 seeded fuzzed pathnames without throwing and keeps canonicalization idempotent', () => {
    assert.equal(
      typeof URLPattern,
      'function',
      'Expected native URLPattern to be available in the Node test runtime',
    );
    const nativeMatchers = createRouteMatchers(APP_ROUTES);
    const fallbackMatchers = createRouteMatchers(APP_ROUTES, {
      useUrlPattern: false,
    });

    // Deterministic Mulberry32 PRNG so failures are reproducible in CI.
    let seed = 0x5eed1234;
    function nextRandom(): number {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    function pick<T>(items: readonly T[]): T {
      return items[Math.floor(nextRandom() * items.length)];
    }

    const prefixes = ['', '/', '//', '///', 'stats', '/..', '/.'];
    const paramPayloads = [
      'grid',
      'anchor-positioning',
      'css%20grid',
      'foo%2Fbar',
      'foo%2fbar',
      '%E0%A4%A',
      '100%',
      '%',
      ':featureId',
      'a+b',
      'a*b',
      '(group)',
      '[a-z]',
      'caf%C3%A9',
      'über',
    ];
    const segments = [
      '',
      '.',
      '..',
      'features',
      'FEATURES',
      'stats',
      'STATS',
      'settings',
      'notification-channels',
      'subscriptions',
      'code-subscriptions',
      'errors-410',
      'feature-gone-split',
      ...paramPayloads,
      '%2e',
      '%2e%2e',
      'a\\b',
    ];
    const suffixes = ['', '/', '//', '?q=1', '#top', '?q=1#top'];

    function generateRouteBiasedPath(): string {
      const route = pick(APP_ROUTES);
      const renderedParts = route.path
        .split('/')
        .filter(part => part.length > 0)
        .map(part => (part.startsWith(':') ? pick(paramPayloads) : part));

      // Apply realistic canonicalization and near-miss mutations while keeping
      // a healthy proportion of valid matches for every declared route.
      const mutationRoll = nextRandom();
      if (mutationRoll < 0.45) {
        const separator = nextRandom() < 0.35 ? '//' : '/';
        const leading = nextRandom() < 0.3 ? '//' : '/';
        if (renderedParts.length === 0) {
          return leading;
        }
        return `${leading}${renderedParts.join(separator)}`;
      }
      if (mutationRoll < 0.65 && renderedParts.length > 0) {
        // Insert reducible dot-segments so canonicalizePathname resolves back
        // to the valid route.
        return `/./${renderedParts[0]}/../${renderedParts.join('/')}`;
      }
      if (mutationRoll < 0.8 && renderedParts.length > 0) {
        // Case mutation (should 404 on literal segments, still match on :param).
        const mutated = renderedParts.map((part, idx) =>
          idx === 0 ? part.toUpperCase() : part,
        );
        return `/${mutated.join('/')}`;
      }
      // Trailing slash, extra segment, or invalid query/hash suffix.
      const base =
        renderedParts.length === 0 ? '/' : `/${renderedParts.join('/')}`;
      return `${base}${pick(suffixes)}`;
    }

    const routeMatchCounts = new Map<PageRouteId, number>();
    const fuzzCount = 2000;
    for (let i = 0; i < fuzzCount; i++) {
      let rawPath: string;
      if (i < fuzzCount / 2) {
        rawPath = generateRouteBiasedPath();
      } else {
        const partCount = Math.floor(nextRandom() * 5);
        const parts: string[] = [];
        for (let j = 0; j < partCount; j++) {
          parts.push(pick(segments));
        }
        const separator = nextRandom() < 0.2 ? '//' : '/';
        rawPath = `${pick(prefixes)}${parts.join(separator)}${pick(suffixes)}`;
      }

      const canonical = canonicalizePathname(rawPath);
      if (canonical !== '') {
        assert.equal(
          canonicalizePathname(canonical),
          canonical,
          `canonicalizePathname must be idempotent for ${JSON.stringify(rawPath)}`,
        );
      }

      const nativeResult = matchRoute(rawPath, nativeMatchers);
      const fallbackResult = matchRoute(rawPath, fallbackMatchers);
      assert.deepEqual(
        fallbackResult,
        nativeResult,
        `Matcher mismatch for fuzzed input ${JSON.stringify(rawPath)}`,
      );
      routeMatchCounts.set(
        nativeResult.id,
        (routeMatchCounts.get(nativeResult.id) ?? 0) + 1,
      );
    }

    // Ensure every declared route and 404 is meaningfully exercised by the fuzz corpus.
    const expectedIds: readonly PageRouteId[] = [
      ...APP_ROUTES.map(route => route.id),
      NOT_FOUND_ROUTE_ID,
    ];
    for (const id of expectedIds) {
      const count = routeMatchCounts.get(id) ?? 0;
      assert.ok(
        count >= 25,
        `Expected fuzz corpus to match route "${id}" at least 25 times, got ${count}`,
      );
    }
  });
});
