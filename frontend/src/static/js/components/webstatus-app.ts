/**
 * Copyright 2023 Google LLC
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

import {
  type CSSResultGroup,
  LitElement,
  type TemplateResult,
  css,
  html,
  nothing,
} from 'lit';
import {customElement, property, query, state} from 'lit/decorators.js';
import {keyed} from 'lit/directives/keyed.js';

import {type AppSettings} from '../../../common/app-settings.js';
import {type PageComponent} from '../../../common/routes.js';
import {SHARED_STYLES} from '../css/shared-css.js';
import {AppRouterController} from '../utils/app-router.js';
import './webstatus-code-subscriptions-page.js';
import './webstatus-feature-gone-split-page.js';
import './webstatus-feature-page.js';
import './webstatus-header.js';
import './webstatus-notfound-error-page.js';
import './webstatus-notification-channels-page.js';
import './webstatus-overview-page.js';
import './webstatus-page.js';
import './webstatus-services-container.js';
import './webstatus-stats-page.js';
import './webstatus-subscriptions-page.js';

function assertUnreachable(value: never): never {
  throw new Error(`Unhandled route component: ${String(value)}`);
}

@customElement('webstatus-app')
export class WebstatusApp extends LitElement {
  private readonly router = new AppRouterController(this);

  @query('webstatus-services-container')
  private servicesContainer?: LitElement;

  @state()
  private servicesReady = false;

  @property({type: Object})
  settings!: AppSettings;

  static get styles(): CSSResultGroup {
    return [
      SHARED_STYLES,
      css`
        body {
          height: 100%;
          position: relative;
        }
        /* We have to specify the vbox style of the :host manually,
           because the vbox class is not available in index.html.
           Consequently, we have to specify the vbox item style of
           webstatus-services-container manually for the same reason. */
        :host {
          display: flex;
          flex-direction: column;
        }
        webstatus-services-container {
          flex-grow: 1;
        }
      `,
    ];
  }

  override async firstUpdated(): Promise<void> {
    // Wait for <webstatus-services-container> and its nested service providers
    // (such as <webstatus-api-client-service>) to finish their initial update
    // before mounting page components that use single-shot @consume decorators.
    try {
      if (this.servicesContainer) {
        const [containerResult] = await Promise.allSettled([
          this.servicesContainer.updateComplete,
        ]);
        if (containerResult.status === 'fulfilled') {
          const serviceElements = Array.from(
            this.servicesContainer.shadowRoot?.querySelectorAll('*') ?? [],
          );
          await Promise.allSettled(
            serviceElements.map(el =>
              el instanceof LitElement ? el.updateComplete : undefined,
            ),
          );
        }
      }
    } finally {
      this.servicesReady = true;
    }
  }

  private renderPageComponent(component: PageComponent): TemplateResult {
    const location = this.router.location;
    switch (component) {
      case 'webstatus-overview-page':
        return html`<webstatus-overview-page
          .location=${location}
        ></webstatus-overview-page>`;
      case 'webstatus-feature-page':
        return html`<webstatus-feature-page
          .location=${location}
        ></webstatus-feature-page>`;
      case 'webstatus-stats-page':
        return html`<webstatus-stats-page
          .location=${location}
        ></webstatus-stats-page>`;
      case 'webstatus-notification-channels-page':
        return html`<webstatus-notification-channels-page></webstatus-notification-channels-page>`;
      case 'webstatus-subscriptions-page':
        return html`<webstatus-subscriptions-page></webstatus-subscriptions-page>`;
      case 'webstatus-code-subscriptions-page':
        return html`<webstatus-code-subscriptions-page></webstatus-code-subscriptions-page>`;
      case 'webstatus-feature-gone-split-page':
        return html`<webstatus-feature-gone-split-page
          .location=${location}
        ></webstatus-feature-gone-split-page>`;
      case 'webstatus-notfound-error-page':
        return html`<webstatus-notfound-error-page
          .location=${location}
        ></webstatus-notfound-error-page>`;
      default:
        return assertUnreachable(component);
    }
  }

  protected render(): TemplateResult {
    const pageContent = this.servicesReady
      ? keyed(
          this.router.location.pathname,
          this.renderPageComponent(this.router.component),
        )
      : nothing;

    return html`
      <webstatus-services-container class="vbox" .settings="${this.settings}">
        <webstatus-header></webstatus-header>
        <webstatus-page class="halign-stretch valign-stretch">
          ${pageContent}
        </webstatus-page>
      </webstatus-services-container>
    `;
  }
}
