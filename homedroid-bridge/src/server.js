'use strict';

const { createAudit } = require('./audit');
const { fromEnv } = require('./config');
const { invalid } = require('./errors');
const { createHttpServer } = require('./http-server');
const { createFilesModule } = require('./modules/files');
const { createRegistry } = require('./registry');

function createApplication(config) {
  if (!config.auditPath) throw invalid('auditPath must not be empty');
  const registry = createRegistry([createFilesModule()]);
  const audit = createAudit(config.auditPath);
  const server = createHttpServer(config, registry, audit);
  return { server, registry, audit };
}

if (require.main === module) {
  try {
    const config = fromEnv(process.env);
    const application = createApplication(config);
    application.server.listen(config.port, config.host, () => {
      console.log(new Date().toISOString() + ' homedroid-bridge auf ' + config.host + ':' + config.port + ', Roots: ' + Object.keys(config.roots).join(', '));
    });
    const shutdown = () => application.server.close(() => { process.exitCode = 0; });
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  } catch (err) {
    console.error(new Date().toISOString() + ' Bridge-Start fehlgeschlagen: ' + String(err.message || err).slice(0, 300));
    process.exitCode = 1;
  }
}

module.exports = { createApplication };
