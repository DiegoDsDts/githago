import test from 'node:test';
import assert from 'node:assert/strict';
import { Notebook, GitHubError, type Snapshot } from '../src/lib/github.ts';
import { markerPath } from '../src/lib/format.ts';
import { aggregate, parseQuery, selectNotes } from '../src/lib/query.ts';
import { GitHubMock } from './mock.ts';

function connect(mock: GitHubMock, token = 'mock-token') {
  return new Notebook({ owner: 'test-user', repo: 'notebook', token, remember: false }, mock.fetch);
}
async function ready(client: Notebook, previous?: Snapshot): Promise<Snapshot> {
  const opened = await client.open(previous);
  assert.equal(opened.kind, 'ready');
  return opened.snapshot;
}

test('detects an empty repository and initializes the actual default branch idempotently', async () => {
  const mock = new GitHubMock();
  mock.branch = 'notes/default';
  const client = connect(mock);
  assert.deepEqual(await client.open(), { kind: 'empty', branch: 'notes/default' });
  assert.equal(mock.calls.filter(call => call.method === 'PUT').length, 0);
  const snapshot = await client.initialize();
  assert.equal(snapshot.branch, 'notes/default');
  assert.deepEqual(snapshot.notes, []);
  assert.deepEqual(await client.initialize(), snapshot);
  const writes = mock.calls.filter(call => call.method === 'PUT');
  assert.deepEqual(writes.map(call => call.route), ['/contents/.githago.json', '/contents/tags.json']);
  assert.equal(writes[0].body?.branch, undefined);
  assert.equal(writes[1].body?.branch, 'notes/default');
});

test('recovers after an interrupted initialization and preserves existing metadata', async () => {
  const mock = new GitHubMock();
  const client = connect(mock);
  mock.fail = { route: '/contents/tags.json', method: 'PUT', status: 503 };
  await assert.rejects(client.initialize(), { status: 503 });
  const marker = mock.files.get(markerPath);
  assert.equal((await client.open()).kind, 'incomplete');
  mock.fail = undefined;
  await client.initialize();
  assert.equal(mock.files.get(markerPath), marker);
  assert.equal(mock.calls.filter(call => call.route === '/contents/.githago.json').length, 1);
});

test('a missing ref in a nonempty repository is not treated as an empty repository', async () => {
  const mock = new GitHubMock().seed();
  mock.fail = { route: '/git/ref/heads/main', status: 404 };
  await assert.rejects(connect(mock).open(), { status: 404 });
  assert.ok(mock.calls.every(call => call.method === 'GET'));
});

test('reads a fixed revision, limits blob concurrency and skips downloads for an unchanged revision', async () => {
  const notes = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['note-' + i + '.txt', 'Tags: ideas\n\nEntry ' + i]));
  const mock = new GitHubMock().seed(notes);
  mock.blobDelay = 5;
  const client = connect(mock);
  const snapshot = await ready(client);
  assert.equal(snapshot.notes.length, 12);
  assert.equal(mock.peakBlobs, 4);
  const count = mock.calls.length;
  selectNotes(snapshot.notes, 'Entry', parseQuery('ideas'), 'title');
  aggregate(snapshot.notes);
  assert.equal(mock.calls.length, count);
  assert.equal(await ready(client, snapshot), snapshot);
  assert.deepEqual(mock.calls.slice(count).map(call => call.route), ['', '/git/ref/heads/main']);
  mock.change('note-5.txt', 'Tags: ideas\n\nChanged');
  const next = await ready(client, snapshot);
  assert.equal(next.notes.find(note => note.path === 'note-5.txt')?.body, 'Changed');
  assert.equal(next.notes.find(note => note.path === 'note-0.txt'), snapshot.notes.find(note => note.path === 'note-0.txt'));
});

test('reads public notebooks without credentials and blocks all writes in anonymous mode', async () => {
  const mock = new GitHubMock().seed({ 'a.txt': 'Tags:\n\nHello' });
  const client = connect(mock, '');
  const snapshot = await ready(client);
  await assert.rejects(client.saveNote(snapshot, 'Never written', []), /token/);
  await assert.rejects(client.deleteNote(snapshot, snapshot.notes[0]), /token/);
  await assert.rejects(client.saveDefinitions(snapshot, new Map()), /token/);
  await assert.rejects(client.initialize(), /token/);
  assert.ok(mock.calls.every(call => call.method === 'GET' && !call.token));
  mock.private = true;
  await assert.rejects(client.open(), { status: 404 });
  assert.equal((await ready(connect(mock))).notes.length, 1);
});

