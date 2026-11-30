import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { chromium } from 'playwright';
import { GitHubMock } from './mock.ts';

const prefix = '/githago/';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
let browser;
let url;
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (!path.startsWith(prefix)) {
    response.writeHead(404).end();
    return;
  }
  const relative = path.slice(prefix.length) || 'index.html';
  const contentType = mime[extname(relative)];
  try {
    const file = resolve('dist', relative);
    if (!file.startsWith(resolve('dist') + '/') || !contentType) throw new Error('Invalid path');
    response.writeHead(200, { 'Content-Type': contentType }).end(await readFile(file));
  } catch {
    response.writeHead(404).end();
  }
});

before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + server.address().port + prefix;
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
});
after(async () => {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
});

async function setup(t, mock, mobile = false) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 375, height: 812 } : { width: 1280, height: 800 },
    isMobile: mobile, hasTouch: mobile, colorScheme: mobile ? 'dark' : 'light',
    permissions: ['clipboard-read', 'clipboard-write']
  });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.text().includes('Content Security Policy')) errors.push(message.text());
  });
  let externalCalls = 0;
  await page.route('**/*', async route => {
    const request = route.request();
    if (request.url().startsWith(url)) return route.continue();
    if (!request.url().startsWith('https://api.github.com/')) {
      externalCalls++;
      return route.abort();
    }
    const result = await mock.fetch(request.url(), {
      method: request.method(), headers: await request.allHeaders(), body: request.postData()
    });
    await route.fulfill({
      status: result.status,
      headers: { ...Object.fromEntries(result.headers), 'Access-Control-Allow-Origin': '*' },
      body: await result.text()
    });
  });
  await page.goto(url);
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  assert.match(csp, /connect-src https:\/\/api\.github\.com;/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  return { page, checkErrors() { assert.deepEqual(errors, []); assert.equal(externalCalls, 0); } };
}

async function chooseRepository(page) {
  await page.getByLabel('GitHub repository URL').fill('https://github.com/test-user/notebook');
  await page.getByRole('button', { name: 'Continue' }).click();
}

test('desktop production build browses a public notebook, copies aggregate and makes zero browsing requests', async t => {
  const mock = new GitHubMock().seed({
    'a.txt': 'Tags: ideas, by me\n\nAlpha\n<img src=x onerror=alert(1)>',
    'b.txt': 'Tags: ideas\n\nBeta',
    'c.txt': 'Tags: later\n\nGamma'
  });
  const { page, checkErrors } = await setup(t, mock);
  await chooseRepository(page);
  await page.getByRole('button', { name: 'Open public read-only' }).click();
  await page.getByRole('heading', { name: 'Notes', exact: true }).waitFor();
  const reads = mock.calls.length;
  assert.equal(await page.getByRole('button', { name: 'New note' }).count(), 0);
  await page.locator('summary').getByText('Tag filters').press('Space');
  await page.getByRole('checkbox', { name: 'ideas', exact: true }).check();
  const notesView = page.getByRole('radio', { name: 'Notes', exact: true });
  await notesView.focus();
  await notesView.press('ArrowRight');
  assert.equal(await page.getByRole('radio', { name: 'Aggregate' }).isChecked(), true);
  const output = 'Alpha\n<img src=x onerror=alert(1)>\n\n---\n\nBeta';
  assert.equal(await page.locator('.aggregate').textContent(), output);
  assert.equal(await page.locator('img').count(), 0);
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), output);
  await page.getByRole('button', { name: 'Use boolean query' }).click();
  await page.getByRole('textbox', { name: 'Boolean tag query' }).fill('ideas AND NOT "by me"');
  assert.equal(await page.locator('.aggregate').textContent(), 'Beta');
  await page.getByRole('searchbox', { name: 'Search notes' }).fill('Gamma');
  await page.getByText('No matching notes').waitFor();
  await page.getByRole('searchbox', { name: 'Search notes' }).clear();
  await notesView.check();
  const noteRow = page.getByRole('button', { name: 'Open b.txt' });
  await noteRow.click();
  await page.getByRole('dialog').getByText('Beta').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Save note' }).count(), 0);
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await noteRow.evaluate(element => document.activeElement === element), true);
  await page.getByRole('button', { name: 'Tag definitions' }).click();
  await page.getByText('Written by me.').waitFor();
  assert.equal(mock.calls.length, reads);
  assert.ok(mock.calls.every(call => call.method === 'GET' && !call.token));
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.getByRole('status').getByText('Notebook refreshed.').waitFor();
  assert.deepEqual(mock.calls.slice(reads).map(call => call.route), ['', '/git/ref/heads/main']);
  checkErrors();
});

