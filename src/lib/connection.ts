export interface Connection {
  owner: string;
  repo: string;
  token: string;
  remember: boolean;
}
const configKey = 'githago.v1.connection';
const tokenKey = 'githago.v1.remembered-token';

export function parseRepository(input: string): { owner: string; repo: string } {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9_.-]{1,100})\/?$/i
    .exec(input.trim());
  const owner = match?.[1];
  const repo = match?.[2].replace(/\.git$/i, '');
  if (!owner || !repo || repo === '.' || repo === '..') {
    throw new Error('Enter a GitHub repository URL such as https://github.com/owner/notebook.');
  }
  return { owner, repo };
}

export function repositoryUrl(connection: Pick<Connection, 'owner' | 'repo'>): string {
  return 'https://github.com/' + connection.owner + '/' + connection.repo;
}

export function tokenUrl(owner: string): string {
  const query = new URLSearchParams({ name: 'Githago', contents: 'write', target_name: owner });
  return 'https://github.com/settings/personal-access-tokens/new?' + query;
}

export function readConnection(storage: Storage): Connection | null {
  try {
    const raw = JSON.parse(storage.getItem(configKey) ?? 'null');
    if (!raw || typeof raw.url !== 'string' || typeof raw.authorized !== 'boolean') return null;
    const repository = parseRepository(raw.url);
    const token = raw.authorized ? storage.getItem(tokenKey) ?? '' : '';
    return { ...repository, token, remember: Boolean(token) };
  } catch {
    return null;
  }
}

export function hasSavedAuthorization(storage: Storage): boolean {
  try {
    return JSON.parse(storage.getItem(configKey) ?? 'null')?.authorized === true;
  } catch {
    return false;
  }
}

export function forgetToken(storage: Storage): void {
  storage.removeItem(tokenKey);
}

export function saveConnection(storage: Storage, connection: Connection): void {
  forgetToken(storage);
  storage.setItem(configKey, JSON.stringify({
    url: repositoryUrl(connection), authorized: Boolean(connection.token)
  }));
  if (connection.remember && connection.token) storage.setItem(tokenKey, connection.token);
}

export function disconnect(storage: Storage): void {
  forgetToken(storage);
  storage.removeItem(configKey);
}
