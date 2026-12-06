import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Local development: read backend/.env (or ENV_FILE) if it exists. Variables already set in the
// environment win, so Docker/systemd configuration is never overridden.
const file = resolve(process.env.ENV_FILE ?? '.env');
if (existsSync(file)) process.loadEnvFile(file);
