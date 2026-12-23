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

import {fixture, html, assert, expect, waitUntil} from '@open-wc/testing';
import {LitElement} from 'lit';
import {customElement, property} from 'lit/decorators.js';
import {provide} from '@lit/context';
import sinon from 'sinon';
import type {components as backend} from 'webstatus.dev-backend';
import {APIClient} from '../../api/client.js';
import {apiClientContext} from '../../contexts/api-client-context.js';
import {SubscribeButton} from '../webstatus-subscribe-button.js';
import {
  UserContext,
  firebaseUserContext,
} from '../../contexts/firebase-user-context.js';
import {
  ManageSubscriptionsDialog,
  SubscriptionDeleteErrorEvent,
  SubscriptionSaveErrorEvent,
} from '../webstatus-manage-subscriptions-dialog.js';

import '../webstatus-subscribe-button.js';

@customElement('test-subscribe-button-context-host')
class TestSubscribeButtonContextHost extends LitElement {
  @provide({context: apiClientContext})
  @property({attribute: false})
  apiClient!: APIClient;

  @provide({context: firebaseUserContext})
  @property({attribute: false})
  userContext?: UserContext | null;

  override render() {
    return html`<slot></slot>`;
  }
}

describe('webstatus-subscribe-button', () => {
  const mockUserContext: UserContext = {
    user: {
      getIdToken: sinon.stub().resolves('test-token'),
    },
    loading: false,
  } as unknown as UserContext;

  it('renders button when user is logged in and savedSearchId is provided', async () => {
    const el = await fixture<SubscribeButton>(html`
      <webstatus-subscribe-button
        .userContext=${mockUserContext}
        .savedSearchId=${'test-id'}
      ></webstatus-subscribe-button>
    `);
    expect(el.shadowRoot?.querySelector('sl-button')).to.exist;
  });

  it('does not render button when user is not logged in', async () => {
    const el = await fixture<SubscribeButton>(html`
      <webstatus-subscribe-button
        .userContext=${null}
        .savedSearchId=${'test-id'}
      ></webstatus-subscribe-button>
    `);
    expect(el.shadowRoot?.querySelector('sl-button')).to.not.exist;
  });

  it('does not render button when savedSearchId is not provided', async () => {
    const el = await fixture<SubscribeButton>(html`
      <webstatus-subscribe-button
        .userContext=${mockUserContext}
        .savedSearchId=${''}
      ></webstatus-subscribe-button>
    `);
    expect(el.shadowRoot?.querySelector('sl-button')).to.not.exist;
  });

  it('opens dialog on button click', async () => {
    const el = await fixture<SubscribeButton>(html`
      <webstatus-subscribe-button
        .userContext=${mockUserContext}
        .savedSearchId=${'test-id'}
      ></webstatus-subscribe-button>
    `);
    const button = el.shadowRoot?.querySelector('sl-button');
    const dialog = el.shadowRoot?.querySelector<ManageSubscriptionsDialog>(
      'webstatus-manage-subscriptions-dialog',
    );
    expect(dialog).to.exist;
    expect(dialog?.open).to.be.false;
    button?.click();
    await el.updateComplete;
    expect(dialog?.open).to.be.true;
  });

  it('opens dialog automatically when autoOpen is true and user is logged in', async () => {
    const el = await fixture<SubscribeButton>(html`
      <webstatus-subscribe-button
        .userContext=${mockUserContext}
        .savedSearchId=${'test-id'}
        .autoOpen=${true}
      ></webstatus-subscribe-button>
    `);
    const dialog = el.shadowRoot?.querySelector<ManageSubscriptionsDialog>(
      'webstatus-manage-subscriptions-dialog',
    );
    expect(dialog).to.exist;
    expect(dialog?.open).to.be.true;
  });

  it('calls toaster on successful save', async () => {
    const toasterSpy = sinon.spy();
    const el = await fixture<SubscribeButton>(html`
      <webstatus-subscribe-button
        .userContext=${mockUserContext}
        .savedSearchId=${'test-id'}
        .toaster=${toasterSpy}
      ></webstatus-subscribe-button>
    `);
    const dialog = el.shadowRoot?.querySelector(
      'webstatus-manage-subscriptions-dialog',
    );
    expect(dialog).to.exist;
    dialog?.dispatchEvent(new CustomEvent('subscription-save-success'));
    assert.isTrue(toasterSpy.calledWith('Subscription saved!', 'success'));
  });

  it('calls toaster on successful delete', async () => {
    const toasterSpy = sinon.spy();
    const el = await fixture<SubscribeButton>(html`
      <webstatus-subscribe-button
        .userContext=${mockUserContext}
        .savedSearchId=${'test-id'}
        .toaster=${toasterSpy}
      ></webstatus-subscribe-button>
    `);
    const dialog = el.shadowRoot?.querySelector(
      'webstatus-manage-subscriptions-dialog',
    );
    dialog?.dispatchEvent(new CustomEvent('subscription-delete-success'));
    assert.isTrue(toasterSpy.calledWith('Subscription deleted!', 'success'));
  });

  it('calls toaster on save error', async () => {
    const toasterSpy = sinon.spy();
    const el = await fixture<SubscribeButton>(html`
      <webstatus-subscribe-button
        .userContext=${mockUserContext}
        .savedSearchId=${'test-id'}
        .toaster=${toasterSpy}
      ></webstatus-subscribe-button>
    `);
    const dialog = el.shadowRoot?.querySelector(
      'webstatus-manage-subscriptions-dialog',
    );
    const error = new Error('Save failed');
    dialog?.dispatchEvent(new SubscriptionSaveErrorEvent(error));
    assert.isTrue(
      toasterSpy.calledWith('Error saving subscription: Save failed', 'danger'),
    );
  });

  it('calls toaster on delete error', async () => {
    const toasterSpy = sinon.spy();
    const el = await fixture<SubscribeButton>(html`
      <webstatus-subscribe-button
        .userContext=${mockUserContext}
        .savedSearchId=${'test-id'}
        .toaster=${toasterSpy}
      ></webstatus-subscribe-button>
    `);
    const dialog = el.shadowRoot?.querySelector(
      'webstatus-manage-subscriptions-dialog',
    );
    const error = new Error('Delete failed');
    dialog?.dispatchEvent(new SubscriptionDeleteErrorEvent(error));
    assert.isTrue(
      toasterSpy.calledWith(
        'Error deleting subscription: Delete failed',
        'danger',
      ),
    );
  });

  it('closes an open subscription dialog when savedSearchId changes', async () => {
    const el = await fixture<SubscribeButton>(html`
      <webstatus-subscribe-button
        .userContext=${mockUserContext}
        .savedSearchId=${'search-1'}
      ></webstatus-subscribe-button>
    `);
    const button = el.shadowRoot?.querySelector('sl-button');
    const dialog = el.shadowRoot?.querySelector<ManageSubscriptionsDialog>(
      'webstatus-manage-subscriptions-dialog',
    );
    expect(dialog).to.exist;

    button?.click();
    await el.updateComplete;
    expect(dialog?.open).to.be.true;

    el.savedSearchId = 'search-2';
    await el.updateComplete;
    const updatedDialog =
      el.shadowRoot?.querySelector<ManageSubscriptionsDialog>(
        'webstatus-manage-subscriptions-dialog',
      );
    expect(updatedDialog).to.exist;
    expect(updatedDialog?.open).to.be.false;
  });

  it('resets stale subscription state when savedSearchId changes so reopening cannot delete the previous search subscription', async () => {
    const mockSearch1: backend['schemas']['SavedSearchResponse'] = {
      id: 'search-1',
      name: 'Search One',
      query: 'baseline_status:newly',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      permissions: {role: 'saved_search_owner'},
      bookmark_status: {status: 'bookmark_active'},
    };
    const mockSearch2: backend['schemas']['SavedSearchResponse'] = {
      id: 'search-2',
      name: 'Search Two',
      query: 'baseline_status:limited',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      permissions: {role: 'saved_search_owner'},
      bookmark_status: {status: 'bookmark_active'},
    };
    const mockChannels: backend['schemas']['NotificationChannelResponse'][] = [
      {
        id: 'channel-1',
        type: 'email',
        name: 'user@example.com',
        config: {type: 'email', address: 'user@example.com'},
        status: 'enabled',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ];
    const mockSearch1Subscription: backend['schemas']['SubscriptionResponse'] =
      {
        id: 'sub-search-1',
        subscribable: {id: 'search-1', name: 'Search One'},
        channel_id: 'channel-1',
        channel_type: 'email',
        frequency: 'weekly',
        triggers: [{value: 'feature_baseline_to_widely'}],
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      };

    const apiClient = sinon.createStubInstance(APIClient);
    apiClient.listNotificationChannels.resolves(mockChannels);
    apiClient.listSubscriptions.resolves([mockSearch1Subscription]);
    apiClient.getSavedSearchByID
      .withArgs('search-1', 'test-token')
      .resolves(mockSearch1);
    apiClient.getSavedSearchByID
      .withArgs('search-2', 'test-token')
      .resolves(mockSearch2);

    const host = await fixture<TestSubscribeButtonContextHost>(html`
      <test-subscribe-button-context-host
        .apiClient=${apiClient}
        .userContext=${mockUserContext}
      >
        <webstatus-subscribe-button
          .savedSearchId=${'search-1'}
        ></webstatus-subscribe-button>
      </test-subscribe-button-context-host>
    `);
    const el = host.querySelector<SubscribeButton>(
      'webstatus-subscribe-button',
    );
    if (!el) {
      throw new Error('Subscribe button not found');
    }
    await el.updateComplete;

    const button = el.shadowRoot?.querySelector<HTMLElement>('sl-button');
    const dialog1 = el.shadowRoot?.querySelector<ManageSubscriptionsDialog>(
      'webstatus-manage-subscriptions-dialog',
    );
    if (!button || !dialog1) {
      throw new Error('Button or dialog not found');
    }

    // Open subscribe dialog on search-1 and select the subscribed channel.
    button.click();
    await el.updateComplete;
    await waitUntil(
      () => dialog1.shadowRoot?.querySelector('.channel-item') !== null,
      'Timed out waiting for search-1 channels to load',
    );

    const channelItem =
      dialog1.shadowRoot?.querySelector<HTMLElement>('.channel-item');
    channelItem?.click();
    await dialog1.updateComplete;
    expect(dialog1.shadowRoot?.textContent).to.include('Delete Subscription');

    // Switch to search-2 (e.g. Back navigation): dialog closes and resets.
    el.savedSearchId = 'search-2';
    await el.updateComplete;

    const dialog2 = el.shadowRoot?.querySelector<ManageSubscriptionsDialog>(
      'webstatus-manage-subscriptions-dialog',
    );
    if (!dialog2) {
      throw new Error('Dialog for search-2 not found');
    }
    expect(
      dialog2 === dialog1,
      'expected savedSearchId change to mount a fresh ManageSubscriptionsDialog',
    ).to.be.false;
    expect(dialog2.open).to.be.false;

    // Reopen subscribe dialog on search-2: must not retain search-1 selection or
    // expose search-1's Delete Subscription action.
    button.click();
    await el.updateComplete;
    await waitUntil(
      () => dialog2.shadowRoot?.textContent?.includes('Search Two') ?? false,
      'Timed out waiting for search-2 subscription dialog to load',
    );
    expect(dialog2.shadowRoot?.querySelector('.channel-item.selected')).to.be
      .null;
    expect(dialog2.shadowRoot?.textContent).to.not.include(
      'Delete Subscription',
    );
    expect(dialog2.shadowRoot?.textContent).to.include(
      'Please select a notification channel',
    );
  });
});
