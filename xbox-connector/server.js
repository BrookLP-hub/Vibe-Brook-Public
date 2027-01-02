#!/usr/bin/env node
'use strict';

const { safeText } = require('./lib/audit');
const { configFromEnv } = require('./lib/config');
const { createMcpServer } = require('./lib/mcp-server');

try {
  const config = configFromEnv(process.env);
  const server = createMcpServer(config);
  server.listen(config.port, config.host, function () {
    console.log(JSON.stringify({
      time: new Date().toISOString(),
      message: 'vibe-xbox-connector bereit',
      transport: 'loopback-http',
      port: config.port,
      xboxConfigured: Boolean(config.wdp.host),
      allowWrites: config.allowWrites
    }));
  });
} catch (err) {
  console.error(safeText((err && err.message) || err, [process.env.XBOX_CONNECTOR_TOKEN, process.env.XBOX_PASS], 500));
  process.exitCode = 1;
}
