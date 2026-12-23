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
import sinon from 'sinon';

import {APIClient} from '../../api/client.js';
import {apiClientContext} from '../../contexts/api-client-context.js';
import {type AppSettings} from '../../contexts/settings-context.js';
import {type WebstatusCodeSubscriptionsPage} from '../webstatus-code-subscriptions-page.js';
import {type FeaturePage} from '../webstatus-feature-page.js';
import {type WebstatusFeatureGoneSplitPage} from '../webstatus-feature-gone-split-page.js';
import {type ManageSubscriptionsDialog} from '../webstatus-manage-subscriptions-dialog.js';
import {type WebstatusNotFoundErrorPage} from '../webstatus-notfound-error-page.js';
import {type WebstatusNotificationChannelsPage} from '../webstatus-notification-channels-page.js';
import {type WebstatusNotificationRssChannels} from '../webstatus-notification-rss-channels.js';
import {type WebstatusNotificationWebhookChannels} from '../webstatus-notification-webhook-channels.js';
import {type WebstatusOverviewContent} from '../webstatus-overview-content.js';
import {type OverviewPage} from '../webstatus-overview-page.js';
import {type WebstatusStatsGlobalFeatureCountChartPanel} from '../webstatus-stats-global-feature-count-chart-panel.js';
import {type StatsPage} from '../webstatus-stats-page.js';
import {type SubscriptionsPage} from '../webstatus-subscriptions-page.js';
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

