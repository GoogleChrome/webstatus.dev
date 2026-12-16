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
  NOT_FOUND_COMPONENT,
  canonicalizePathname,
  createRouteMatchers,
  matchRoute,
  matchRouteSegments,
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
      {pathname: '/', component: 'webstatus-overview-page', params: {}},
      {
        pathname: '/features/anchor-positioning',
        component: 'webstatus-feature-page',
        params: {featureId: 'anchor-positioning'},
      },
      {pathname: '/stats', component: 'webstatus-stats-page', params: {}},
      {
        pathname: '/settings/notification-channels',
        component: 'webstatus-notification-channels-page',
        params: {},
      },
      {
        pathname: '/settings/subscriptions',
        component: 'webstatus-subscriptions-page',
        params: {},
      },
      {
        pathname: '/settings/code-subscriptions',
        component: 'webstatus-code-subscriptions-page',
        params: {},
      },
      {
        pathname: '/errors-410/feature-gone-split',
        component: 'webstatus-feature-gone-split-page',
        params: {},
      },
    ];

    assert.equal(cases.length, APP_ROUTES.length);

    for (const tc of cases) {
      const matched = matchRoute(tc.pathname);
      assert.equal(matched.matched, true, `Expected match for ${tc.pathname}`);
      assert.equal(matched.component, tc.component);
      assert.deepEqual(matched.params, tc.params);
    }
  });

  it('returns NOT_FOUND_COMPONENT for unknown, trailing-slash, wrong-case, and empty-param paths', () => {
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
      assert.equal(matched.component, NOT_FOUND_COMPONENT);
      assert.deepEqual(matched.params, {});
    }
  });

  it('decodes percent-encoded params and preserves malformed sequences across both matchers', () => {
    const nativeMatchers = createRouteMatchers(APP_ROUTES);
    const fallbackMatchers = createRouteMatchers(APP_ROUTES, {
      urlPattern: null,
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
      assert.equal(nativeResult.component, 'webstatus-feature-page');
      assert.equal(nativeResult.params['featureId'], tc.expectedId);
      assert.deepEqual(fallbackResult, nativeResult);
    }
  });

  it('matches identically between native URLPattern and {urlPattern: null} fallback', () => {
    const nativeMatchers = createRouteMatchers(APP_ROUTES);
    const fallbackMatchers = createRouteMatchers(APP_ROUTES, {
      urlPattern: null,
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

  it('treats bare colon segments as literals rather than empty-key params in matchRouteSegments', () => {
    assert.equal(matchRouteSegments('/:', '/anything'), null);
    assert.deepEqual(matchRouteSegments('/:', '/:'), {});
  });
});
