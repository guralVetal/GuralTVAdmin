import { Octokit } from '@octokit/rest';
import { AppError, conflict } from '../../lib/errors.js';

export interface CommitInfo {
  sha: string;
  message: string;
  author: string;
  date: string;
  url: string;
  files?: { filename: string; status: string; additions: number; deletions: number }[];
}

export interface FileChange {
  path: string;
  /** null deletes the file. */
  content: string | null;
}

/** Operations the admin needs from the catalog repository. Implemented with Octokit; faked in tests. */
export interface CatalogRepoClient {
  readonly configured: boolean;
  readonly repoUrl: string;
  readonly branch: string;
  getHead(): Promise<CommitInfo>;
  /** Commit another branch of the repository points to; null when there is no such branch. */
  branchHead(branch: string): Promise<string | null>;
  /** Text of the files at a commit; null for a file that does not exist. */
  readFiles(ref: string, paths: string[]): Promise<Record<string, string | null>>;
  /** Paths changed between two commits. */
  changedFiles(base: string, head: string): Promise<string[]>;
  /**
   * Creates ONE commit with all files on top of `parentSha` and fast-forwards the branch.
   * Throws a 409 STALE_BASE error if the branch moved (never force-pushes).
   */
  commitFiles(parentSha: string, files: FileChange[], message: string): Promise<CommitInfo>;
  listCommits(opts: { page: number; perPage: number; path?: string }): Promise<CommitInfo[]>;
  getCommit(sha: string): Promise<CommitInfo>;
}

export class GitHubError extends AppError {}

function wrap(e: unknown, what: string): never {
  if (e instanceof AppError) throw e;
  const status = (e as { status?: number }).status;
  const message = (e as Error).message ?? String(e);
  if (status === 401 || status === 403) {
    throw new GitHubError(502, 'GITHUB_AUTH', `GitHub refused access while trying to ${what} (HTTP ${status}). Check the token permissions.`);
  }
  if (status === 404) throw new GitHubError(502, 'GITHUB_NOT_FOUND', `GitHub: not found while trying to ${what}`);
  throw new GitHubError(502, 'GITHUB_ERROR', `GitHub error while trying to ${what}: ${message}`);
}

export class OctokitCatalogClient implements CatalogRepoClient {
  private octokit: Octokit;
  readonly configured: boolean;

  constructor(
    private readonly opts: {
      owner: string;
      repo: string;
      branch: string;
      token?: string;
      committer?: { name: string; email: string };
    },
  ) {
    this.configured = !!opts.token;
    this.octokit = new Octokit({ auth: opts.token, userAgent: 'guraltv-admin', log: { debug() {}, info() {}, warn() {}, error() {} } });
  }

  get branch() {
    return this.opts.branch;
  }

  get repoUrl() {
    return `https://github.com/${this.opts.owner}/${this.opts.repo}`;
  }

  private get base() {
    return { owner: this.opts.owner, repo: this.opts.repo };
  }

  private toInfo(c: {
    sha: string;
    html_url: string;
    commit: { message: string; author?: { name?: string; date?: string } | null };
    author?: { login?: string } | null;
    files?: { filename: string; status?: string; additions?: number; deletions?: number }[];
  }): CommitInfo {
    return {
      sha: c.sha,
      message: c.commit.message,
      author: c.author?.login ?? c.commit.author?.name ?? 'unknown',
      date: c.commit.author?.date ?? '',
      url: c.html_url,
      files: c.files?.map((f) => ({ filename: f.filename, status: f.status ?? 'modified', additions: f.additions ?? 0, deletions: f.deletions ?? 0 })),
    };
  }

  async getHead(): Promise<CommitInfo> {
    try {
      const { data } = await this.octokit.repos.getCommit({ ...this.base, ref: `heads/${this.opts.branch}` });
      return this.toInfo(data);
    } catch (e) {
      wrap(e, 'read the branch head');
    }
  }