test('creates, updates and deletes notes with Contents API, preserving UTF-8 and original SHAs', async () => {
  const mock = new GitHubMock().seed({ 'a.txt': 'Tags:\n\nA' });
  const client = connect(mock);
  const snapshot = await ready(client);
  const note = await client.saveNote(snapshot, 'A\n\n☀️ Café', ['by me']);
  assert.equal(note.path, 'a-2.txt');
  assert.equal(mock.files.get(note.path), 'Tags: by me\n\nA\n\n☀️ Café');
  assert.equal(mock.calls.at(-1)?.body?.sha, undefined);
  const updated = await client.saveNote(snapshot, 'Different first line', [], note);
  assert.equal(updated.path, note.path);
  assert.equal(mock.calls.at(-1)?.body?.sha, note.sha);
  await client.deleteNote(snapshot, updated);
  assert.equal(mock.calls.at(-1)?.method, 'DELETE');
  assert.equal(mock.calls.at(-1)?.body?.sha, updated.sha);
  assert.equal(mock.files.has(note.path), false);
  assert.equal(mock.files.get('a.txt'), 'Tags:\n\nA');
});

test('does not overwrite concurrent creates, edits, deletes, or tag changes', async () => {
  const mock = new GitHubMock().seed({ 'a.txt': 'Tags:\n\nInitial' });
  const client = connect(mock);
  const before = await ready(client);
  mock.change('new.txt', 'Tags:\n\nNew remote');
  await assert.rejects(client.saveNote(before, 'New', []), { status: 422 });
  mock.change('a.txt', 'Tags: ideas\n\nRemote update');
  await assert.rejects(client.saveNote(before, 'Local draft', [], before.notes[0]), { status: 409 });
  await assert.rejects(client.deleteNote(before, before.notes[0]), { status: 409 });
  assert.equal(mock.files.get('a.txt'), 'Tags: ideas\n\nRemote update');
  assert.equal(mock.files.get('new.txt'), 'Tags:\n\nNew remote');
  assert.equal(before.notes[0].body, 'Initial');
  const definitions = new Map(before.definitions);
  definitions.delete('ideas');
  await assert.rejects(client.saveDefinitions(before, definitions), /used by a note/);
  mock.change('tags.json', '{"ideas":"Remote description"}');
  await assert.rejects(client.saveDefinitions(before, new Map([...before.definitions, ['ideas', 'Local']])), { status: 409 });
  assert.equal(mock.files.get('tags.json'), '{"ideas":"Remote description"}');
});

test('rejects malformed, unsupported and unsafe repositories without writing anything', async () => {
  for (const path of ['folder/note.txt', 'README.md', 'link.txt', 'note.txt', markerPath, 'tags.json']) {
    const mock = new GitHubMock().seed();
    mock.change(path, path === markerPath ? '{"version":2}' : 'malformed');
    if (path === 'link.txt') mock.modes.set(path, '120000');
    await assert.rejects(connect(mock).open(), /notebook format|incompatible notebook/i);
    assert.ok(mock.calls.every(call => call.method === 'GET'));
  }
});

test('classifies auth, permission, rate-limit and network failures without exposing server text or tokens', async () => {
  const mock = new GitHubMock().seed();
  const client = connect(mock);
  for (const [status, options, message] of [
    [401, {}, /rejected the token/],
    [403, {}, /denied access/],
    [403, { 'x-ratelimit-remaining': '0' }, /request limit/],
    [404, {}, /find or grant access/],
    [429, {}, /request limit/]
  ] as const) {
    mock.fail = { route: '', status, headers: options };
    await assert.rejects(client.open(), issue => issue instanceof GitHubError && message.test(issue.message) &&
      !issue.message.includes('mock-token') && !issue.message.includes('Untrusted'));
  }
  await assert.rejects(new Notebook({ owner: 'test-user', repo: 'notebook', token: 'mock-token', remember: false },
    async () => { throw new Error('mock-token'); }).open(), /Could not reach GitHub/);
});
