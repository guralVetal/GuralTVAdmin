import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().positive().default(4100),
  DATA_DIR: z.string().default('./data'),
  TRUST_PROXY: z.string().default('loopback'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  ADMIN_USERNAME: z.string().min(1).default('admin'),
  ADMIN_PASSWORD_HASH: z.string().optional(),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  COOKIE_SECURE: z.string().optional(),

  GITHUB_OWNER: z.string().min(1).default('guralVetal'),
  GITHUB_REPOSITORY: z.string().min(1).default('iptv-playlists'),
  GITHUB_BRANCH: z.string().min(1).default('main'),
  /** Branch where the stream-check bot publishes its results; 'none' = do not read them. */
  GITHUB_STATUS_BRANCH: z.string().min(1).default('status'),
  GITHUB_TOKEN: z.string().optional(),
  GITHUB_TOKEN_FILE: z.string().optional(),
  GITHUB_COMMITTER_NAME: z.string().optional(),
  GITHUB_COMMITTER_EMAIL: z.string().optional(),
  CATALOG_RAW_PREFIX: z.string().optional(),

  MONITOR_ALLOW_PRIVATE_NETWORKS: bool(false),
  PLAYER_PROXY: bool(true),
  PLAYER_PROXY_MAX_STREAMS: z.coerce.number().int().min(1).max(200).default(24),
  /** Comma-separated Radio Browser API origins; empty = discover them via DNS (recommended). */
  RADIO_BROWSER_SERVERS: z.string().optional().default(''),
  /** Short links to playlist URLs written to manifest.json (`shortUrl`): isgd or none. */
  SHORTLINK_PROVIDER: z.enum(['isgd', 'none']).default('isgd'),
});

export type Config = ReturnType<typeof loadConfig>;

function readSecret(value: string | undefined, file: string | undefined): string | undefined {
  if (file) {
    try {
      return readFileSync(file, 'utf8').trim() || undefined;
    } catch {
      throw new Error(`Cannot read secret file ${file}`);
    }
  }
  return value?.trim() || undefined;
}

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env) {
  // Empty values (e.g. `CATALOG_RAW_PREFIX=` copied from .env.example) mean "not set".
  const env = Object.fromEntries(Object.entries(rawEnv).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const e = schema.parse(env);
  const production = e.NODE_ENV === 'production';
  const passwordHash = readSecret(e.ADMIN_PASSWORD_HASH, env.ADMIN_PASSWORD_HASH_FILE);
  const rawPrefix = e.CATALOG_RAW_PREFIX ?? `https://raw.githubusercontent.com/${e.GITHUB_OWNER}/${e.GITHUB_REPOSITORY}/${e.GITHUB_BRANCH}/`;
  if (!/^https:\/\/[^/]+\/.*\/$/.test(rawPrefix)) throw new Error('CATALOG_RAW_PREFIX must be an https:// URL ending with "/"');
  return {
    production,
    port: e.PORT,
    dataDir: path.resolve(e.DATA_DIR),
    trustProxy: e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
    admin: {
      username: e.ADMIN_USERNAME,
      passwordHash,
    },
    session: {
      ttlMs: e.SESSION_TTL_HOURS * 3600_000,
      cookieSecure: e.COOKIE_SECURE === undefined ? production : ['1', 'true', 'yes'].includes(e.COOKIE_SECURE.toLowerCase()),
    },
    github: {
      owner: e.GITHUB_OWNER,
      repo: e.GITHUB_REPOSITORY,
      branch: e.GITHUB_BRANCH,
      statusBranch: e.GITHUB_STATUS_BRANCH === 'none' ? null : e.GITHUB_STATUS_BRANCH,
      token: readSecret(e.GITHUB_TOKEN, e.GITHUB_TOKEN_FILE),
      committer:
        e.GITHUB_COMMITTER_NAME && e.GITHUB_COMMITTER_EMAIL
          ? { name: e.GITHUB_COMMITTER_NAME, email: e.GITHUB_COMMITTER_EMAIL }
          : undefined,
      rawPrefix,
    },
    monitor: {
      allowPrivateNetworks: e.MONITOR_ALLOW_PRIVATE_NETWORKS,
    },
    player: {
      proxy: e.PLAYER_PROXY,
      maxStreams: e.PLAYER_PROXY_MAX_STREAMS,
    },
    shortLinks: {
      provider: e.SHORTLINK_PROVIDER,
    },
    radioBrowser: {
      servers: e.RADIO_BROWSER_SERVERS.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean),
    },
  };
}
