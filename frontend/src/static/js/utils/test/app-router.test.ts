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

@customElement('test-router-host')
class TestRouterHost extends LitElement {
  readonly router = new AppRouterController(this);

  protected render(): TemplateResult {
    return html`
      <a id="shadow-link" href="/features/grid?q=css">Grid</a>
      <a id="ignored-link" href="/stats" router-ignore>Ignored</a>
      <a id="blank-link" href="/stats" target="_blank">Blank</a>
      <a id="download-link" href="/stats" download>Download</a>
      <a id="external-link" href="https://example.com/stats">External</a>
      <a id="hash-link" href="#section">Hash</a>
    `;
  }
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

    expect(host.router.component).to.equal('webstatus-feature-page');
    expect(host.router.location).to.deep.equal({
      pathname: '/features/subgrid',
      search: '?wpt_metric_view=test_counts',
      params: {featureId: 'subgrid'},
    });
  });

  it('resolves same-origin and relative navigation targets and rejects cross-origin/protocol-relative URLs', () => {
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

    expect(
      resolveNavigationTarget(
        '//evil.com/features/grid',
        'https://webstatus.dev/',
      ),
    ).to.be.null;
    expect(
      resolveNavigationTarget(
        'https://evil.com/stats',
        'https://webstatus.dev/',
      ),
    ).to.be.null;
    expect(
      resolveNavigationTarget('javascript:alert(1)', 'https://webstatus.dev/'),
    ).to.be.null;
    expect(
      resolveNavigationTarget(
        'mailto:test@example.com',
        'https://webstatus.dev/',
      ),
    ).to.be.null;
  });

  it('intercepts same-origin anchor clicks across shadow DOM and syncs state before popstate', async () => {
    window.history.replaceState(null, '', '/');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    let componentDuringPopState: string | undefined;
    let pathnameDuringPopState: string | undefined;
    const popStateSpy = sinon.spy(() => {
      componentDuringPopState = host.router.component;
      pathnameDuringPopState = host.router.location.pathname;
    });
    window.addEventListener('popstate', popStateSpy);

    try {
      const link =
        host.shadowRoot!.querySelector<HTMLAnchorElement>('#shadow-link')!;
      link.click();

      expect(window.location.pathname).to.equal('/features/grid');
      expect(window.location.search).to.equal('?q=css');
      expect(host.router.component).to.equal('webstatus-feature-page');
      expect(host.router.location).to.deep.equal({
        pathname: '/features/grid',
        search: '?q=css',
        params: {featureId: 'grid'},
      });
      expect(popStateSpy).to.have.been.calledOnce;
      expect(componentDuringPopState).to.equal('webstatus-feature-page');
      expect(pathnameDuringPopState).to.equal('/features/grid');
      expect(scrollToStub).to.have.been.calledOnceWithExactly(0, 0);
    } finally {
      window.removeEventListener('popstate', popStateSpy);
    }
  });

  it('updates route state on browser popstate events', async () => {
    window.history.replaceState(null, '', '/');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );

    expect(host.router.component).to.equal('webstatus-overview-page');

    window.history.replaceState(null, '', '/stats?startDate=2024-01-01');
    window.dispatchEvent(new PopStateEvent('popstate'));

    expect(host.router.component).to.equal('webstatus-stats-page');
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
      '#hash-link',
    ];

    for (const id of ignoredIds) {
      const anchor = host.shadowRoot!.querySelector<HTMLAnchorElement>(id)!;
      // Prevent default in a capturing/bubbling listener on the anchor? No:
      // register a listener on window after document so the browser doesn't
      // actually navigate during the unit test while verifying the router
      // did not call preventDefault() or go().
      let preventedByRouter = false;
      const cancelNav = (e: MouseEvent) => {
        preventedByRouter = e.defaultPrevented;
        e.preventDefault();
      };
      window.addEventListener('click', cancelNav);
      try {
        anchor.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            composed: true,
            cancelable: true,
          }),
        );
      } finally {
        window.removeEventListener('click', cancelNav);
      }
      expect(preventedByRouter, `Router should ignore ${id}`).to.be.false;
    }

    // Also ignore modified and non-primary clicks on a normal link.
    const normalLink =
      host.shadowRoot!.querySelector<HTMLAnchorElement>('#shadow-link')!;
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
      let preventedByRouter = false;
      const cancelNav = (e: MouseEvent) => {
        preventedByRouter = e.defaultPrevented;
        e.preventDefault();
      };
      window.addEventListener('click', cancelNav);
      try {
        normalLink.dispatchEvent(ev);
      } finally {
        window.removeEventListener('click', cancelNav);
      }
      expect(preventedByRouter).to.be.false;
    }

    expect(goSpy).to.not.have.been.called;
  });

  it('supports replace option, resolves relative URLs, ignores cross-origin targets, and skips redundant updates', async () => {
    window.history.replaceState(null, '', '/stats');
    const host = await fixture<TestRouterHost>(
      html`<test-router-host></test-router-host>`,
    );
    const replaceSpy = sinon.spy(window.history, 'replaceState');
    const pushSpy = sinon.spy(window.history, 'pushState');
    const requestUpdateSpy = sinon.spy(host, 'requestUpdate');

    host.router.go('/stats');
    expect(pushSpy).to.not.have.been.called;
    expect(replaceSpy).to.not.have.been.called;
    expect(requestUpdateSpy).to.not.have.been.called;

    // Cross-origin and protocol-relative targets must be safely ignored.
    host.router.go('//evil.com/features/grid');
    host.router.go('https://evil.com/features/grid');
    expect(pushSpy).to.not.have.been.called;
    expect(replaceSpy).to.not.have.been.called;
    expect(host.router.component).to.equal('webstatus-stats-page');

    host.router.go('/features/grid', {replace: true});
    expect(replaceSpy).to.have.been.calledOnce;
    expect(host.router.component).to.equal('webstatus-feature-page');
    expect(host.router.location.params['featureId']).to.equal('grid');

    // Relative target resolves against current location (/features/grid).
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
    expect(host.router.component).to.equal('webstatus-overview-page');

    // Document click listener must also be removed after disconnect.
    const externalAnchor = document.createElement('a');
    externalAnchor.href = '/features/grid';
    document.body.appendChild(externalAnchor);
    let preventedByRouter = false;
    const cancelNav = (e: MouseEvent) => {
      preventedByRouter = e.defaultPrevented;
      e.preventDefault();
    };
    window.addEventListener('click', cancelNav);
    try {
      externalAnchor.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
    } finally {
      window.removeEventListener('click', cancelNav);
      externalAnchor.remove();
    }
    expect(preventedByRouter).to.be.false;
    expect(host.router.component).to.equal('webstatus-overview-page');
  });
});
