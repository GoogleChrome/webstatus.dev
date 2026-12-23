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
 * @fileoverview Client-side mapping from semantic `PageRouteId` values to Lit
 * page templates. Kept separate from `<webstatus-app>` so the app shell stays
 * concise while preserving full `lit-analyzer` static template validation.
 */

import {type TemplateResult, html} from 'lit';

import {type PageRouteId, type RouteLocation} from '../../../common/routes.js';
import './webstatus-code-subscriptions-page.js';
import './webstatus-feature-gone-split-page.js';
import './webstatus-feature-page.js';
import './webstatus-notfound-error-page.js';
import './webstatus-notification-channels-page.js';
import './webstatus-overview-page.js';
import './webstatus-stats-page.js';
import './webstatus-subscriptions-page.js';

const PAGE_RENDERERS: Record<
  PageRouteId,
  (location: RouteLocation) => TemplateResult
> = {
  overview: location =>
    html`<webstatus-overview-page
      .location=${location}
    ></webstatus-overview-page>`,
  feature: location =>
    html`<webstatus-feature-page
      .location=${location}
    ></webstatus-feature-page>`,
  stats: location =>
    html`<webstatus-stats-page .location=${location}></webstatus-stats-page>`,
  notificationChannels: () =>
    html`<webstatus-notification-channels-page></webstatus-notification-channels-page>`,
  subscriptions: () =>
    html`<webstatus-subscriptions-page></webstatus-subscriptions-page>`,
  codeSubscriptions: () =>
    html`<webstatus-code-subscriptions-page></webstatus-code-subscriptions-page>`,
  featureGoneSplit: location =>
    html`<webstatus-feature-gone-split-page
      .location=${location}
    ></webstatus-feature-gone-split-page>`,
  notFound: location =>
    html`<webstatus-notfound-error-page
      .location=${location}
    ></webstatus-notfound-error-page>`,
};

/** Renders the Lit page template corresponding to `routeId`. */
export function renderPage(
  routeId: PageRouteId,
  location: RouteLocation,
): TemplateResult {
  return PAGE_RENDERERS[routeId](location);
}
