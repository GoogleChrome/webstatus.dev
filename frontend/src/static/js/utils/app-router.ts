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

import {type ReactiveController, type ReactiveControllerHost} from 'lit';

import {
  canonicalizePathname,
  matchRoute,
  type PageComponent,
  type RouteLocation,
} from '../../../common/routes.js';

export type {RouteLocation, RouteParams} from '../../../common/routes.js';

export interface AppLocation {
  search: string;
  href: string;
  pathname: string;
}

/** Normalized same-origin navigation target produced by `resolveNavigationTarget`. */
export interface ResolvedNavigationTarget {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  readonly href: string;
}

const ROUTER_POPSTATE_STATE = 'webstatus-router-push';

/**
 * Resolves a client-side navigation input against `currentHref`.
 * Returns `null` for invalid URLs or cross-origin / protocol-relative targets
 * (such as `//evil.com/path`, `https://other.example/`, or `javascript:`).
 */
export function resolveNavigationTarget(
  url: string,
  currentHref: string,
): ResolvedNavigationTarget | null {
  let currentUrl: URL;
  let targetUrl: URL;
  try {
    currentUrl = new URL(currentHref);
    targetUrl = new URL(url, currentUrl);
  } catch {
    return null;
  }
  if (targetUrl.origin !== currentUrl.origin) {
    return null;
  }
  const pathname = canonicalizePathname(targetUrl.pathname);
  if (pathname === '') {
    return null;
  }
  return {
    pathname,
    search: targetUrl.search,
    hash: targetUrl.hash,
    href: `${pathname}${targetUrl.search}${targetUrl.hash}`,
  };
}

function findAnchorInEvent(event: MouseEvent): HTMLAnchorElement | undefined {
  for (const target of event.composedPath()) {
    if (target instanceof HTMLAnchorElement) {
      return target;
    }
  }
  return undefined;
}

function readWindowLocation(): {pathname: string; search: string} {
  if (typeof window === 'undefined') {
    return {pathname: '/', search: ''};
  }
  return {
    pathname: window.location.pathname,
    search: window.location.search,
  };
}

/**
 * Lightweight Lit reactive controller for client-side SPA routing backed by the
 * shared `APP_ROUTES` matcher. Handles browser history (`popstate`) and
 * same-origin `<a>` click interception across Shadow DOM boundaries.
 */
export class AppRouterController implements ReactiveController {
  private readonly host: ReactiveControllerHost;
  private readonly hasExplicitInitialLocation: boolean;
  private _component!: PageComponent;
  private _location!: RouteLocation;

  constructor(
    host: ReactiveControllerHost,
    initialLocation?: {pathname: string; search: string},
  ) {
    this.host = host;
    this.hasExplicitInitialLocation = initialLocation !== undefined;
    const resolved = initialLocation ?? readWindowLocation();
    this.syncFromPath(resolved.pathname, resolved.search);
    host.addController(this);
  }

  get component(): PageComponent {
    return this._component;
  }

  get location(): RouteLocation {
    return this._location;
  }

  hostConnected(): void {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    if (!this.hasExplicitInitialLocation) {
      this.syncFromPath(window.location.pathname, window.location.search);
    }
    window.addEventListener('popstate', this.handlePopState);
    document.addEventListener('click', this.handleClick);
  }

  hostDisconnected(): void {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    window.removeEventListener('popstate', this.handlePopState);
    document.removeEventListener('click', this.handleClick);
  }

  /** Navigates client-side to a same-origin URL and updates route state. */
  go(url: string, options: {replace?: boolean} = {}): void {
    if (typeof window === 'undefined') {
      return;
    }
    const target = resolveNavigationTarget(url, window.location.href);
    if (target === null) {
      return;
    }

    const currentHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const historyChanged = target.href !== currentHref;
    const routeChanged =
      target.pathname !== this._location.pathname ||
      target.search !== this._location.search;

    if (historyChanged) {
      if (options.replace) {
        window.history.replaceState(null, '', target.href);
      } else {
        window.history.pushState(null, '', target.href);
      }
    }

    if (routeChanged) {
      this.syncFromPath(target.pathname, target.search);
      this.host.requestUpdate();
    }

    if (historyChanged) {
      // Notify other popstate listeners (such as webstatus-bookmarks-service)
      // after controller state is synced, without triggering a redundant sync
      // in this controller.
      window.dispatchEvent(
        new PopStateEvent('popstate', {state: ROUTER_POPSTATE_STATE}),
      );
    }
  }

  private syncFromPath(pathname: string, search: string): void {
    const canonicalPathname = canonicalizePathname(pathname);
    const matched = matchRoute(canonicalPathname);
    this._component = matched.component;
    this._location = {
      pathname: canonicalPathname,
      search,
      params: matched.params,
    };
  }

  private readonly handlePopState = (event: PopStateEvent): void => {
    if (event.state === ROUTER_POPSTATE_STATE) {
      return;
    }
    this.syncFromPath(window.location.pathname, window.location.search);
    this.host.requestUpdate();
  };

  private readonly handleClick = (event: MouseEvent): void => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    ) {
      return;
    }

    const anchor = findAnchorInEvent(event);
    if (!anchor || !anchor.hasAttribute('href')) {
      return;
    }
    if (anchor.target && anchor.target.toLowerCase() !== '_self') {
      return;
    }
    if (
      anchor.hasAttribute('download') ||
      anchor.hasAttribute('router-ignore')
    ) {
      return;
    }
    if (anchor.origin !== window.location.origin) {
      return;
    }
    if (
      anchor.pathname === window.location.pathname &&
      anchor.search === window.location.search &&
      anchor.hash !== ''
    ) {
      return;
    }

    event.preventDefault();
    this.go(anchor.href);
    window.scrollTo(0, 0);
  };
}

/**
 * Navigates via a full document load (`window.location.href`), preserving
 * intentional hard-reload semantics for callers such as 404/410 redirects and
 * sidebar navigation actions.
 */
export const navigateToUrl = (url: string, event?: MouseEvent) => {
  if ((event !== undefined && event.ctrlKey) || event?.metaKey) {
    window.open(url, '_blank');
    return;
  }

  // Construct a full URL to handle relative paths correctly
  const fullNewUrl = new URL(url, window.location.origin).href;

  const currentUrl = window.location.href;
  if (currentUrl === fullNewUrl) {
    return;
  }

  window.location.href = url;
};

export const getCurrentLocation = (): AppLocation => {
  // Return a copy of the location object to avoid modifying the original and
  // to have more control over when our copy is updated.
  return {...window.location};
};
