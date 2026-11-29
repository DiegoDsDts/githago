import { noteLabel, type Note } from './format.ts';

type Token = { kind: 'tag'; name: string } | { kind: 'AND' | 'OR' | 'NOT' | '(' | ')' };
type Predicate = (tags: Set<string>) => boolean;
const always = () => true;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /\s+|[()]|"(?:[^"\\]|\\["\\])*"|[^\s()"]+/y;
  while (pattern.lastIndex < source.length) {
    const match = pattern.exec(source);
    if (!match) throw new Error('Check the quotation marks and escapes.');
    const word = match[0];
    if (!word.trim()) continue;
    const keyword = word.toUpperCase();
    if (keyword === 'AND' || keyword === 'OR' || keyword === 'NOT' ||
        keyword === '(' || keyword === ')') {
      tokens.push({ kind: keyword });
    } else {
      const name = word.startsWith('"') ? word.slice(1, -1).replace(/\\(["\\])/g, '$1') : word;
      if (!name) throw new Error('A tag name cannot be empty.');
      tokens.push({ kind: 'tag', name });
    }
  }
  return tokens;
}

export function parseQuery(source: string): Predicate {
  if (source.length > 4096) throw new Error('The query is too long.');
  const tokens = tokenize(source);
  let index = 0;

  function take(kind: Token['kind']): boolean {
    if (tokens[index]?.kind !== kind) return false;
    index++;
    return true;
  }

  function atom(depth: number): Predicate {
    if (depth > 64) throw new Error('The query is nested too deeply.');
    if (take('NOT')) {
      const child = atom(depth + 1);
      return tags => !child(tags);
    }
    if (take('(')) {
      const child = or(depth + 1);
      if (!take(')')) throw new Error('Expected a closing parenthesis.');
      return child;
    }
    const token = tokens[index++];
    if (token?.kind !== 'tag') throw new Error('Expected a tag, NOT, or an opening parenthesis.');
    return tags => tags.has(token.name);
  }

  function and(depth: number): Predicate {
    const children = [atom(depth)];
    while (take('AND')) children.push(atom(depth));
    return tags => children.every(child => child(tags));
  }

  function or(depth: number): Predicate {
    const children = [and(depth)];
    while (take('OR')) children.push(and(depth));
    return tags => children.some(child => child(tags));
  }

  if (!tokens.length) return always;
  const predicate = or(0);
  if (index < tokens.length) throw new Error('Expected AND or OR between terms.');
  return predicate;
}

export function visualQuery(tags: string[], operator: 'AND' | 'OR'): string {
  return tags.map(tag => '"' + tag.replace(/["\\]/g, '\\$&') + '"').join(' ' + operator + ' ');
}

export function selectNotes(notes: Note[], search: string, predicate: Predicate, sort: 'title' | 'filename'): Note[] {
  const term = search.trim().toLowerCase().normalize('NFC');
  return notes.filter(note => {
    const searchable = (note.body + '\n' + note.path).toLowerCase().normalize('NFC');
    return (!term || searchable.includes(term)) && predicate(new Set(note.tags));
  }).sort((a, b) => {
    const comparison = sort === 'title' ? noteLabel(a).localeCompare(noteLabel(b)) : 0;
    return comparison || a.path.localeCompare(b.path) || (a.path < b.path ? -1 : Number(a.path > b.path));
  });
}

export function aggregate(notes: Note[]): string {
  return notes.map(note => note.body).join('\n\n---\n\n');
}
