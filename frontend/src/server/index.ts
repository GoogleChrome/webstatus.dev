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

/** @fileoverview Process entrypoint for the frontend HTTP server. */

import {loadServerConfig} from './config.js';
import {createAppServer} from './server.js';

// Stay inside Cloud Run's 10s grace period before SIGKILL.
const SHUTDOWN_TIMEOUT_MS = 8_000;

const config = loadServerConfig(process.env);
const server = createAppServer(config);

server.on('error', err => {
  console.error('Frontend server error:', err);
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  console.log(
    `Frontend server listening on http://${config.host}:${config.port} (version=${config.version})`,
  );
});

let shuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`Received ${signal}; shutting down frontend server.`);

  const forceExitTimer = setTimeout(() => {
    console.warn('Forcing shutdown of remaining open connections.');
    server.closeAllConnections();
    process.exit(0);
  }, SHUTDOWN_TIMEOUT_MS);
  // Unref so the fallback timer does not keep the process alive if connections
  // drain cleanly before the timeout.
  forceExitTimer.unref();

  server.close(() => {
    clearTimeout(forceExitTimer);
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
