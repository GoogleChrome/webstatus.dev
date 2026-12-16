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

import {assert, expect, fixture, html} from '@open-wc/testing';
import sinon from 'sinon';

import {APIClient} from '../../api/client.js';
import {type AppSettings} from '../../contexts/settings-context.js';
import {WebstatusFirebaseAuthService} from '../../services/webstatus-firebase-auth-service.js';
import {type FeaturePage} from '../webstatus-feature-page.js';
import {type OverviewPage} from '../webstatus-overview-page.js';
import {type WebstatusApp} from '../webstatus-app.js';
import '../webstatus-app.js';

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
  for (let i = 0; i < 10; i++) {
    await app.updateComplete;
    const found = app.shadowRoot?.querySelector<T>(selector);
    if (found) {
      return found;
    }
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  throw new Error(`Timed out waiting for ${selector} inside webstatus-app`);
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

  it('renders the matched page component with APIClient context and updates on popstate', async () => {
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
    expect(overviewPage.apiClient).to.be.instanceOf(APIClient);

    // Updating query string on the same route reuses the page instance.
    window.history.replaceState(null, '', '/?q=css');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await component.updateComplete;
    const sameOverviewPage = component.shadowRoot!.querySelector<OverviewPage>(
      'webstatus-overview-page',
    )!;
    expect(sameOverviewPage).to.equal(overviewPage);
    expect(sameOverviewPage.location.search).to.equal('?q=css');

    // Navigating to a feature route swaps to webstatus-feature-page with params.
    window.history.replaceState(null, '', '/features/grid');
    window.dispatchEvent(new PopStateEvent('popstate'));
    const featurePage = await waitForRenderedPage<FeaturePage>(
      component,
      'webstatus-feature-page',
    );
    expect(featurePage.location.params['featureId']).to.equal('grid');
    expect(featurePage.apiClient).to.be.instanceOf(APIClient);

    // Navigating to another feature ID remounts webstatus-feature-page cleanly.
    window.history.replaceState(null, '', '/features/subgrid');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await component.updateComplete;
    const nextFeaturePage = component.shadowRoot!.querySelector<FeaturePage>(
      'webstatus-feature-page',
    )!;
    expect(nextFeaturePage).to.not.equal(featurePage);
    expect(nextFeaturePage.location.params['featureId']).to.equal('subgrid');

    // Unknown paths render the 404 page component.
    window.history.replaceState(null, '', '/nonexistent-route');
    window.dispatchEvent(new PopStateEvent('popstate'));
    const notFoundPage = await waitForRenderedPage(
      component,
      'webstatus-notfound-error-page',
    );
    expect(notFoundPage).to.exist;
  });

  it('still renders the matched page component if a nested service update rejects', async () => {
    window.history.replaceState(null, '', '/');
    sinon
      .stub(WebstatusFirebaseAuthService.prototype, 'updateComplete')
      .get(() => Promise.reject(new Error('auth service init failed')));

    const component = await fixture<WebstatusApp>(
      html`<webstatus-app
        .settings=${testSettingsWithoutFirebase}
      ></webstatus-app>`,
    );

    const overviewPage = await waitForRenderedPage<OverviewPage>(
      component,
      'webstatus-overview-page',
    );
    expect(overviewPage).to.exist;
    expect(overviewPage.apiClient).to.be.instanceOf(APIClient);
  });
});
