const { assertDisposableDatabase } = require('./disposable-database.cjs');

/** @description Validate the local target before Playwright starts a server. */
function crmE2eEnvironment(env) {
  assertDisposableDatabase(env);
  const port = Number(env.E2E_CRM_PORT);
  if (!/^\d+$/.test(env.E2E_CRM_PORT || '') || !Number.isInteger(port)
      || port < 1024 || port > 65535 || port === 3000 || port === 3001) {
    throw new Error('E2E_CRM_PORT must identify a dedicated local port.');
  }
  return { port, baseURL: 'http://127.0.0.1:' + port };
}

module.exports = { crmE2eEnvironment };
