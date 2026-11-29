export const markerPath = '.githago.json';
export const tagsPath = 'tags.json';
export const marker = '{\n  "version": 1\n}\n';

export interface Note {
  path: string;
  sha: string;
  tags: string[];
  body: string;
}
export type Definitions = Map<string, string>;

export function validTag(name: string): boolean {
  return Boolean(name) && name === name.trim() && !/[,\p{Cc}\p{Cs}]/u.test(name);
}

export function validNotePath(path: string): boolean {
  return path.endsWith('.txt') && path.length > 4 &&
    !/[\/\\\p{Cc}\p{Cs}]/u.test(path);
}

function hasRepeatedKeys(text: string, count: number): boolean {
  // The caller has already parsed a flat JSON object. Match complete JSON strings,
  // including escaped quotes, so colons inside descriptions do not count as keys.
  return Array.from(text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g))
    .filter(match => match[1]).length !== count;
}

export function validateMarker(text: string): void {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || !('version' in value) ||
      value.version !== 1 || Object.keys(value).length !== 1 || hasRepeatedKeys(text, 1)) {
    throw new Error('Unsupported notebook format. Githago supports version 1.');
  }
}

export function parseDefinitions(text: string): Definitions {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a JSON object of tag descriptions.');
  }

  const definitions: Definitions = new Map();
  for (const [name, description] of Object.entries(value)) {
    if (!validTag(name) || typeof description !== 'string') {
      throw new Error('Each tag must have a valid name and a plain-text description.');
    }
    definitions.set(name, description);
  }
  if (hasRepeatedKeys(text, definitions.size)) throw new Error('Tag names must be unique.');
  return definitions;
}

export function serializeDefinitions(definitions: Definitions): string {
  return JSON.stringify(Object.fromEntries(definitions), null, 2) + '\n';
}

export function parseNote(path: string, sha: string, text: string): Note {
  if (!validNotePath(path)) throw new Error('Invalid note filename.');
  const header = /^Tags:([^\r\n]*)\r?\n\r?\n/.exec(text);
  if (!header) throw new Error('Expected a Tags: header followed by a blank line.');
  const value = header[1].trim();
  const tags = value ? value.split(',').map(tag => tag.trim()) : [];
  if (tags.some(tag => !validTag(tag)) || new Set(tags).size !== tags.length) {
    throw new Error('Invalid or repeated tag in the note header.');
  }
  return { path, sha, tags, body: text.slice(header[0].length) };
}

export function serializeNote(body: string, tags: string[]): string {
  if (tags.some(tag => !validTag(tag)) || new Set(tags).size !== tags.length) {
    throw new Error('Invalid or repeated note tag.');
  }
  return 'Tags:' + (tags.length ? ' ' + tags.join(', ') : '') + '\n\n' + body;
}

export function noteLabel(note: Pick<Note, 'path' | 'body'>): string {
  const firstLine = note.body.trim().split(/\r?\n/, 1)[0];
  if (!firstLine) return note.path.slice(0, -4);
  return firstLine.length > 85 ? firstLine.slice(0, 85) + '…' : firstLine;
}

export function nextNotePath(body: string, occupied: Iterable<string>): string {
  const firstLine = body.trim().split(/\r?\n/, 1)[0];
  const normalized = firstLine.toLowerCase().normalize('NFC')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-').replace(/^-+|-+$/g, '');
  const stem = Array.from(normalized).slice(0, 50).join('').replace(/-+$/, '') || 'note';
  const names = new Set(Array.from(occupied, path => path.toLowerCase().normalize('NFC')));
  let path = stem + '.txt';
  for (let suffix = 2; names.has(path); suffix++) path = stem + '-' + suffix + '.txt';
  return path;
}
