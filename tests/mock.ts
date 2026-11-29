import { createHash } from 'node:crypto';
import { marker, markerPath } from '../src/lib/format.ts';

const root = '/repos/test-user/notebook';
function hash(value: string) {
  return createHash('sha1').update(value).digest('hex');
}
function blobHash(text: string) {
  return hash('blob ' + Buffer.byteLength(text) + '\0' + text);
}

export class GitHubMock {
  files = new Map<string, string>();
  modes = new Map<string, string>();
  calls: { route: string; method: string; body?: Record<string, string>; token?: string }[] = [];
  private = false;
  hasBranch = false;
  fail?: { route: string; method?: string; status: number; headers?: Record<string, string> };
  activeBlobs = 0;
  peakBlobs = 0;
  blobDelay = 0;
  branch = 'main';
  serial = 0;
  #commits = new Map<string, Map<string, string>>();
  #trees = new Map<string, Map<string, string>>();
  #blobs = new Map<string, string>();

  change(path: string, content: string) {
    this.files.set(path, content);
    this.hasBranch = true;
    this.serial++;
  }

  seed(notes: Record<string, string> = {}) {
    this.change(markerPath, marker);
    this.change('tags.json', '{"by me":"Written by me.","ideas":"Things to explore.","later":"Consider later."}');
    for (const [path, body] of Object.entries(notes)) this.change(path, body);
    return this;
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://api.github.com' || !url.pathname.startsWith(root)) {
      throw new Error('Unexpected API destination');
    }
    const route = url.pathname.slice(root.length) + url.search;
    const method = init?.method ?? 'GET';
    const token = new Headers(init?.headers).get('Authorization') ?? undefined;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    this.calls.push({ route, method, body, token });
    const ok = (data: unknown, status = 200) => Response.json(data, { status });
    const failure = (status: number, headers?: Record<string, string>) =>
      Response.json({ message: 'Untrusted server text' }, { status, headers });

    if (this.fail && route === this.fail.route && (!this.fail.method || method === this.fail.method)) {
      return failure(this.fail.status, this.fail.headers);
    }
    if (this.private && !token) return failure(404);
    if (route === '') return ok({ private: this.private, default_branch: this.branch, size: this.files.size });
    if (route === '/branches?per_page=1') return ok(this.hasBranch ? [{ name: this.branch }] : []);
    if (route === '/tags?per_page=1') return ok([]);
    if (route === '/git/ref/heads/' + this.branch) {
      if (!this.hasBranch) return failure(409);
      const revision = hash('commit ' + this.serial);
      this.#commits.set(revision, new Map(this.files));
      return ok({ ref: 'refs/heads/' + this.branch, object: { type: 'commit', sha: revision } });
    }
    if (route.startsWith('/git/commits/')) {
      const revision = route.split('/').at(-1)!;
      const files = this.#commits.get(revision);
      if (!files) return failure(404);
      const tree = hash('tree ' + revision);
      this.#trees.set(tree, files);
      return ok({ sha: revision, tree: { sha: tree } });
    }
    if (route.startsWith('/git/trees/')) {
      const tree = route.split('/').at(-1)!;
      const files = this.#trees.get(tree);
      if (!files) return failure(404);
      return ok({
        sha: tree, truncated: false,
        tree: [...files].map(([path, text]) => {
          const sha = blobHash(text);
          this.#blobs.set(sha, text);
          return { path, type: 'blob', mode: this.modes.get(path) ?? '100644', sha };
        })
      });
    }
    if (route.startsWith('/git/blobs/')) {
      const sha = route.split('/').at(-1)!;
      const text = this.#blobs.get(sha);
      if (text === undefined) return failure(404);
      this.activeBlobs++;
      this.peakBlobs = Math.max(this.peakBlobs, this.activeBlobs);
      if (this.blobDelay) await new Promise(resolve => setTimeout(resolve, this.blobDelay));
      this.activeBlobs--;
      return ok({ sha, encoding: 'base64', content: Buffer.from(text).toString('base64') });
    }
    if (route.startsWith('/contents/')) {
      if (!token) return failure(403);
      const path = decodeURIComponent(route.slice('/contents/'.length));
      const before = this.files.get(path);
      if (body.sha !== (before === undefined ? undefined : blobHash(before))) {
        return failure(before !== undefined && !body.sha ? 422 : 409);
      }
      const commit = { sha: hash('commit ' + (this.serial + 1)) };
      if (method === 'DELETE') {
        this.files.delete(path);
        this.serial++;
        return ok({ commit, content: null });
      }
      if (method === 'PUT') {
        const text = Buffer.from(body.content, 'base64').toString('utf8');
        this.change(path, text);
        return ok({ commit, content: { path, sha: blobHash(text) } }, before === undefined ? 201 : 200);
      }
    }
    return failure(404);
  };
}