  async branchHead(branch: string): Promise<string | null> {
    try {
      const { data } = await this.octokit.git.getRef({ ...this.base, ref: `heads/${branch}` });
      return data.object.sha;
    } catch (e) {
      if ((e as { status?: number }).status === 404) return null;
      wrap(e, `read the '${branch}' branch`);
    }
  }

  async readFiles(ref: string, paths: string[]): Promise<Record<string, string | null>> {
    try {
      const { data: commit } = await this.octokit.git.getCommit({ ...this.base, commit_sha: ref });
      const { data: tree } = await this.octokit.git.getTree({ ...this.base, tree_sha: commit.tree.sha, recursive: 'true' });
      const blobs = new Map(tree.tree.filter((t) => t.type === 'blob').map((t) => [t.path!, t.sha!]));
      const out: Record<string, string | null> = {};
      await Promise.all(
        paths.map(async (p) => {
          const sha = blobs.get(p);
          if (!sha) {
            out[p] = null;
            return;
          }
          const { data: blob } = await this.octokit.git.getBlob({ ...this.base, file_sha: sha });
          out[p] = Buffer.from(blob.content, blob.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
        }),
      );
      return out;
    } catch (e) {
      wrap(e, 'read catalog files');
    }
  }

  async changedFiles(base: string, head: string): Promise<string[]> {
    if (base === head) return [];
    try {
      const { data } = await this.octokit.repos.compareCommitsWithBasehead({ ...this.base, basehead: `${base}...${head}` });
      return (data.files ?? []).map((f) => f.filename);
    } catch (e) {
      wrap(e, 'compare commits');
    }
  }

  async commitFiles(parentSha: string, files: FileChange[], message: string): Promise<CommitInfo> {
    const head = await this.getHead();
    if (head.sha !== parentSha) {
      throw conflict('The catalog repository changed since your changes were based on it', { remoteSha: head.sha, baseSha: parentSha }, 'STALE_BASE');
    }
    try {
      const { data: parent } = await this.octokit.git.getCommit({ ...this.base, commit_sha: parentSha });
      const { data: tree } = await this.octokit.git.createTree({
        ...this.base,
        base_tree: parent.tree.sha,
        // A null sha removes the path from the tree (a deleted playlist file).
        tree: files.map((f) =>
          f.content === null
            ? { path: f.path, mode: '100644' as const, type: 'blob' as const, sha: null }
            : { path: f.path, mode: '100644' as const, type: 'blob' as const, content: f.content },
        ),
      });
      const { data: commit } = await this.octokit.git.createCommit({
        ...this.base,
        message,
        tree: tree.sha,
        parents: [parentSha],
        ...(this.opts.committer ? { author: this.opts.committer, committer: this.opts.committer } : {}),
      });
      try {
        await this.octokit.git.updateRef({ ...this.base, ref: `heads/${this.opts.branch}`, sha: commit.sha, force: false });
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status === 422 || status === 409) {
          throw conflict('The branch moved while publishing; nothing was changed', { commitSha: commit.sha }, 'STALE_BASE');
        }
        throw e;
      }
      return { sha: commit.sha, message, author: commit.author.name, date: commit.author.date, url: commit.html_url };
    } catch (e) {
      wrap(e, 'publish the commit');
    }
  }

  async listCommits(opts: { page: number; perPage: number; path?: string }): Promise<CommitInfo[]> {
    try {
      const { data } = await this.octokit.repos.listCommits({
        ...this.base,
        sha: this.opts.branch,
        page: opts.page,
        per_page: opts.perPage,
        ...(opts.path ? { path: opts.path } : {}),
      });
      return data.map((c) => this.toInfo(c));
    } catch (e) {
      wrap(e, 'list commits');
    }
  }

  async getCommit(sha: string): Promise<CommitInfo> {
    try {
      const { data } = await this.octokit.repos.getCommit({ ...this.base, ref: sha });
      return this.toInfo(data);
    } catch (e) {
      wrap(e, 'read a commit');
    }
  }
}
