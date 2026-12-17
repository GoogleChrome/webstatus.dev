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

import {test, expect, type Request} from '@playwright/test';
import {
  BASE_URL,
  gotoOverviewPageUrl,
  waitForOverviewPageLoad,
  waitForSidebarLoaded,
} from './utils';

test('navigates across overview, feature, stats, and browser history while preserving query params', async ({
  page,
}) => {
  await gotoOverviewPageUrl(page, `${BASE_URL}/?q=baseline_status%3Awidely`);

  // Navigate from overview to a feature detail page.
  const firstFeatureLink = page
    .locator('.feature-name-cell a.feature-page-link')
    .first();
  await expect(firstFeatureLink).toBeVisible();
  const firstFeatureName = (await firstFeatureLink.innerText()).trim();
  const featureHref = await firstFeatureLink.getAttribute('href');
  expect(featureHref).toBeTruthy();

  await firstFeatureLink.click();
  await expect(page).toHaveURL(
    new RegExp(`${BASE_URL}/features/[^?]+\\?q=baseline_status(%3A|:)widely`),
  );
  await expect(page.locator('#nameAndOffsiteLinks h1')).toHaveText(
    firstFeatureName,
  );
  const featureResponse = await page.context().request.fetch(page.url());
  expect(featureResponse.status()).toBe(200);

  // Navigate back to the overview page via breadcrumb, preserving query state.
  await page.locator('.crumbs a', {hasText: 'Features overview'}).click();
  await expect(page).toHaveURL(
    new RegExp(`${BASE_URL}/\\?q=baseline_status(%3A|:)widely`),
  );
  await waitForOverviewPageLoad(page);
  await expect(
    page.locator('.feature-name-cell a.feature-page-link').first(),
  ).toBeVisible();

  // Navigate to Platform statistics via the sidebar link.
  await page.getByRole('link', {name: 'Platform statistics'}).click();
  await expect(page).toHaveURL(`${BASE_URL}/stats`);
  await expect(
    page.locator('#global-feature-support-chart-container'),
  ).toBeAttached();
  const statsResponse = await page.context().request.fetch(page.url());
  expect(statsResponse.status()).toBe(200);

  // Verify browser back and forward restore URL and rendered page content.
  await page.goBack();
  await expect(page).toHaveURL(
    new RegExp(`${BASE_URL}/\\?q=baseline_status(%3A|:)widely`),
  );
  await waitForOverviewPageLoad(page);
  await expect(
    page.locator('.feature-name-cell a.feature-page-link').first(),
  ).toBeVisible();

  await page.goForward();
  await expect(page).toHaveURL(`${BASE_URL}/stats`);
  await expect(
    page.locator('#global-feature-support-chart-container'),
  ).toBeAttached();
});

test('navigates directly between feature pages, across split-gone links, and back to home', async ({
  page,
}) => {
  // Direct /features/a -> /features/b navigation must remount and fetch the new feature.
  await page.goto(`${BASE_URL}/features/discouraged`);
  await expect(page.locator('#nameAndOffsiteLinks h1')).toHaveText(
    'Discouraged Feature',
  );
  const alternativeLink = page.locator(
    '.discouraged-info a[href="/features/anchor-positioning"]',
  );
  await expect(alternativeLink).toBeVisible();

  await alternativeLink.click();
  await expect(page).toHaveURL(`${BASE_URL}/features/anchor-positioning`);
  await expect(page.locator('#nameAndOffsiteLinks h1')).toHaveText(
    'Anchor Positioning',
  );

  // Navigate from the 410 split-feature page across both split targets.
  await page.goto(
    `${BASE_URL}/errors-410/feature-gone-split?new_features=after-split-feature-1,after-split-feature-2`,
  );
  await waitForSidebarLoaded(page);

  const firstSplitLink = page.locator(
    'a[href="/features/after-split-feature-1"]',
  );
  const secondSplitLink = page.locator(
    'a[href="/features/after-split-feature-2"]',
  );
  await expect(firstSplitLink).toBeVisible();
  await expect(secondSplitLink).toBeVisible();

  await firstSplitLink.click();
  await expect(page).toHaveURL(`${BASE_URL}/features/after-split-feature-1`);
  await expect(page.locator('#nameAndOffsiteLinks h1')).toHaveText(
    'After Split Feature 1',
  );

  await page.goBack();
  await expect(page).toHaveURL(
    `${BASE_URL}/errors-410/feature-gone-split?new_features=after-split-feature-1,after-split-feature-2`,
  );
  await expect(secondSplitLink).toBeVisible();

  await secondSplitLink.click();
  await expect(page).toHaveURL(`${BASE_URL}/features/after-split-feature-2`);
  await expect(page.locator('#nameAndOffsiteLinks h1')).toHaveText(
    'After Split Feature 2',
  );

  // Click the header title link to return to the overview page.
  await page.locator('.website-title a').click();
  await expect(page).toHaveURL(`${BASE_URL}/`);
  await waitForOverviewPageLoad(page);
  await expect(
    page.locator('.feature-name-cell a.feature-page-link').first(),
  ).toBeVisible();
});

