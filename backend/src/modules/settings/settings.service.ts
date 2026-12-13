import { z } from 'zod';
import { JsonStore } from '../../lib/store.js';

export const monitoringSettingsSchema = z.object({
  enabled: z.boolean(),
  intervalMinutes: z.number().int().min(5).max(7 * 24 * 60),
  concurrency: z.number().int().min(1).max(20),
  timeoutMs: z.number().int().min(2000).max(60000),
  retries: z.number().int().min(0).max(3),
  perHostDelayMs: z.number().int().min(0).max(10000),
});

export type MonitoringSettings = z.infer<typeof monitoringSettingsSchema>;

export interface AppSettings {
  monitoring: MonitoringSettings;
}

export const DEFAULT_SETTINGS: AppSettings = {
  monitoring: { enabled: false, intervalMinutes: 60, concurrency: 4, timeoutMs: 10000, retries: 1, perHostDelayMs: 2000 },
};

export class SettingsService {
  private store: JsonStore<AppSettings>;
  private listeners: ((s: AppSettings) => void)[] = [];

  constructor(dataDir: string) {
    this.store = new JsonStore<AppSettings>(dataDir, 'settings.json', () => structuredClone(DEFAULT_SETTINGS));
  }

  get(): AppSettings {
    const s = this.store.get();
    return { monitoring: { ...DEFAULT_SETTINGS.monitoring, ...s.monitoring } };
  }

  updateMonitoring(patch: Partial<MonitoringSettings>): AppSettings {
    const next = { ...this.get(), monitoring: monitoringSettingsSchema.parse({ ...this.get().monitoring, ...patch }) };
    this.store.set(next);
    this.listeners.forEach((l) => l(next));
    return next;
  }

  onChange(l: (s: AppSettings) => void) {
    this.listeners.push(l);
  }
}
