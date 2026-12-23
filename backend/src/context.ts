import type { Config } from './config/env.js';
import type { SessionStore, LoginLimiter } from './modules/auth/sessions.js';
import type { CatalogService } from './modules/catalog/catalog.service.js';
import type { CategoriesService } from './modules/categories/categories.service.js';
import type { CatalogRepoClient } from './modules/github/client.js';
import type { AuditLog } from './modules/history/audit.js';
import type { BotStatusService } from './modules/monitoring/botStatus.js';
import type { MonitoringService } from './modules/monitoring/monitoring.service.js';
import type { Notifications } from './modules/notifications/notifications.js';
import type { PublishingService } from './modules/publishing/publishing.service.js';
import type { SettingsService } from './modules/settings/settings.service.js';
import type { ShortLinkService } from './modules/shortlinks/shortLinks.service.js';

export interface Ctx {
  config: Config;
  sessions: SessionStore;
  limiter: LoginLimiter;
  client: CatalogRepoClient;
  audit: AuditLog;
  notifications: Notifications;
  catalog: CatalogService;
  categories: CategoriesService;
  publishing: PublishingService;
  monitoring: MonitoringService;
  botStatus: BotStatusService;
  settings: SettingsService;
  shortLinks: ShortLinkService;
}
