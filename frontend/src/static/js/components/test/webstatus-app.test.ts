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

import {ContextRoot, provide} from '@lit/context';
import {assert, expect, fixture, html, waitUntil} from '@open-wc/testing';
import {LitElement, type TemplateResult} from 'lit';
import {customElement, state} from 'lit/decorators.js';

import {APIClient} from '../../api/client.js';
import {apiClientContext} from '../../contexts/api-client-context.js';
import {type AppSettings} from '../../contexts/settings-context.js';
import {type ManageSubscriptionsDialog} from '../webstatus-manage-subscriptions-dialog.js';
import {type WebstatusNotificationRssChannels} from '../webstatus-notification-rss-channels.js';
import {type WebstatusNotificationWebhookChannels} from '../webstatus-notification-webhook-channels.js';
import {type WebstatusApp} from '../webstatus-app.js';
import '../webstatus-app.js';
import '../webstatus-manage-subscriptions-dialog.js';
import '../webstatus-notification-rss-channels.js';
import '../webstatus-notification-webhook-channels.js';

@customElement('test-delayed-api-provider')
class TestDelayedApiProvider extends LitElement {
  private readonly contextRoot = new ContextRoot();

  @provide({context: apiClientContext})
  @state()
  apiClient!: APIClient;

  override connectedCallback(): void {
    this.contextRoot.attach(this);
    super.connectedCallback();
  }

  override disconnectedCallback(): void {
    this.contextRoot.detach(this);
    super.disconnectedCallback();
  }

  protected override render(): TemplateResult {
    return html`<slot></slot>`;
  }
}

describe('webstatus-app', () => {
  it('can be added to the page with the settings', async () => {
    const settings: AppSettings = {
      apiUrl: 'http://localhost',
      firebase: {
        app: {
          apiKey: 'testapikey',
          authDomain: 'testauthdomain',
        },
        auth: {
          emulatorURL: 'http://localhost:9099',
          tenantID: 'tenantID',
        },
      },
    };
    const component = await fixture<WebstatusApp>(
      html` <webstatus-app .settings=${settings}></webstatus-app>`,
    );
    assert.exists(component);
    assert.equal(component.settings, settings);
  });

  it('replays apiClientContext via ContextRoot to slotted consumers mounted before services initialize', async () => {
    const settings: AppSettings = {
      apiUrl: 'http://localhost',
      firebase: {
        app: {
          apiKey: '',
          authDomain: '',
        },
        auth: {
          emulatorURL: 'http://localhost:9099',
          tenantID: 'tenantID',
        },
      },
    };
    const component = await fixture<WebstatusApp>(html`
      <webstatus-app .settings=${settings}>
        <webstatus-notification-rss-channels></webstatus-notification-rss-channels>
      </webstatus-app>
    `);
    const rssChannels =
      component.querySelector<WebstatusNotificationRssChannels>(
        'webstatus-notification-rss-channels',
      );
    expect(rssChannels).to.exist;
    await waitUntil(
      () => rssChannels?.apiClient instanceof APIClient,
      'Expected ContextRoot on webstatus-app to deliver APIClient to slotted consumer',
    );
  });

  it('delivers late-arriving APIClient via subscribe:true to nested notification and dialog consumers', async () => {
    const provider = await fixture<TestDelayedApiProvider>(html`
      <test-delayed-api-provider>
        <webstatus-notification-rss-channels></webstatus-notification-rss-channels>
        <webstatus-notification-webhook-channels></webstatus-notification-webhook-channels>
        <webstatus-manage-subscriptions-dialog></webstatus-manage-subscriptions-dialog>
      </test-delayed-api-provider>
    `);

    const rssChannels =
      provider.querySelector<WebstatusNotificationRssChannels>(
        'webstatus-notification-rss-channels',
      );
    const webhookChannels =
      provider.querySelector<WebstatusNotificationWebhookChannels>(
        'webstatus-notification-webhook-channels',
      );
    const manageDialog = provider.querySelector<ManageSubscriptionsDialog>(
      'webstatus-manage-subscriptions-dialog',
    );
    expect(rssChannels).to.exist;
    expect(webhookChannels).to.exist;
    expect(manageDialog).to.exist;
    expect(rssChannels?.apiClient).to.be.undefined;
    expect(webhookChannels?.apiClient).to.be.undefined;
    expect(manageDialog?.apiClient).to.be.undefined;

    const apiClient = new APIClient('http://localhost');
    provider.apiClient = apiClient;
    await provider.updateComplete;

    await waitUntil(
      () =>
        rssChannels?.apiClient === apiClient &&
        webhookChannels?.apiClient === apiClient &&
        manageDialog?.apiClient === apiClient,
      'Expected late-arriving APIClient to be delivered to all subscribed nested consumers',
    );
  });
});