test('mobile dark build initializes, writes notes and tag definitions, retains drafts on conflict and disconnects', async t => {
  const mock = new GitHubMock();
  mock.private = true;
  const { page, checkErrors } = await setup(t, mock, true);
  await chooseRepository(page);
  await page.getByLabel('Personal access token', { exact: true }).fill('mock-browser-token');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('heading', { name: 'Initialize this notebook?' }).waitFor();
  assert.ok(mock.calls.every(call => call.method === 'GET'));
  await page.getByRole('button', { name: 'Initialize notebook' }).click();
  await page.getByRole('heading', { name: 'No notes yet' }).waitFor();
  assert.equal(await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.evaluate(() => localStorage.getItem('githago.v1.remembered-token')), null);
  await page.getByRole('button', { name: 'Tag definitions' }).click();
  await page.getByRole('button', { name: 'New tag' }).click();
  await page.getByRole('textbox', { name: 'Tag name' }).fill('by me');
  await page.getByRole('textbox', { name: 'Description' }).fill('My own notes.');
  await page.getByRole('button', { name: 'Save tag' }).click();
  await page.getByText('My own notes.').waitFor();
  await page.getByRole('button', { name: 'New note', exact: true }).click();
  await page.getByRole('textbox', { name: 'Note text' }).fill('Café\n\nFirst draft.');
  await page.getByRole('dialog').getByRole('checkbox', { name: 'by me' }).check();
  await page.getByRole('button', { name: 'Save note' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(mock.files.get('café.txt'), 'Tags: by me\n\nCafé\n\nFirst draft.');
  await page.getByRole('button', { name: 'by me My own notes.' }).click();
  assert.equal(await page.getByRole('textbox', { name: 'Tag name' }).isDisabled(), true);
  assert.equal(await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('navigation', { name: 'Notebook' }).getByRole('button', { name: 'Notes', exact: true }).click();
  await page.getByRole('button', { name: 'Open café.txt' }).click();
  const editor = page.getByRole('textbox', { name: 'Note text' });
  await editor.fill('Café\n\nUncommitted draft.');
  mock.change('café.txt', 'Tags: by me\n\nCafé\n\nRemote edits.');
  await page.getByRole('button', { name: 'Save note' }).click();
  await page.getByRole('alert').getByText('GitHub reported a conflict.', { exact: false }).waitFor();
  assert.equal(await editor.inputValue(), 'Café\n\nUncommitted draft.');
  assert.match(mock.files.get('café.txt'), /Remote edits/);
  await page.getByRole('dialog').getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.getByText('Review the current version', { exact: false }).waitFor();
  assert.equal(await editor.inputValue(), 'Café\n\nUncommitted draft.');
  await page.getByRole('button', { name: 'Keep draft and use current revision' }).click();
  await page.getByRole('button', { name: 'Save note' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.match(mock.files.get('café.txt'), /Uncommitted draft/);
  await page.getByRole('button', { name: 'Open café.txt' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  assert.equal(await cancel.evaluate(element => document.activeElement === element), true);
  await cancel.click();
  assert.ok(mock.files.has('café.txt'));
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm deletion' }).click();
  await page.getByRole('heading', { name: 'No notes yet' }).waitFor();
  assert.equal(mock.files.has('café.txt'), false);
  await page.getByRole('button', { name: 'Tag definitions' }).click();
  await page.getByRole('button', { name: 'by me My own notes.' }).click();
  await page.getByRole('textbox', { name: 'Tag name' }).fill('authored');
  await page.getByRole('textbox', { name: 'Description' }).fill('Notes I authored.');
  await page.getByRole('button', { name: 'Save tag' }).click();
  await page.getByRole('button', { name: 'authored Notes I authored.' }).click();
  assert.deepEqual(JSON.parse(mock.files.get('tags.json')), { authored: 'Notes I authored.' });
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm deletion' }).click();
  await page.getByRole('heading', { name: 'No tags yet' }).waitFor();
  assert.deepEqual(JSON.parse(mock.files.get('tags.json')), {});
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm disconnect' }).click();
  await page.getByRole('heading', { name: 'Connect a notebook' }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('githago.v1.connection')), null);
  checkErrors();
});

test('expired remembered token can be replaced without losing a draft', async t => {
  const mock = new GitHubMock().seed({ 'a.txt': 'Tags:\n\nInitial' });
  mock.private = true;
  const { page, checkErrors } = await setup(t, mock);
  await chooseRepository(page);
  await page.getByLabel('Personal access token', { exact: true }).fill('mock-token-old');
  await page.getByRole('checkbox', { name: 'Remember token on this device' }).check();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('button', { name: 'Open a.txt' }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Open a.txt' }).click();
  await page.getByRole('textbox', { name: 'Note text' }).fill('My local draft');
  mock.fail = { route: '/contents/a.txt', status: 401 };
  await page.getByRole('button', { name: 'Save note' }).click();
  await page.getByText('GitHub rejected the token.', { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('githago.v1.remembered-token')), null);
  assert.equal(mock.files.get('a.txt'), 'Tags:\n\nInitial');
  mock.fail = undefined;
  await page.getByRole('button', { name: 'Replace token' }).click();
  await page.getByLabel('Replace personal access token').fill('mock-token-new');
  await page.getByRole('checkbox', { name: 'Remember token on this device' }).uncheck();
  await page.getByRole('button', { name: 'Connect token' }).click();
  const editor = page.getByRole('textbox', { name: 'Note text' });
  await editor.waitFor();
  assert.equal(await editor.inputValue(), 'My local draft');
  await page.getByRole('button', { name: 'Save note' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(mock.files.get('a.txt'), 'Tags:\n\nMy local draft');
  assert.equal(mock.calls.at(-1).token, 'Bearer mock-token-new');
  assert.equal(await page.evaluate(() => localStorage.getItem('githago.v1.remembered-token')), null);
  checkErrors();
});
