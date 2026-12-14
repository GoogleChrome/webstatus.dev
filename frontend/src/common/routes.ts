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

/** @fileoverview Shared SPA route manifest for the client and Node server. */

/** Declarative mapping from a URL pathname pattern to a page custom element. */
export interface AppRoute {
  readonly path: string;
  readonly component: string;
}

/** Custom element tag rendered when no route in `APP_ROUTES` matches. */
export const NOT_FOUND_COMPONENT = 'webstatus-notfound-error-page';

/**
 * Single declarative route manifest shared by the client router and the
 * frontend HTTP server. Keep paths limited to literal segments and `:param`
 * placeholders so `URLPattern` (server) and `@vaadin/router` (client) stay
 * syntax-compatible (note: `@vaadin/router` is looser on trailing slashes and
 * case than `URLPattern`).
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
