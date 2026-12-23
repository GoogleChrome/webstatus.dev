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

import {expect, fixture, html} from '@open-wc/testing';
import {LitElement, type TemplateResult} from 'lit';
import {customElement} from 'lit/decorators.js';
import sinon from 'sinon';

import {AppRouterController, resolveNavigationTarget} from '../app-router.js';

@customElement('test-nested-link')
class TestNestedLink extends LitElement {
  protected override render(): TemplateResult {
    return html`<a id="deep-link" href="/stats"
      ><span id="deep-label">Stats</span></a
    >`;
  }
}

@customElement('test-router-host')
class TestRouterHost extends LitElement {
  readonly router = new AppRouterController(this);

  protected override render(): TemplateResult {
    return html`
      <a id="shadow-link" href="/features/grid?q=css">Grid</a>
      <a id="nested-span-link" href="/stats"
        ><span id="nested-span">Stats</span></a
      >
      <test-nested-link></test-nested-link>
      <a id="ignored-link" href="/stats" router-ignore>Ignored</a>
      <a id="blank-link" href="/stats" target="_blank">Blank</a>
      <a id="download-link" href="/stats" download>Download</a>
      <a id="external-link" href="https://example.com/stats">External</a>
      <a id="blob-link" href=${`blob:${window.location.origin}/test-blob`}
        >Blob</a
      >
      <a id="hash-link" href="#section">Hash</a>
      <a id="canonical-hash-link" href="/features/grid#section"
        >Canonical Hash</a
      >
      <a id="bare-hash-link" href="#">Bare Hash</a>
    `;
  }
}

