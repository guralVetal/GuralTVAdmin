import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Tiny JSON-file "database" for admin operational state (draft, audit log, monitoring results,
 * settings). Writes are atomic (temp file + rename) and synchronous, so a crash never leaves a
 * half-written file. Suitable for a single-admin deployment.
 */
export class JsonStore<T> {
  private value: T;
  private readonly file: string;

  constructor(dir: string, name: string, private readonly fallback: () => T) {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, name);
    this.value = this.load();
  }

  private load(): T {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as T;
    } catch {
      return this.fallback();
    }
  }

  get(): T {
    return this.value;
  }

  set(value: T): void {
    this.value = value;
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  update(fn: (v: T) => T | void): T {
    const next = fn(this.value);
    this.set(next === undefined ? this.value : next);
    return this.value;
  }
}

/** Serialises async operations (publish, refresh) so they never interleave. */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<R>(fn: () => Promise<R>): Promise<R> {
    const result = this.tail.then(fn, fn);
    this.tail = result.catch(() => undefined);
    return result;
  }
}
