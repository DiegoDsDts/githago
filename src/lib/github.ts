import {
  markerPath, tagsPath, marker, validNotePath, validateMarker, parseDefinitions, parseNote,
  serializeDefinitions, serializeNote, nextNotePath, type Definitions, type Note
} from './format.ts';
import type { Connection } from './connection.ts';

export class GitHubError extends Error {
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

export interface Snapshot {
  branch: string;
  revision: string;
  tagsSha: string;
  definitions: Definitions;
  notes: Note[];
}
type OpenResult = { kind: 'ready'; snapshot: Snapshot } |
  { kind: 'empty' | 'incomplete'; branch: string };

interface Entry {
  path: string;
  sha: string;
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('GitHub returned an invalid response.');
  }
  return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('GitHub returned an invalid list.');
  return value;
}

function sha(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) {
    throw new Error('GitHub returned an invalid Git object ID.');
  }
  return value;
}

function branchName(value: unknown): string {
  if (typeof value !== 'string' || !value || /\.\.|[\s\p{Cc}~^:?*\[\\]|@\{/u.test(value) ||
      value.endsWith('.') || value.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    throw new Error('GitHub returned an invalid default branch.');
  }
  return value;
}

function encode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x4000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
  }
  return btoa(binary);
}

function decode(text: string): string {
  const binary = atob(text);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
}

export function isConflict(error: unknown): boolean {
  return error instanceof GitHubError && (error.status === 409 || error.status === 422);
}

export class Notebook {
  readonly #root: string;
  readonly #token: string;
  readonly #request: typeof fetch;

  constructor(connection: Connection, request: typeof fetch = (input, init) => globalThis.fetch(input, init)) {
    this.#root = '/repos/' + encodeURIComponent(connection.owner) + '/' + encodeURIComponent(connection.repo);
    this.#token = connection.token;
    this.#request = request;
  }

  get readOnly(): boolean {
    return !this.#token;
  }

  async #call(path: string, method = 'GET', body?: object): Promise<unknown> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (this.#token) headers.Authorization = 'Bearer ' + this.#token;
    if (body) headers['Content-Type'] = 'application/json';

