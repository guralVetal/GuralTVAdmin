import { readFileSync } from 'node:fs';
import { conflict } from '../../src/lib/errors.js';
import type { CatalogRepoClient, CommitInfo, FileChange } from '../../src/modules/github/client.js';

interface Commit {
  sha: string;
  parent: string | null;
  files: Record<string, string>;
  message: string;
  date: string;
}

let counter = 0;
const nextSha = () => (++counter).toString(16).padStart(40, 'a');

/** In-memory Git repository implementing the client interface. */
export class FakeGitHub implements CatalogRepoClient {
  configured = true;
  repoUrl = 'https://github.com/test/iptv-playlists';
  branch = 'main';
  commits = new Map<string, Commit>();
  head: string;
  /** Other branches: name → commit. */
  branches = new Map<string, string>();
  failNextCommit: Error | null = null;

  constructor(files: Record<string, string>) {
    const sha = nextSha();
    this.commits.set(sha, { sha, parent: null, files, message: 'Initial', date: '2026-12-06T11:12:20Z' });
    this.head = sha;
  }

  static fromFixtures() {
    const f = (n: string) => readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8');
    return new FakeGitHub({
      'manifest.json': f('manifest.json'),
      'playlists/tv.m3u': f('tv.m3u'),
      'playlists/radio.m3u': f('radio.m3u'),
      'playlists/additional.m3u': f('additional.m3u'),
      'README.md': '# catalog\n',
    });
  }

  private info(c: Commit): CommitInfo {
    return { sha: c.sha, message: c.message, author: 'tester', date: c.date, url: `${this.repoUrl}/commit/${c.sha}` };
  }

  get files() {
    return this.commits.get(this.head)!.files;
  }

  async getHead() {
    return this.info(this.commits.get(this.head)!);
  }

  async branchHead(branch: string) {
    return this.branches.get(branch) ?? null;
  }

  /** Replaces a side branch with one parentless commit, the way the bot publishes its results. */
  pushBranch(branch: string, files: Record<string, string>) {
    const sha = nextSha();
    this.commits.set(sha, { sha, parent: null, files, message: 'Status', date: new Date().toISOString() });
    this.branches.set(branch, sha);
  }

  async readFiles(ref: string, paths: string[]) {
    const c = this.commits.get(ref);
    if (!c) throw new Error('unknown ref');
    return Object.fromEntries(paths.map((p) => [p, c.files[p] ?? null]));
  }

  async changedFiles(base: string, head: string) {
    const a = this.commits.get(base)!.files;
    const b = this.commits.get(head)!.files;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((p) => a[p] !== b[p]);
  }

  /** Simulates someone else pushing to the branch. */
  pushExternal(changes: Record<string, string>, message = 'External change') {
    const sha = nextSha();
    this.commits.set(sha, { sha, parent: this.head, files: { ...this.files, ...changes }, message, date: new Date().toISOString() });
    this.head = sha;
    return sha;
  }

  async commitFiles(parentSha: string, files: FileChange[], message: string) {
    if (this.failNextCommit) {
      const e = this.failNextCommit;
      this.failNextCommit = null;
      throw e;
    }
    if (parentSha !== this.head) throw conflict('stale', { remoteSha: this.head }, 'STALE_BASE');
    const sha = nextSha();
    const next = { ...this.files };
    for (const f of files) {
      if (f.content === null) delete next[f.path];
      else next[f.path] = f.content;
    }
    this.commits.set(sha, { sha, parent: parentSha, files: next, message, date: new Date().toISOString() });
    this.head = sha;
    return this.info(this.commits.get(sha)!);
  }

  async listCommits() {
    const out: CommitInfo[] = [];
    for (let c = this.commits.get(this.head); c; c = c.parent ? this.commits.get(c.parent) : undefined) out.push(this.info(c));
    return out;
  }

  async getCommit(sha: string) {
    return this.info(this.commits.get(sha)!);
  }
}