const testSettingsWithoutFirebase: AppSettings = {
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

async function waitForRenderedPage<T extends Element>(
  app: WebstatusApp,
  selector: string,
): Promise<T> {
  await waitUntil(
    () => app.shadowRoot?.querySelector<T>(selector) !== null,
    `Timed out waiting for ${selector} inside webstatus-app`,
  );
  const found = app.shadowRoot?.querySelector<T>(selector);
  if (!found) {
    throw new Error(`Expected ${selector} inside webstatus-app`);
  }
  return found;
}

describe('webstatus-app', () => {
  let originalUrl: string;

  beforeEach(() => {
    originalUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    sinon.stub(APIClient.prototype, 'getFeatures').resolves({
      metadata: {total: 0},
      data: [],
    });
    sinon.stub(APIClient.prototype, 'getFeature').resolves({
      feature_id: 'grid',
      name: 'Grid',
    });
    sinon.stub(APIClient.prototype, 'getFeatureMetadata').resolves({});
    sinon.stub(APIClient.prototype, 'getGlobalSavedSearches').resolves({
      metadata: {},
      data: [],
    });
    sinon.stub(APIClient.prototype, 'getAllUserSavedSearches').resolves([]);
    sinon.stub(APIClient.prototype, 'getFeatureCountsForBrowser').resolves([]);
    sinon
      .stub(APIClient.prototype, 'listAggregatedBaselineStatusCounts')
      .resolves([]);
    sinon
      .stub(APIClient.prototype, 'getMissingOneImplementationCountsForBrowser')
      .resolves([]);
  });

  afterEach(() => {
    window.history.replaceState(null, '', originalUrl);
    sinon.restore();
  });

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

  it('reuses the active page instance when only query params change', async () => {
    window.history.replaceState(null, '', '/?q=baseline');
    const component = await fixture<WebstatusApp>(
      html`<webstatus-app
        .settings=${testSettingsWithoutFirebase}
      ></webstatus-app>`,
    );

    const overviewPage = await waitForRenderedPage<OverviewPage>(
      component,
      'webstatus-overview-page',
    );
    expect(overviewPage.location.search).to.equal('?q=baseline');
    await waitUntil(
      () => overviewPage.apiClient instanceof APIClient,
      'Expected ContextRoot to deliver APIClient to overview page',
    );

    window.history.replaceState(null, '', '/?q=css');
    window.dispatchEvent(new PopStateEvent('popstate'));
    const sameOverviewPage = await waitForRenderedPage<OverviewPage>(
      component,
      'webstatus-overview-page',
    );
    expect(sameOverviewPage === overviewPage).to.be.true;
    expect(sameOverviewPage.location.search).to.equal('?q=css');
  });

  it('swaps page components and remounts when navigating across feature IDs or unknown routes', async () => {
    window.history.replaceState(null, '', '/features/grid');
    const component = await fixture<WebstatusApp>(
      html`<webstatus-app
        .settings=${testSettingsWithoutFirebase}
      ></webstatus-app>`,
    );

    const featurePage = await waitForRenderedPage<FeaturePage>(
      component,
      'webstatus-feature-page',
    );
    expect(featurePage.location.params['featureId']).to.equal('grid');
    await waitUntil(
      () => featurePage.apiClient instanceof APIClient,
      'Expected ContextRoot to deliver APIClient to feature page',
    );

    window.history.replaceState(null, '', '/features/subgrid');
    window.dispatchEvent(new PopStateEvent('popstate'));
    const nextFeaturePage = await waitForRenderedPage<FeaturePage>(
      component,
      'webstatus-feature-page',
    );
    expect(nextFeaturePage !== featurePage).to.be.true;
    expect(nextFeaturePage.location.params['featureId']).to.equal('subgrid');

    window.history.replaceState(null, '', '/nonexistent-route?q=grid');
    window.dispatchEvent(new PopStateEvent('popstate'));
    const notFoundPage = await waitForRenderedPage<WebstatusNotFoundErrorPage>(
      component,
      'webstatus-notfound-error-page',
    );
    expect(notFoundPage.location.search).to.equal('?q=grid');
    await waitUntil(
      () => notFoundPage.apiClient instanceof APIClient,
      'Expected ContextRoot to deliver APIClient to not-found page',
    );
  });

  it('delivers location and APIClient via ContextRoot to every migrated routed page and nested consumer', async () => {
    window.history.replaceState(null, '', '/');
    const component = await fixture<WebstatusApp>(
      html`<webstatus-app
        .settings=${testSettingsWithoutFirebase}
      ></webstatus-app>`,
    );

    const overviewPage = await waitForRenderedPage<OverviewPage>(
      component,
      'webstatus-overview-page',
    );
    await overviewPage.updateComplete;
    const overviewContent =
      overviewPage.shadowRoot?.querySelector<WebstatusOverviewContent>(
        'webstatus-overview-content',
      );
    expect(overviewContent).to.exist;
    await waitUntil(
      () => overviewContent?.apiClient instanceof APIClient,
      'Expected ContextRoot to deliver APIClient to webstatus-overview-content',
    );

    window.history.replaceState(
      null,
      '',
      '/stats?startDate=2024-01-01&endDate=2024-06-01',
    );
    window.dispatchEvent(new PopStateEvent('popstate'));
    const statsPage = await waitForRenderedPage<StatsPage>(
      component,
      'webstatus-stats-page',
    );
    expect(statsPage.location.search).to.equal(
      '?startDate=2024-01-01&endDate=2024-06-01',
    );
    await statsPage.updateComplete;
    const chartPanel =
      statsPage.shadowRoot?.querySelector<WebstatusStatsGlobalFeatureCountChartPanel>(
        'webstatus-stats-global-feature-chart-panel',
      );
    expect(chartPanel).to.exist;
    await waitUntil(
      () => chartPanel?.apiClient instanceof APIClient,
      'Expected ContextRoot to deliver APIClient to webstatus-line-chart-panel',
    );

    window.history.replaceState(null, '', '/settings/subscriptions');
    window.dispatchEvent(new PopStateEvent('popstate'));
    const subscriptionsPage = await waitForRenderedPage<SubscriptionsPage>(
      component,
      'webstatus-subscriptions-page',
    );
    await waitUntil(
      () => subscriptionsPage.apiClient instanceof APIClient,
      'Expected ContextRoot to deliver APIClient to webstatus-subscriptions-page',
    );

    window.history.replaceState(null, '', '/settings/code-subscriptions');
    window.dispatchEvent(new PopStateEvent('popstate'));
    const codeSubscriptionsPage =
      await waitForRenderedPage<WebstatusCodeSubscriptionsPage>(
        component,
        'webstatus-code-subscriptions-page',
      );
    await waitUntil(
      () => codeSubscriptionsPage.apiClient instanceof APIClient,
      'Expected ContextRoot to deliver APIClient to webstatus-code-subscriptions-page',
    );

    window.history.replaceState(null, '', '/settings/notification-channels');
    window.dispatchEvent(new PopStateEvent('popstate'));
    const channelsPage =
      await waitForRenderedPage<WebstatusNotificationChannelsPage>(
        component,
        'webstatus-notification-channels-page',
      );
    await waitUntil(
      () => channelsPage.apiClient instanceof APIClient,
      'Expected ContextRoot to deliver APIClient to webstatus-notification-channels-page',
    );

    window.history.replaceState(
      null,
      '',
      '/errors-410/feature-gone-split?new_features=grid',
    );
    window.dispatchEvent(new PopStateEvent('popstate'));
    const goneSplitPage =
      await waitForRenderedPage<WebstatusFeatureGoneSplitPage>(
        component,
        'webstatus-feature-gone-split-page',
      );
    expect(goneSplitPage.location.search).to.equal('?new_features=grid');
    await waitUntil(
      () => goneSplitPage.apiClient instanceof APIClient,
      'Expected ContextRoot to deliver APIClient to webstatus-feature-gone-split-page',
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
