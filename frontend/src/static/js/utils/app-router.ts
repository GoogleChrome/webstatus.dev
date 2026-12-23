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
  type PageRouteId,
  type RouteLocation,
} from '../../../common/routes.js';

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

interface RouterState {
  readonly routeId: PageRouteId;
  readonly location: RouteLocation;
}

const ROUTER_POPSTATE_STATE = 'webstatus-router-push';
const ROUTER_IGNORE_ATTR = 'router-ignore';
const PRIMARY_MOUSE_BUTTON = 0;
const SELF_LINK_TARGET = '_self';
const BLANK_LINK_TARGET = '_blank';
const ALLOWED_NAVIGATION_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Resolves a client-side navigation input against `currentHref`.
 * Returns `undefined` for invalid URLs, opaque origins, non-HTTP(S) protocols,
 * or cross-origin / protocol-relative targets (such as `//evil.com/path`,
 * `https://other.example/`, `blob:`, `file:`, or `javascript:`).
 */
export function resolveNavigationTarget(
  url: string,
  currentHref: string,
): ResolvedNavigationTarget | undefined {
  try {
    const currentUrl = new URL(currentHref);
    const targetUrl = new URL(url, currentUrl);
    if (
      !ALLOWED_NAVIGATION_PROTOCOLS.has(currentUrl.protocol) ||
      !ALLOWED_NAVIGATION_PROTOCOLS.has(targetUrl.protocol) ||
      targetUrl.origin === 'null' ||
      targetUrl.origin !== currentUrl.origin
    ) {
      return undefined;
    }
    const pathname = canonicalizePathname(targetUrl.pathname);
    if (pathname === '') {
      return undefined;
    }
    return {
      pathname,
      search: targetUrl.search,
      hash: targetUrl.hash,
      href: `${pathname}${targetUrl.search}${targetUrl.hash}`,
    };
  } catch {
    return undefined;
  }
}

function resolveRouteState(pathname: string, search: string): RouterState {
  const canonicalPathname = canonicalizePathname(pathname);
  const matched = matchRoute(canonicalPathname);
  return {
    routeId: matched.id,
    location: {
      pathname: canonicalPathname,
      search,
      params: matched.params,
    },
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
  private state: RouterState;
  private listenerController?: AbortController;

  constructor(private readonly host: ReactiveControllerHost) {
    const resolved = readWindowLocation();
    this.state = resolveRouteState(resolved.pathname, resolved.search);
    host.addController(this);
  }

  get routeId(): PageRouteId {
    return this.state.routeId;
  }

  get location(): RouteLocation {
    return this.state.location;
  }

  hostConnected(): void {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    this.syncRouteState(window.location.pathname, window.location.search);
    this.listenerController?.abort();
    this.listenerController = new AbortController();
    const {signal} = this.listenerController;
    window.addEventListener(
      'popstate',
      event => {
        this.handlePopState(event);
      },
      {signal},
    );
    document.addEventListener(
      'click',
      event => {
        this.handleClick(event);
      },
      {signal},
    );
  }

  hostDisconnected(): void {
    this.listenerController?.abort();
    this.listenerController = undefined;
  }

  /** Navigates client-side to a same-origin URL and updates route state. */
  go(url: string): void {
    if (typeof window === 'undefined') {
      return;
    }
    const target = resolveNavigationTarget(url, window.location.href);
    if (target === undefined) {
      return;
    }

    const currentHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const historyChanged = target.href !== currentHref;

    if (historyChanged) {
      window.history.pushState(null, '', target.href);
    }

    this.syncRouteState(target.pathname, target.search);

    if (historyChanged) {
      // Notify other popstate listeners (such as webstatus-bookmarks-service)
      // after controller state is synced, without triggering a redundant sync
      // in this controller.
      window.dispatchEvent(
        new PopStateEvent('popstate', {state: ROUTER_POPSTATE_STATE}),
      );
    }
  }

  private syncRouteState(pathname: string, search: string): void {
    const nextState = resolveRouteState(pathname, search);
    const routeChanged =
      nextState.location.pathname !== this.state.location.pathname ||
      nextState.location.search !== this.state.location.search;
    if (routeChanged) {
      this.state = nextState;
      this.host.requestUpdate();
    }
  }

  private handlePopState(event: PopStateEvent): void {
    if (event.state === ROUTER_POPSTATE_STATE) {
      return;
    }
    this.syncRouteState(window.location.pathname, window.location.search);
  }

  private handleClick(event: MouseEvent): void {
    if (
      event.defaultPrevented ||
      event.button !== PRIMARY_MOUSE_BUTTON ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    ) {
      return;
    }

    const anchor = findAnchorInEvent(event);
    if (!anchor) {
      return;
    }
    const rawHref = anchor.getAttribute('href');
    if (rawHref === null) {
      return;
    }
    if (anchor.target && anchor.target.toLowerCase() !== SELF_LINK_TARGET) {
      return;
    }
    if (
      anchor.hasAttribute('download') ||
      anchor.hasAttribute(ROUTER_IGNORE_ATTR)
    ) {
      return;
    }

    const target = resolveNavigationTarget(anchor.href, window.location.href);
    if (target === undefined) {
      return;
    }

    const currentPathname = canonicalizePathname(window.location.pathname);
    if (
      target.pathname === currentPathname &&
      target.search === window.location.search &&
      (target.hash !== '' || rawHref.includes('#'))
    ) {
      return;
    }

    event.preventDefault();
    // Scroll before pushState so the browser records scroll offset 0 for the
    // previous history entry instead of restoring an arbitrary scroll offset
    // against a loading skeleton on Back.
    window.scrollTo(0, 0);
    this.go(anchor.href);
  }
}

/**
 * Navigates via a full document load (`window.location.href`), or opens a new
 * tab on Ctrl/Meta click. Used by callers that intentionally trigger a hard
 * navigation (such as filter/pagination updates and sidebar tree selection).
 */
export function navigateToUrl(url: string, event?: MouseEvent): void {
  if (event?.ctrlKey || event?.metaKey) {
    window.open(url, BLANK_LINK_TARGET);
    return;
  }

  // Construct a full URL to handle relative paths correctly
  const fullNewUrl = new URL(url, window.location.origin).href;

  const currentUrl = window.location.href;
  if (currentUrl === fullNewUrl) {
    return;
  }

  window.location.href = url;
}

export function getCurrentLocation(): AppLocation {
  // Return a copy of the location object to avoid modifying the original and
  // to have more control over when our copy is updated.
  return {...window.location};
}
