import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Runs the catalog's own CI check (tools/update_manifest.py --check) on a set of files. */
export function pythonCheck(files: Record<string, string>): { ok: boolean; output: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'gtv-catalog-'));
  for (const [p, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    writeFileSync(path.join(dir, p), content);
  }
  mkdirSync(path.join(dir, 'tools'), { recursive: true });
  copyFileSync(fileURLToPath(new URL('../fixtures/update_manifest.py', import.meta.url)), path.join(dir, 'tools/update_manifest.py'));
  try {
    const output = execFileSync('python3', ['-I', 'tools/update_manifest.py', '--check'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
    return { ok: true, output };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { ok: false, output: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}
