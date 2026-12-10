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

/**
 * @fileoverview Boot-time-only HTML shell renderer consuming validated server
 * configuration. Do NOT interpolate per-request user input into raw template
 * strings here; future dynamic/SSR rendering should use a context-aware
 * template engine (such as `@lit-labs/ssr`).
 */

import {type ServerConfig} from './config.js';

const HTML_ESCAPE_PATTERN = /[&<>"']/g;
const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes HTML special characters for safe interpolation inside attributes. */
export function escapeHtmlAttr(value: string): string {
  return value.replace(HTML_ESCAPE_PATTERN, ch => HTML_ESCAPE_MAP[ch] ?? ch);
}

function renderGoogleAnalytics(googleAnalyticsId: string): string {
  if (googleAnalyticsId === '') {
    return '';
  }
  // googleAnalyticsId is validated against /^G-[A-Z0-9]+$/ in config.ts.
  return `    <!-- Google tag (gtag.js) -->
    <script
      async
      src="https://www.googletagmanager.com/gtag/js?id=${googleAnalyticsId}"
    ></script>
    <script>
      window.dataLayer = window.dataLayer || [];
      function gtag() {
        dataLayer.push(arguments);
      }
      gtag('js', new Date());

      gtag('config', '${googleAnalyticsId}');
    </script>
`;
}

/** Renders the SPA HTML shell once at startup from validated `ServerConfig`. */
export function renderAppHtml(config: ServerConfig): string {
  const preconnectHref = escapeHtmlAttr(config.appSettings.apiUrl);
  const serializedSettings = escapeHtmlAttr(JSON.stringify(config.appSettings));
  const versionParam = encodeURIComponent(config.version);
  const gaSnippet = renderGoogleAnalytics(config.googleAnalyticsId);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <link
      href="https://fonts.googleapis.com/icon?family=Material+Icons"
      rel="stylesheet"
    />
    <link rel="stylesheet" href="/public/css/styles.css" />
    <link rel="icon" type="image/png" href="/public/img/favicon.png" />
    <!-- Need crossorigin for UbP -->
    <link rel="preconnect" href="${preconnectHref}" crossorigin="use-credentials" />

    <title>Web Platform Status</title>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <!-- TODO: Needed for UbP -->
    <style>
      * {
        margin: 0;
        padding: 0;
      }

      html {
        height: 100%;
      }

      body {
        height: 100vh;
      }

      webstatus-app {
        width: 100vw;
        max-width: 100%;
        min-height: 100vh;
      }

      /* For the firebase auth emulator */
      .firebase-emulator-warning {
        display: none;
      }
    </style>
  </head>

  <body>
${gaSnippet}    <script src="/public/js/index.js?v=${versionParam}"></script>
    <webstatus-app settings='${serializedSettings}'></webstatus-app>
  </body>
</html>
`;
}