    let response: Response;
    try {
      response = await this.#request('https://api.github.com' + this.#root + path, {
        method, headers, body: body && JSON.stringify(body),
        credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer'
      });
    } catch {
      throw new GitHubError('Could not reach GitHub. Check your connection and try again.');
    }
    if (!response.ok) {
      const status = response.status;
      if (status === 429 || (status === 403 &&
          (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))) {
        throw new GitHubError('GitHub’s request limit was reached. Try again later.', 429);
      }
      const messages: Record<number, string> = {
        401: 'GitHub rejected the token. Replace it in Settings.',
        403: 'GitHub denied access. Check the token, repository permissions, and branch protection.',
        404: 'GitHub could not find or grant access to this repository or file.',
        409: 'GitHub reported a conflict. Refresh and review any changes before retrying.',
        422: 'GitHub rejected the change. Refresh and check for a file conflict or branch restriction.'
      };
      throw new GitHubError(messages[status] ?? ('GitHub returned an error (' + status + '). Try again.'), status);
    }
    try {
      return await response.json();
    } catch {
      throw new GitHubError('GitHub returned an unreadable response. Refresh before retrying a change.');
    }
  }

  async #head(branch: string): Promise<string> {
    const ref = branch.split('/').map(encodeURIComponent).join('/');
    const result = object(await this.#call('/git/ref/heads/' + ref));
    if (result.ref !== 'refs/heads/' + branch) throw new Error('GitHub returned a different branch.');
    const target = object(result.object);
    if (target.type !== 'commit') throw new Error('The default branch does not point to a commit.');
    return sha(target.sha);
  }

  async #tree(revision: string): Promise<Entry[]> {
    const commit = object(await this.#call('/git/commits/' + revision));
    if (sha(commit.sha) !== revision) throw new Error('GitHub returned a different commit.');
    const treeSha = sha(object(commit.tree).sha);
    const result = object(await this.#call('/git/trees/' + treeSha));
    if (sha(result.sha) !== treeSha || result.truncated !== false) {
      throw new Error('GitHub did not return the complete notebook tree.');
    }
    const seen = new Set<string>();
    return list(result.tree).map(value => {
      const entry = object(value);
      const path = entry.path;
      if (typeof path !== 'string' || entry.type !== 'blob' || entry.mode !== '100644' ||
          (path !== markerPath && path !== tagsPath && !validNotePath(path))) {
        throw new Error('Incompatible notebook. The root must contain only regular note and metadata files.');
      }
      if (seen.has(path)) throw new Error('GitHub returned a duplicate file.');
      seen.add(path);
      return { path, sha: sha(entry.sha) };
    });
  }

  async #blob(entry: Entry): Promise<string> {
    const response = object(await this.#call('/git/blobs/' + entry.sha));
    if (sha(response.sha) !== entry.sha || response.encoding !== 'base64' ||
        typeof response.content !== 'string') {
      throw new Error('GitHub returned invalid file content.');
    }
    try {
      return decode(response.content);
    } catch {
      throw new Error('The notebook contains a file that is not valid UTF-8 text.');
    }
  }

  async open(previous?: Snapshot): Promise<OpenResult> {
    const repository = object(await this.#call(''));
    if (typeof repository.private !== 'boolean') throw new Error('GitHub returned invalid repository metadata.');
    if (this.readOnly && repository.private) throw new Error('A private notebook requires a token.');
    const branch = branchName(repository.default_branch);
    let revision: string;
    try {
      revision = await this.#head(branch);
    } catch (error) {
      if (!(error instanceof GitHubError) || ![404, 409].includes(error.status)) throw error;
      const branches = list(await this.#call('/branches?per_page=1'));
      if (branches.length) throw error;
      const tags = list(await this.#call('/tags?per_page=1'));
      if (tags.length || repository.size !== 0) throw error;
      return { kind: 'empty', branch };
    }
    if (previous?.revision === revision && previous.branch === branch) {
      return { kind: 'ready', snapshot: previous };
    }

    const entries = await this.#tree(revision);
    if (!entries.length) return { kind: 'empty', branch };
    const markerEntry = entries.find(entry => entry.path === markerPath);
    if (!markerEntry) throw new Error('Incompatible notebook. The .githago.json marker is missing.');
    validateMarker(await this.#blob(markerEntry));

    const tagsEntry = entries.find(entry => entry.path === tagsPath);
    if (!tagsEntry) {
      if (entries.length === 1) return { kind: 'incomplete', branch };
      throw new Error('Incompatible notebook. The tags.json file is missing.');
    }
    let definitions: Definitions;
    try {
      definitions = previous?.tagsSha === tagsEntry.sha ? previous.definitions :
        parseDefinitions(await this.#blob(tagsEntry));
    } catch (error) {
      if (error instanceof GitHubError) throw error;
      throw new Error('Incompatible notebook. tags.json must contain valid tag definitions.');
    }

    const noteEntries = entries.filter(entry => validNotePath(entry.path));
    const existing = new Map(previous?.notes.map(note => [note.path, note]));
    const notes: Note[] = [];
    let cursor = 0;
    let failure: unknown;
    await Promise.all(Array.from({ length: Math.min(4, noteEntries.length) }, async () => {
      while (cursor < noteEntries.length && !failure) {
        const index = cursor++;
        const entry = noteEntries[index];
        const note = existing.get(entry.path);
        try {
          notes[index] = note?.sha === entry.sha ? note :
            parseNote(entry.path, entry.sha, await this.#blob(entry));
        } catch (error) {
          failure ??= error instanceof GitHubError ? error :
            new Error('Incompatible notebook. Invalid note format in ' + entry.path + '.');
        }
      }
    }));
    if (failure) throw failure;
    return { kind: 'ready', snapshot: { branch, revision, tagsSha: tagsEntry.sha, definitions, notes } };
  }

  #requireWrite(): void {
    if (this.readOnly) throw new Error('Connect with a token to make changes.');
  }

  async #put(path: string, text: string, message: string, branch?: string, originalSha?: string): Promise<string> {
    this.#requireWrite();
    const response = object(await this.#call('/contents/' + encodeURIComponent(path), 'PUT', {
      message, content: encode(text), branch, sha: originalSha
    }));
    const content = object(response.content);
    if (content.path !== path) throw new Error('GitHub returned a different file. Refresh before retrying.');
    sha(object(response.commit).sha);
    return sha(content.sha);
  }

  async initialize(): Promise<Snapshot> {
    this.#requireWrite();
    let current = await this.open();
    if (current.kind === 'empty') {
      // Omitting the branch lets GitHub create its configured default branch on the first commit.
      await this.#put(markerPath, marker, 'Initialize Githago notebook');
      current = await this.open();
    }
    if (current.kind === 'incomplete') {
      await this.#put(tagsPath, '{}\n', 'Initialize tag definitions', current.branch);
      current = await this.open();
    }
    if (current.kind !== 'ready') throw new Error('The notebook could not be initialized. Reconnect to retry.');
    return current.snapshot;
  }

  async saveNote(snapshot: Snapshot, body: string, tags: string[], original?: Note): Promise<Note> {
    this.#requireWrite();
    const added = tags.filter(tag => !original?.tags.includes(tag));
    if (added.length) {
      const latest = await this.open(snapshot);
      if (latest.kind !== 'ready' || latest.snapshot.branch !== snapshot.branch ||
          added.some(tag => !latest.snapshot.definitions.has(tag))) {
        throw new GitHubError('Tag definitions changed. Refresh and review the note’s tags.', 409);
      }
    }
    const path = original?.path ?? nextNotePath(body, snapshot.notes.map(note => note.path));
    if (!validNotePath(path)) throw new Error('Invalid note filename.');
    const message = (original ? 'Update ' : 'Add ') + path;
    const blob = await this.#put(path, serializeNote(body, tags), message, snapshot.branch, original?.sha);
    return { path, sha: blob, body, tags: [...tags] };
  }

  async deleteNote(snapshot: Snapshot, note: Note): Promise<void> {
    this.#requireWrite();
    if (!validNotePath(note.path)) throw new Error('Invalid note filename.');
    const response = object(await this.#call('/contents/' + encodeURIComponent(note.path), 'DELETE', {
      message: 'Delete ' + note.path, sha: note.sha, branch: snapshot.branch
    }));
    sha(object(response.commit).sha);
  }

  async saveDefinitions(snapshot: Snapshot, definitions: Definitions): Promise<string> {
    this.#requireWrite();
    const removed = [...snapshot.definitions.keys()].filter(tag => !definitions.has(tag));
    if (removed.length) {
      const latest = await this.open(snapshot);
      if (latest.kind !== 'ready' || latest.snapshot.branch !== snapshot.branch ||
          latest.snapshot.tagsSha !== snapshot.tagsSha) {
        throw new GitHubError('Tag definitions changed. Refresh and review them.', 409);
      }
      if (latest.snapshot.notes.some(note => note.tags.some(tag => removed.includes(tag)))) {
        throw new Error('A tag used by a note cannot be renamed or deleted.');
      }
    }
    return this.#put(tagsPath, serializeDefinitions(definitions), 'Update tag definitions', snapshot.branch, snapshot.tagsSha);
  }
}
