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
  LitElement,
  type TemplateResult,
  CSSResultGroup,
  css,
  html,
  nothing,
  PropertyValueMap,
} from 'lit';
import {TaskStatus} from '@lit/task';
import {customElement, property, query, state} from 'lit/decorators.js';

import './webstatus-overview-data-loader.js';
import './webstatus-overview-filters.js';
import './webstatus-overview-pagination.js';
import './webstatus-subscribe-button.js';
import './webstatus-login-prompt-dialog.js';
import {SHARED_STYLES} from '../css/shared-css.js';
import {TaskTracker} from '../utils/task-tracker.js';
import {ApiError} from '../api/errors.js';
import {
  AppBookmarkInfo,
  savedSearchHelpers,
  SavedSearchScope,
} from '../contexts/app-bookmark-info-context.js';
import {consume} from '@lit/context';
import {
  UserContext,
  firebaseUserContext,
} from '../contexts/firebase-user-context.js';
import {apiClientContext} from '../contexts/api-client-context.js';
import {
  type APIClient,
  type SuccessResponsePageableData,
} from '../api/client.js';

const DEFAULT_GLOBAL_SEARCH_ID = 'all';
import {WebstatusSavedSearchEditor} from './webstatus-saved-search-editor.js';
import {
  formatOverviewPageUrl,
  getEditSavedSearch,
  getOrigin,
  getSubscribeToSavedSearch,
  QueryStringOverrides,
  updatePageUrl,
} from '../utils/urls.js';
import {
  OpenSavedSearchEvent,
  SavedSearchOperationType,
  UserSavedSearch,
} from '../utils/constants.js';

interface SubscribeButtonConfig {
  id: string;
  title: string;
}

@customElement('webstatus-overview-content')
export class WebstatusOverviewContent extends LitElement {
  @property({type: Object})
  taskTracker: TaskTracker<
    SuccessResponsePageableData<'/v1/features'>,
    ApiError
  > = {
    status: TaskStatus.INITIAL, // Initial state
    error: undefined,
    data: undefined,
  };

  @property({type: Object})
  location!: {search: string}; // Set by parent.

  @property({type: Object})
  appBookmarkInfo?: AppBookmarkInfo;

  @property({type: String})
  activeQuery: string = '';

  @property({type: Object})
  savedSearch?: UserSavedSearch;

  @consume({context: apiClientContext})
  @state()
  apiClient?: APIClient;

  @consume({context: firebaseUserContext, subscribe: true})
  @state()
  userContext: UserContext | null | undefined;

  @query('webstatus-saved-search-editor')
  savedSearchEditor!: WebstatusSavedSearchEditor;

  get subscribeButtonConfig(): SubscribeButtonConfig | null {
    const savedSearch = savedSearchHelpers.getCurrentSavedSearch(
      this.appBookmarkInfo,
    );
    const userSavedSearch =
      savedSearch?.scope === SavedSearchScope.UserSavedSearch
        ? savedSearch
        : undefined;

    const isHomePage = !this.activeQuery.trim() && !savedSearch;

    if (userSavedSearch) {
      return {
        id: userSavedSearch.value.id,
        title: userSavedSearch.value.name,
      };
    }

    if (savedSearch?.scope === SavedSearchScope.GlobalSavedSearch) {
      // Defensive: If the global search object is missing an ID,
      // return null so we don't render a broken button.
      if (!savedSearch.value.id) return null;
      return {
        id: savedSearch.value.id ?? '',
        title: savedSearch.value.name,
      };
    }

    if (isHomePage) {
      return {
        id: DEFAULT_GLOBAL_SEARCH_ID,
        title: 'All Features',
      };
    }

    return null;
  }

  get pageDisplayData(): {title: string; description?: string} {
    const savedSearch = savedSearchHelpers.getCurrentSavedSearch(
      this.appBookmarkInfo,
    );
    return {
      title: savedSearch ? savedSearch.value.name : 'Features overview',
      description: savedSearch?.value.description,
    };
  }

  static get styles(): CSSResultGroup {
    return [
      SHARED_STYLES,
      css`
        .header-line {
          gap: 1em;
        }
        .stats-summary {
          color: var(--unimportant-text-color);
          margin-right: var(--content-padding);
        }
        .overview-description {
          color: var(--unimportant-text-color);
          margin-bottom: var(--content-padding);
        }
      `,
    ];
  }

