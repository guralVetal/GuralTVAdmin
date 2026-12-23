import './loadEnv.js';
import { loadConfig } from './config/env.js';
import { createApp, createContext } from './app.js';
import { logger } from './lib/logger.js';
import { OctokitCatalogClient } from './modules/github/client.js';

const config = loadConfig();
logger.setLevel(config.logLevel);

if (!config.admin.passwordHash) logger.warn('ADMIN_PASSWORD_HASH is not set: login is disabled until it is configured');
if (!config.github.token) logger.warn('GITHUB_TOKEN is not set: the catalog can be read but not published');

const client = new OctokitCatalogClient({ ...config.github });
const ctx = createContext(config, client);
const app = createApp(ctx);

const server = app.listen(config.port, () => {
  logger.info('GuralTV Admin backend listening', { port: config.port, repo: client.repoUrl, branch: config.github.branch });
});

ctx.catalog
  .ensureLoaded()
  .catch((e) => logger.warn('initial catalog load failed', { error: (e as Error).message }))
  .finally(() => ctx.botStatus.start());
ctx.monitoring.start();

function shutdown(signal: string) {
  logger.info('shutting down', { signal });
  ctx.monitoring.stop();
  ctx.botStatus.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
