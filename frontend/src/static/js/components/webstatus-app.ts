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

import {ContextRoot} from '@lit/context';
import {
  type CSSResultGroup,
  LitElement,
  type TemplateResult,
  css,
  html,
} from 'lit';
import {customElement, property} from 'lit/decorators.js';
import {keyed} from 'lit/directives/keyed.js';

import {type AppSettings} from '../../../common/app-settings.js';
import {SHARED_STYLES} from '../css/shared-css.js';
import {AppRouterController} from '../utils/app-router.js';
import {renderPage} from './page-renderers.js';
import './webstatus-header.js';
import './webstatus-page.js';
import './webstatus-services-container.js';

@customElement('webstatus-app')
export class WebstatusApp extends LitElement {
  private readonly contextRoot = new ContextRoot();
  private readonly router = new AppRouterController(this);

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

  override connectedCallback(): void {
    this.contextRoot.attach(this);
    super.connectedCallback();
  }

  override disconnectedCallback(): void {
    this.contextRoot.detach(this);
    super.disconnectedCallback();
  }

  protected override render(): TemplateResult {
    return html`
      <webstatus-services-container class="vbox" .settings="${this.settings}">
        <webstatus-header></webstatus-header>
        <webstatus-page class="halign-stretch valign-stretch">
          ${keyed(
            this.router.location.pathname,
            renderPage(this.router.routeId, this.router.location),
          )}
        </webstatus-page>
      </webstatus-services-container>
    `;
  }
}