  private readonly handleOpenSavedSearchEvent = (event: Event): void => {
    if (event instanceof CustomEvent) {
      void this.openSavedSearch(event);
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener(
      'open-saved-search-editor',
      this.handleOpenSavedSearchEvent,
    );
  }

  disconnectedCallback() {
    document.removeEventListener(
      'open-saved-search-editor',
      this.handleOpenSavedSearchEvent,
    );
    super.disconnectedCallback();
  }

  async openSavedSearchDialog(
    type: SavedSearchOperationType,
    savedSearch?: UserSavedSearch,
    overviewPageQueryInput?: string,
  ) {
    this.savedSearch = savedSearch;
    void this.savedSearchEditor.open(type, savedSearch, overviewPageQueryInput);
  }

  async openSavedSearch(e: CustomEventInit<OpenSavedSearchEvent>) {
    void this.openSavedSearchDialog(
      e.detail!.type,
      e.detail!.savedSearch,
      e.detail!.overviewPageQueryInput,
    );
  }

  protected willUpdate(changedProperties: PropertyValueMap<this>): void {
    if (
      changedProperties.has('location') ||
      changedProperties.has('appBookmarkInfo')
    ) {
      this.activeQuery = savedSearchHelpers.getCurrentQuery(
        this.appBookmarkInfo,
      );
      const search = savedSearchHelpers.getCurrentSavedSearch(
        this.appBookmarkInfo,
      );
      const nextSavedSearch =
        search?.scope === SavedSearchScope.UserSavedSearch
          ? search.value
          : undefined;
      if (
        this.savedSearchEditor?.isOpen() &&
        this.savedSearchEditor.operation !== 'save' &&
        this.savedSearchEditor.savedSearch?.id !== nextSavedSearch?.id
      ) {
        void this.savedSearchEditor.close();
      }
      this.savedSearch = nextSavedSearch;
    }
  }

  renderCount(): TemplateResult {
    switch (this.taskTracker.status) {
      case TaskStatus.INITIAL:
      case TaskStatus.PENDING:
        return html`Loading features...`;
      case TaskStatus.COMPLETE:
        return html`
          <span class="stats-summary">
            ${this.taskTracker.data?.metadata.total ?? 0} features
          </span>
        `;
      case TaskStatus.ERROR:
        return html`Failed to load features`;
    }
  }

  // Members that are used for testing with sinon.
  _getOrigin: () => string = getOrigin;
  _getEditSavedSearch: (location: {search: string}) => boolean =
    getEditSavedSearch;
  _updatePageUrl: (
    pathname: string,
    location: {search: string},
    overrides: QueryStringOverrides,
  ) => void = updatePageUrl;
  _formatOverviewPageUrl: (
    location?: {search: string},
    overrides?: QueryStringOverrides,
  ) => string = formatOverviewPageUrl;

  protected async updated(
    _changedProperties: PropertyValueMap<this>,
  ): Promise<void> {
    if (
      this.location &&
      this._getEditSavedSearch(this.location) &&
      !this.savedSearchEditor.isOpen() &&
      this.savedSearch
    ) {
      void this.openSavedSearchDialog(
        'edit',
        this.savedSearch,
        this.savedSearch.query,
      );
      await this.savedSearchEditor.updateComplete;
      if (
        this.isConnected &&
        this.location &&
        this._getEditSavedSearch(this.location)
      ) {
        this._updatePageUrl('', this.location, {edit_saved_search: false});
      }
    }

    if (
      this.location &&
      getSubscribeToSavedSearch(this.location) &&
      this.userContext &&
      this.savedSearch
    ) {
      this._updatePageUrl('', this.location, {subscribe: false});
    }
  }

  render(): TemplateResult {
    const savedSearch = savedSearchHelpers.getCurrentSavedSearch(
      this.appBookmarkInfo,
    );
    const {title, description} = this.pageDisplayData;

    const userSavedSearch =
      savedSearch?.scope === SavedSearchScope.UserSavedSearch
        ? savedSearch
        : undefined;
    const config = this.subscribeButtonConfig;
    const shouldSubscribe = this.location
      ? getSubscribeToSavedSearch(this.location)
      : false;

    return html` <div class="main">
        <div class="hbox halign-items-space-between header-line">
          <h1 class="halign-stretch" id="overview-title">${title}</h1>
          ${
            config
              ? html`<webstatus-subscribe-button
                  .savedSearchId=${config.id}
                  .searchTitle=${config.title}
                  .autoOpen=${shouldSubscribe}
                ></webstatus-subscribe-button>`
              : nothing
          }
        </div>
        ${
          description
            ? html`<div class="hbox wrap" id="overview-description">
                <h3>${description}</h3>
              </div>`
            : nothing
        }
        <div class="hbox">${this.renderCount()}</div>
        <br />
        <webstatus-overview-filters
          .location=${this.location}
          .appBookmarkInfo=${this.appBookmarkInfo}
          .activeQuery=${this.activeQuery}
          .savedSearch=${userSavedSearch?.value}
          .userContext=${this.userContext}
          .apiClient=${this.apiClient}
        ></webstatus-overview-filters>
        <br />

        <webstatus-overview-data-loader
          .location=${this.location}
          .taskTracker=${this.taskTracker}
          .savedSearch=${savedSearch}
        >
        </webstatus-overview-data-loader>
        <webstatus-overview-pagination
          .location=${this.location}
          .totalCount=${this.taskTracker.data?.metadata.total ?? 0}
        ></webstatus-overview-pagination>
      </div>
      <webstatus-saved-search-editor
        .apiClient=${this.apiClient!}
        .userContext=${this.userContext!}
      ></webstatus-saved-search-editor>
      <webstatus-login-prompt-dialog
        .open=${
          this.location &&
          getSubscribeToSavedSearch(this.location) &&
          this.userContext === null
        }
        .savedSearchName=${config?.title || 'this search'}
        @prompt-close=${() =>
          this._updatePageUrl('', this.location, {subscribe: false})}
      ></webstatus-login-prompt-dialog>`;
  }
}
