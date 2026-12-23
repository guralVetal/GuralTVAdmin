import express from 'express';
import type { Config } from './config/env.js';
import type { Ctx } from './context.js';
import { requireAuth } from './middleware/auth.js';
import { errorHandler } from './middleware/http.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { LoginLimiter, SessionStore } from './modules/auth/sessions.js';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { categoryRoutes } from './modules/categories/categories.routes.js';
import { CategoriesService } from './modules/categories/categories.service.js';
import { entryRoutes } from './modules/channels/channels.routes.js';
import { dashboardRoutes } from './modules/dashboard/dashboard.routes.js';
import type { CatalogRepoClient } from './modules/github/client.js';
import { githubRoutes } from './modules/github/github.routes.js';
import { AuditLog } from './modules/history/audit.js';
import { historyRoutes } from './modules/history/history.routes.js';
import { BotStatusService } from './modules/monitoring/botStatus.js';
import { monitoringRoutes } from './modules/monitoring/monitoring.routes.js';
import { MonitoringService } from './modules/monitoring/monitoring.service.js';
import { notificationRoutes } from './modules/notifications/notifications.routes.js';
import { Notifications } from './modules/notifications/notifications.js';
import { playlistRoutes } from './modules/playlists/playlists.routes.js';
import { PublishingService } from './modules/publishing/publishing.service.js';
import { playerRoutes } from './modules/player/player.routes.js';
import { searchRoutes } from './modules/search.routes.js';
import { settingsRoutes } from './modules/settings/settings.routes.js';
import { SettingsService } from './modules/settings/settings.service.js';
import type { checkStream } from './modules/monitoring/checker.js';
import { createShortLinkProvider, type ShortLinkProvider } from './lib/shortLinks.js';
import { ShortLinkService } from './modules/shortlinks/shortLinks.service.js';

export function createContext(
  config: Config,
  client: CatalogRepoClient,
  checker?: typeof checkStream,
  shortLinkProvider: ShortLinkProvider | null = createShortLinkProvider(config.shortLinks.provider),
): Ctx {
  const audit = new AuditLog(config.dataDir);
  const notifications = new Notifications(config.dataDir);
  const settings = new SettingsService(config.dataDir);
  const catalog = new CatalogService(config.dataDir, client, audit, config.github.rawPrefix);
  const categories = new CategoriesService(catalog, audit);
  const shortLinks = new ShortLinkService(catalog, shortLinkProvider);
  const publishing = new PublishingService(config.dataDir, catalog, client, audit, notifications, shortLinks);
  const botStatus = new BotStatusService(config.dataDir, client, catalog, config.github.statusBranch);
  const monitoring = new MonitoringService(config.dataDir, catalog, settings, notifications, config.monitor.allowPrivateNetworks, checker, botStatus);
  return {
    config,
    sessions: new SessionStore(config.session.ttlMs),
    limiter: new LoginLimiter(),
    client,
    audit,
    notifications,
    settings,
    catalog,
    categories,
    publishing,
    monitoring,
    botStatus,
    shortLinks,
  };
}

export function createApp(ctx: Ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', ctx.config.trustProxy);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Import endpoints accept larger bodies and parse them themselves.
  const json = express.json({ limit: '1mb' });
  app.use((req, res, next) => (/^\/api\/playlists\/import(\/preview)?$/.test(req.path) ? next() : json(req, res, next)));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', catalogLoaded: ctx.catalog.loaded, time: new Date().toISOString() });
  });

  app.use('/api/auth', authRoutes(ctx));

  const auth = requireAuth(ctx.sessions);
  app.use('/api/dashboard', auth, dashboardRoutes(ctx));
  app.use('/api/channels', auth, entryRoutes(ctx, 'TV'));
  app.use('/api/radio', auth, entryRoutes(ctx, 'RADIO'));
  app.use('/api/categories', auth, categoryRoutes(ctx));
  app.use('/api/playlists', auth, playlistRoutes(ctx));
  app.use('/api/monitoring', auth, monitoringRoutes(ctx));
  app.use('/api/github', auth, githubRoutes(ctx));
  app.use('/api/history', auth, historyRoutes(ctx));
  app.use('/api/notifications', auth, notificationRoutes(ctx));
  app.use('/api/settings', auth, settingsRoutes(ctx));
  app.use('/api/search', auth, searchRoutes(ctx));
  app.use('/api/play', auth, playerRoutes(ctx));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Unknown API endpoint' } });
  });
  app.use(errorHandler);
  return app;
}
