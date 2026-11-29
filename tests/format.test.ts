import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNote, serializeNote, nextNotePath, parseDefinitions, serializeDefinitions, validateMarker, validNotePath } from '../src/lib/format.ts';
import { aggregate, parseQuery, selectNotes, visualQuery } from '../src/lib/query.ts';
import { parseRepository, readConnection, saveConnection, disconnect, hasSavedAuthorization, tokenUrl } from '../src/lib/connection.ts';

test('UTF-8 note bodies round-trip with punctuation, original whitespace, and newlines', () => {
  const body = '\n\ufeffCafé ☕️\r\n\n你好 / <script> & "quotes"\n\n';
  const tags = ['by me', 'écriture', '日本語', '"quote"'];
  const file = serializeNote(body, tags);
  assert.deepEqual(parseNote('café.txt', 'sha', file), { path: 'café.txt', sha: 'sha', tags, body });
  assert.equal(parseNote('a.txt', 'sha', 'Tags:\r\n\r\n' + body).body, body);
  assert.equal(serializeNote('', []), 'Tags:\n\n');
  for (const invalid of ['test', 'Tags: ideas\nbody', 'Tags: a, a\n\n', 'Tags: a,,b\n\n', 'Tags: a\u0000\n\n']) {
    assert.throws(() => parseNote('a.txt', 'sha', invalid));
  }
});

test('validates paths and skips case and Unicode filename collisions', () => {
  for (const path of ['../note.txt', 'a/note.txt', 'a\\note.txt', 'bad\u0000.txt', '.txt', 'a.md']) {
    assert.equal(validNotePath(path), false);
  }
  assert.equal(nextNotePath('Café!\nLater', ['CAFE\u0301.txt', 'café-2.txt']), 'café-3.txt');
  assert.equal(nextNotePath('💭', ['note.txt']), 'note-2.txt');
});

test('validates markers and flat tag definitions, including duplicate and prototype keys', () => {
  validateMarker('{"version":1}');
  for (const invalid of ['{"version":2}', '{"version":"1"}', '{"version":1,"extra":true}', '{"version":1,"version":1}']) {
    assert.throws(() => validateMarker(invalid));
  }
  const definitions = parseDefinitions('{"__proto__":"Value with : and \\"quotes\\"","by me":"Définition"}');
  assert.equal(definitions.get('__proto__'), 'Value with : and "quotes"');
  assert.deepEqual(parseDefinitions(serializeDefinitions(definitions)), definitions);
  for (const invalid of ['null', '[]', '{"bad,tag":"a"}', '{"a":2}', '{"a":"x","\\u0061":"y"}', '{"a\\u0000":"v"}']) {
    assert.throws(() => parseDefinitions(invalid));
  }
});

test('parses boolean precedence, groups, escaped names and operator names', () => {
  const matches = (query: string, ...tags: string[]) => parseQuery(query)(new Set(tags));
  assert.ok(matches('ideas OR art AND NOT "by me"', 'ideas', 'by me'));
  assert.ok(!matches('(ideas OR art) AND NOT "by me"', 'ideas', 'by me'));
  assert.ok(matches('NOT NOT "by me" AND (art OR ideas)', 'art', 'by me'));
  assert.ok(matches(visualQuery(['a "quote" \\', 'OR', '(x)'], 'OR'), 'a "quote" \\'));
  assert.ok(matches('"AND"', 'AND'));
  assert.ok(matches('', 'anything'));
  for (const invalid of ['ideas art', '(ideas', 'OR art', 'ideas AND', '"unclosed', '()', 'ideas)', '"bad\\q"']) {
    assert.throws(() => parseQuery(invalid));
  }
});

test('combines full-text search and filtering and aggregates exactly the same ordered bodies', () => {
  const notes = [
    parseNote('z.txt', 'sha', 'Tags: art\n\nBeta\nCafe\u0301\n'),
    parseNote('b.txt', 'sha', 'Tags: art, by me\n\nAlpha\nCafé'),
    parseNote('a.txt', 'sha', 'Tags: ideas\n\nCafe')
  ];
  const list = selectNotes(notes, 'CAFÉ', parseQuery('art'), 'title');
  assert.deepEqual(list.map(note => note.path), ['b.txt', 'z.txt']);
  assert.equal(aggregate(list), 'Alpha\nCafé\n\n---\n\nBeta\nCafe\u0301\n');
  assert.deepEqual(selectNotes(notes, 'CAFÉ', parseQuery('art AND NOT "by me"'), 'filename').map(note => note.path), ['z.txt']);
  assert.equal(aggregate([]), '');
});

test('restricts repository URLs and keeps the token in memory unless explicitly remembered', () => {
  assert.deepEqual(parseRepository('https://github.com/Test-User/Notebook.git/'), { owner: 'Test-User', repo: 'Notebook' });
  for (const url of ['http://github.com/a/b', 'https://github.com.evil/a/b', 'https://u@github.com/a/b', 'https://github.com/a/..', 'https://github.com/a/b?token=x', 'https://github.com/a/b/issues']) {
    assert.throws(() => parseRepository(url));
  }
  assert.equal(new URL(tokenUrl('test-user')).searchParams.get('target_name'), 'test-user');
  const storage = new class {
    map = new Map<string, string>();
    getItem(key: string) { return this.map.get(key) ?? null; }
    setItem(key: string, value: string) { this.map.set(key, value); }
    removeItem(key: string) { this.map.delete(key); }
  }() as unknown as Storage;
  const config = { owner: 'test-user', repo: 'notebook', token: 'mock-token', remember: false };
  saveConnection(storage, config);
  assert.equal(readConnection(storage)?.token, '');
  assert.equal(hasSavedAuthorization(storage), true);
  saveConnection(storage, { ...config, remember: true });
  assert.equal(readConnection(storage)?.token, 'mock-token');
  disconnect(storage);
  assert.equal(readConnection(storage), null);
});