function requireElement<T extends Element>(
  root: ParentNode | null,
  selector: string,
): T {
  const element = root?.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Expected element matching "${selector}"`);
  }
  return element;
}

/**
 * Dispatches a click event and reports whether the router's document listener
 * called `preventDefault()`. A trailing window listener cancels the event
 * afterwards so the test browser does not perform a real page navigation.
 */
function dispatchAndCheckPrevented(
  target: EventTarget,
  event: MouseEvent,
): boolean {
  let preventedByRouter = false;
  function cancelNavigation(e: MouseEvent): void {
    preventedByRouter = e.defaultPrevented;
    e.preventDefault();
  }
  window.addEventListener('click', cancelNavigation);
  try {
    target.dispatchEvent(event);
  } finally {
    window.removeEventListener('click', cancelNavigation);
  }
  return preventedByRouter;
}

describe('AppRouterController', () => {
  let originalUrl: string;
  let scrollToStub: sinon.SinonStub;

  beforeEach(() => {
    originalUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    scrollToStub = sinon.stub(window, 'scrollTo');
  });

  afterEach(() => {
    window.history.replaceState(null, '', originalUrl);
    sinon.restore();
  });

  it('matches initial window location and normalizes repeated slashes', async () => {
    window.history.replaceState(
      null,
      '',
      '/features//subgrid?wpt_metric_view=test_counts',
    );
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );

    expect(host.router.routeId).to.equal('feature');
    expect(host.router.location).to.deep.equal({
      pathname: '/features/subgrid',
      search: '?wpt_metric_view=test_counts',
      params: {featureId: 'subgrid'},
    });
  });

  it('resolves same-origin and relative navigation targets', () => {
    expect(
      resolveNavigationTarget(
        '/features/grid?q=css#top',
        'https://webstatus.dev/stats',
      ),
    ).to.deep.equal({
      pathname: '/features/grid',
      search: '?q=css',
      hash: '#top',
      href: '/features/grid?q=css#top',
    });

    expect(
      resolveNavigationTarget('subgrid', 'https://webstatus.dev/features/grid'),
    ).to.deep.equal({
      pathname: '/features/subgrid',
      search: '',
      hash: '',
      href: '/features/subgrid',
    });

    expect(
      resolveNavigationTarget('?q=css', 'https://webstatus.dev/features/grid'),
    ).to.deep.equal({
      pathname: '/features/grid',
      search: '?q=css',
      hash: '',
      href: '/features/grid?q=css',
    });

    expect(
      resolveNavigationTarget(
        '/features//old/../grid',
        'https://webstatus.dev/',
      ),
    ).to.deep.equal({
      pathname: '/features/grid',
      search: '',
      hash: '',
      href: '/features/grid',
    });
  });

  it('rejects cross-origin, protocol-relative, and non-HTTP navigation targets', () => {
    expect(
      resolveNavigationTarget(
        '//evil.com/features/grid',
        'https://webstatus.dev/',
      ),
    ).to.be.undefined;
    expect(
      resolveNavigationTarget(
        'https://evil.com/stats',
        'https://webstatus.dev/',
      ),
    ).to.be.undefined;
    expect(
      resolveNavigationTarget('javascript:alert(1)', 'https://webstatus.dev/'),
    ).to.be.undefined;
    expect(
      resolveNavigationTarget(
        'mailto:test@example.com',
        'https://webstatus.dev/',
      ),
    ).to.be.undefined;
    expect(
      resolveNavigationTarget(
        'blob:https://webstatus.dev/550e8400-e29b-41d4-a716-446655440000',
        'https://webstatus.dev/',
      ),
    ).to.be.undefined;
    expect(resolveNavigationTarget('file:///tmp/b.html', 'file:///tmp/a.html'))
      .to.be.undefined;
  });

  it('intercepts same-origin anchor clicks across shadow DOM and syncs state before popstate', async () => {
    window.history.replaceState(null, '', '/');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    let routeIdDuringPopState: string | undefined;
    let pathnameDuringPopState: string | undefined;
    const popStateSpy = sinon.spy(() => {
      routeIdDuringPopState = host.router.routeId;
      pathnameDuringPopState = host.router.location.pathname;
    });
    window.addEventListener('popstate', popStateSpy);

    try {
      const link = requireElement<HTMLAnchorElement>(
        host.shadowRoot,
        '#shadow-link',
      );
      link.click();

      expect(window.location.pathname).to.equal('/features/grid');
      expect(window.location.search).to.equal('?q=css');
      expect(host.router.routeId).to.equal('feature');
      expect(host.router.location).to.deep.equal({
        pathname: '/features/grid',
        search: '?q=css',
        params: {featureId: 'grid'},
      });
      expect(popStateSpy).to.have.been.calledOnce;
      expect(routeIdDuringPopState).to.equal('feature');
      expect(pathnameDuringPopState).to.equal('/features/grid');
      expect(scrollToStub.callCount).to.equal(1);
      expect(scrollToStub.firstCall.args).to.deep.equal([0, 0]);
    } finally {
      window.removeEventListener('popstate', popStateSpy);
    }
  });

  it('scrolls to top before pushState on anchor click so Back restores scroll 0', async () => {
    window.history.replaceState(null, '', '/');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    const pushSpy = sinon.spy(window.history, 'pushState');

    const link = requireElement<HTMLAnchorElement>(
      host.shadowRoot,
      '#shadow-link',
    );
    link.click();

    expect(scrollToStub.callCount).to.equal(1);
    expect(pushSpy.callCount).to.equal(1);
    expect(scrollToStub.calledBefore(pushSpy)).to.be.true;
  });

  it('intercepts clicks on nested child elements and across nested shadow roots', async () => {
    window.history.replaceState(null, '', '/');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );

    const nestedSpan = requireElement<HTMLSpanElement>(
      host.shadowRoot,
      '#nested-span',
    );
    nestedSpan.click();
    expect(host.router.routeId).to.equal('stats');

    window.history.replaceState(null, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(host.router.routeId).to.equal('overview');

    const nestedHost = requireElement<TestNestedLink>(
      host.shadowRoot,
      'test-nested-link',
    );
    const deepLabel = requireElement<HTMLSpanElement>(
      nestedHost.shadowRoot,
      '#deep-label',
    );
    deepLabel.click();
    expect(host.router.routeId).to.equal('stats');
  });

  it('updates route state on browser popstate events', async () => {
    window.history.replaceState(null, '', '/');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );

    expect(host.router.routeId).to.equal('overview');

    window.history.replaceState(null, '', '/stats?startDate=2024-01-01');
    window.dispatchEvent(new PopStateEvent('popstate'));

    expect(host.router.routeId).to.equal('stats');
    expect(host.router.location).to.deep.equal({
      pathname: '/stats',
      search: '?startDate=2024-01-01',
      params: {},
    });
  });

  it('does not intercept router-ignore, target=_blank, download, external, modifier, or hash clicks', async () => {
    window.history.replaceState(null, '', '/');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    const goSpy = sinon.spy(host.router, 'go');

    const ignoredIds = [
      '#ignored-link',
      '#blank-link',
      '#download-link',
      '#external-link',
      '#blob-link',
      '#hash-link',
      '#bare-hash-link',
    ];

    for (const id of ignoredIds) {
      const anchor = requireElement<HTMLAnchorElement>(host.shadowRoot, id);
      const preventedByRouter = dispatchAndCheckPrevented(
        anchor,
        new MouseEvent('click', {
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
      expect(preventedByRouter, `Router should ignore ${id}`).to.be.false;
    }

    const normalLink = requireElement<HTMLAnchorElement>(
      host.shadowRoot,
      '#shadow-link',
    );
    const modifierEvents = [
      new MouseEvent('click', {
        bubbles: true,
        composed: true,
        cancelable: true,
        ctrlKey: true,
      }),
      new MouseEvent('click', {
        bubbles: true,
        composed: true,
        cancelable: true,
        metaKey: true,
      }),
      new MouseEvent('click', {
        bubbles: true,
        composed: true,
        cancelable: true,
        shiftKey: true,
      }),
      new MouseEvent('click', {
        bubbles: true,
        composed: true,
        cancelable: true,
        altKey: true,
      }),
      new MouseEvent('click', {
        bubbles: true,
        composed: true,
        cancelable: true,
        button: 1,
      }),
    ];
    for (const ev of modifierEvents) {
      expect(dispatchAndCheckPrevented(normalLink, ev)).to.be.false;
    }

    expect(goSpy).to.not.have.been.called;
    expect(scrollToStub.callCount).to.equal(0);
  });

  it('does not intercept same-page hash links on non-canonical paths', async () => {
    window.history.replaceState(null, '', '/features//grid');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    const goSpy = sinon.spy(host.router, 'go');

    const canonicalHashLink = requireElement<HTMLAnchorElement>(
      host.shadowRoot,
      '#canonical-hash-link',
    );
    const preventedByRouter = dispatchAndCheckPrevented(
      canonicalHashLink,
      new MouseEvent('click', {
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );

    expect(preventedByRouter).to.be.false;
    expect(goSpy).to.not.have.been.called;
    expect(scrollToStub.callCount).to.equal(0);
  });

  it('requests a host update on query-only go() navigation and skips hash-only popstate', async () => {
    window.history.replaceState(null, '', '/stats?startDate=2024-01-01');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    const requestUpdateSpy = sinon.spy(host, 'requestUpdate');

    host.router.go('/stats?startDate=2025-01-01');
    expect(requestUpdateSpy.callCount).to.equal(1);
    expect(host.router.location.search).to.equal('?startDate=2025-01-01');

    requestUpdateSpy.resetHistory();
    window.history.replaceState(null, '', '/stats?startDate=2025-01-01#chart');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(requestUpdateSpy.callCount).to.equal(0);
  });

  it('requests a host update on reconnect only if the URL changed while disconnected', async () => {
    window.history.replaceState(null, '', '/');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    const parent = host.parentElement;
    if (!parent) {
      throw new Error('Expected fixture parent container');
    }
    const requestUpdateSpy = sinon.spy(host, 'requestUpdate');

    // Reconnecting without a URL change should not trigger a redundant update.
    host.remove();
    parent.appendChild(host);
    expect(requestUpdateSpy.callCount).to.equal(0);

    // Reconnecting after a URL change while detached must sync and update.
    host.remove();
    window.history.replaceState(null, '', '/stats?startDate=2024-01-01');
    parent.appendChild(host);
    expect(host.router.routeId).to.equal('stats');
    expect(host.router.location.search).to.equal('?startDate=2024-01-01');
    expect(requestUpdateSpy.callCount).to.equal(1);
  });

  it('skips redundant updates and ignores cross-origin targets in go()', async () => {
    window.history.replaceState(null, '', '/stats');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    const pushSpy = sinon.spy(window.history, 'pushState');
    const requestUpdateSpy = sinon.spy(host, 'requestUpdate');

    host.router.go('/stats');
    host.router.go('//evil.com/features/grid');
    host.router.go('https://evil.com/features/grid');

    expect(pushSpy).to.not.have.been.called;
    expect(requestUpdateSpy).to.not.have.been.called;
    expect(host.router.routeId).to.equal('stats');
  });

  it('pushes history and resolves relative URLs against the current path in go()', async () => {
    window.history.replaceState(null, '', '/stats');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    const pushSpy = sinon.spy(window.history, 'pushState');

    host.router.go('/features/grid');
    expect(pushSpy).to.have.been.calledOnce;
    expect(host.router.routeId).to.equal('feature');
    expect(host.router.location.params['featureId']).to.equal('grid');

    host.router.go('subgrid');
    expect(window.location.pathname).to.equal('/features/subgrid');
    expect(host.router.location.params['featureId']).to.equal('subgrid');
  });

  it('detaches window and document listeners on disconnect', async () => {
    window.history.replaceState(null, '', '/');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    const requestUpdateSpy = sinon.spy(host, 'requestUpdate');

    host.remove();
    window.history.replaceState(null, '', '/stats');
    window.dispatchEvent(new PopStateEvent('popstate'));

    expect(requestUpdateSpy).to.not.have.been.called;
    expect(host.router.routeId).to.equal('overview');

    const externalAnchor = document.createElement('a');
    externalAnchor.href = '/features/grid';
    document.body.appendChild(externalAnchor);
    try {
      const preventedByRouter = dispatchAndCheckPrevented(
        externalAnchor,
        new MouseEvent('click', {
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
      expect(preventedByRouter).to.be.false;
    } finally {
      externalAnchor.remove();
    }
    expect(host.router.routeId).to.equal('overview');
  });
});
