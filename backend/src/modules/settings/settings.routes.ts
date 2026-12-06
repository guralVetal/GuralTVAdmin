import { Router } from 'express';
import type { Ctx } from '../../context.js';
import { parse, user } from '../../middleware/http.js';
import { monitoringSettingsSchema } from './settings.service.js';

export function settingsRoutes(ctx: Ctx) {
  const r = Router();
  r.get('/', (_req, res) => {
    res.json({
      ...ctx.settings.get(),
      github: {
        owner: ctx.config.github.owner,
        repo: ctx.config.github.repo,
        branch: ctx.config.github.branch,
        rawPrefix: ctx.config.github.rawPrefix,
        tokenConfigured: !!ctx.config.github.token, // never the token itself
        repoUrl: ctx.client.repoUrl,
      },
      admin: { username: ctx.config.admin.username },
      monitorPrivateNetworks: ctx.config.monitor.allowPrivateNetworks,
    });
  });
  r.put('/monitoring', (req, res) => {
    const patch = parse(monitoringSettingsSchema.partial(), req.body);
    const next = ctx.settings.updateMonitoring(patch);
    ctx.audit.record({ user: user(req), action: 'settings.updated', targetType: 'settings', status: 'info', after: patch });
    res.json(next);
  });
  return r;
}