test('canonical feature breadcrumb resets query parameters', async ({page}) => {
  await page.goto(
    `${BASE_URL}/features/anchor-positioning?startDate=2020-04-01&endDate=2020-12-01`,
  );
  await expect(page.locator('#nameAndOffsiteLinks h1')).toHaveText(
    'Anchor Positioning',
  );

  await page.locator('.crumbs a[router-ignore]').click();
  await expect(page).toHaveURL(`${BASE_URL}/features/anchor-positioning`);
  await expect(page.locator('#nameAndOffsiteLinks h1')).toHaveText(
    'Anchor Positioning',
  );
});

// CSR-specific soft-navigation smoke check. Skip with `--grep-invert @csr` or
// delete if migrating to multi-page / island SSR navigation.
test(
  'client-side link clicks avoid full document reloads while router-ignore triggers a document load',
  {tag: '@csr'},
  async ({page}) => {
    await gotoOverviewPageUrl(page, `${BASE_URL}/?q=baseline_status%3Awidely`);

    const documentRequests: string[] = [];
    const onRequest = (request: Request) => {
      if (request.resourceType() === 'document') {
        documentRequests.push(request.url());
      }
    };
    page.on('request', onRequest);

    try {
      // Overview table link -> feature page
      const firstFeatureLink = page
        .locator('.feature-name-cell a.feature-page-link')
        .first();
      await expect(firstFeatureLink).toBeVisible();
      await firstFeatureLink.click();
      await expect(page).toHaveURL(
        new RegExp(
          `${BASE_URL}/features/[^?]+\\?q=baseline_status(%3A|:)widely`,
        ),
      );
      await expect(page.locator('#nameAndOffsiteLinks h1')).toBeVisible();

      // Feature breadcrumb -> overview page
      await page.locator('.crumbs a', {hasText: 'Features overview'}).click();
      await expect(page).toHaveURL(
        new RegExp(`${BASE_URL}/\\?q=baseline_status(%3A|:)widely`),
      );
      await waitForOverviewPageLoad(page);

      // Sidebar link -> stats page
      await page.getByRole('link', {name: 'Platform statistics'}).click();
      await expect(page).toHaveURL(`${BASE_URL}/stats`);
      await expect(
        page.locator('#global-feature-support-chart-container'),
      ).toBeAttached();

      // Header title link -> home overview page
      await page.locator('.website-title a').click();
      await expect(page).toHaveURL(`${BASE_URL}/`);
      await waitForOverviewPageLoad(page);

      expect(documentRequests).toEqual([]);

      // Verify router-ignore still performs a real document navigation.
      await page.goto(
        `${BASE_URL}/features/anchor-positioning?startDate=2020-04-01&endDate=2020-12-01`,
      );
      await expect(page.locator('#nameAndOffsiteLinks h1')).toHaveText(
        'Anchor Positioning',
      );
      documentRequests.length = 0;

      await page.locator('.crumbs a[router-ignore]').click();
      await expect(page).toHaveURL(`${BASE_URL}/features/anchor-positioning`);
      await expect(page.locator('#nameAndOffsiteLinks h1')).toHaveText(
        'Anchor Positioning',
      );
      expect(documentRequests.length).toBeGreaterThanOrEqual(1);
    } finally {
      page.off('request', onRequest);
    }
  },
);
