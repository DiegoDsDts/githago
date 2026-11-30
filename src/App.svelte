<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Connect from './Connect.svelte';
  import Icon from './Icon.svelte';
  import { GitHubError, isConflict, Notebook } from './lib/github.ts';
  import type { Snapshot } from './lib/github.ts';
  import { disconnect, forgetToken, hasSavedAuthorization, readConnection, repositoryUrl, saveConnection, tokenUrl } from './lib/connection.ts';
  import type { Connection } from './lib/connection.ts';
  import { noteLabel, validTag } from './lib/format.ts';
  import type { Note } from './lib/format.ts';
  import { aggregate, parseQuery, selectNotes, visualQuery } from './lib/query.ts';

  interface Draft { original?: Note; body: string; tags: string[] }
  interface TagDraft { original?: string; originalSha: string; name: string; description: string }

  let connection = $state<Connection>();
  let api: Notebook | undefined;
  let snapshot = $state.raw<Snapshot>();
  let pending = $state<'' | 'empty' | 'incomplete'>('');
  let busy = $state(false);
  let loading = $state(true);
  let initialUrl = $state('');
  let resumeAuthorization = $state(false);
  let error = $state('');
  let feedback = $state('');
  let lastLoaded = $state<Date>();
  let expired = $state(false);

  let search = $state('');
  let view = $state<'notes' | 'aggregate'>('notes');
  let page = $state<'notes' | 'tags'>('notes');
  let sort = $state<'title' | 'filename'>('title');
  let advanced = $state(false);
  let expression = $state('');
  let selectedTags = $state<string[]>([]);
  let matchMode = $state<'AND' | 'OR'>('AND');

  let panel = $state<'' | 'note' | 'tag' | 'settings'>('');
  let dialog: HTMLDialogElement;
  let draft = $state<Draft>();
  let tagDraft = $state<TagDraft>();
  let confirmDelete = $state(false);
  let confirmDisconnect = $state(false);
  let reopeningPanel = $state<'' | 'note' | 'tag'>('');
  let replacement = $state('');
  let rememberReplacement = $state(false);
  let panelError = $state('');
  let conflict = $state(false);

  const readOnly = $derived(!connection?.token);
  const tags = $derived([...new Set([...snapshot?.definitions.keys() ?? [],
    ...snapshot?.notes.flatMap(note => note.tags) ?? []])].sort((a, b) => a.localeCompare(b)));
  const activeQuery = $derived(advanced ? expression : visualQuery(selectedTags, matchMode));
  const result = $derived.by(() => {
    try {
      return { notes: selectNotes(snapshot?.notes ?? [], search, parseQuery(activeQuery), sort), error: '' };
    } catch (issue) {
      return { notes: [], error: (issue as Error).message };
    }
  });
  const documentText = $derived(aggregate(result.notes));
  const liveNote = $derived(snapshot?.notes.find(note => note.path === draft?.original?.path));
  const staleNote = $derived(Boolean(draft?.original && liveNote?.sha !== draft.original.sha));
  const staleTag = $derived(Boolean(tagDraft && snapshot?.tagsSha !== tagDraft.originalSha));
  const tagUsage = $derived(tagDraft?.original ? snapshot?.notes.filter(note => note.tags.includes(tagDraft!.original!)).length ?? 0 : 0);
  const draftChanged = $derived(Boolean(draft && (draft.original ?
    draft.body !== draft.original.body || draft.tags.join(',') !== draft.original.tags.join(',') :
    draft.body || draft.tags.length)));
  const tagChanged = $derived(Boolean(tagDraft && (tagDraft.name !== (tagDraft.original ?? '') ||
    tagDraft.description !== (tagDraft.original ? snapshot?.definitions.get(tagDraft.original) ?? '' : ''))));

  $effect(() => {
    if (!draftChanged && !tagChanged) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });

  onMount(() => {
    const saved = readConnection(localStorage);
    if (saved) {
      initialUrl = repositoryUrl(saved);
      resumeAuthorization = hasSavedAuthorization(localStorage);
      if (!resumeAuthorization || saved.token) void connect(saved);
    }
    loading = false;
  });

  function rememberConnection(next: Connection) {
    try {
      saveConnection(localStorage, next);
    } catch {
      feedback = 'Browser storage is unavailable. This connection will only last until the page closes.';
    }
  }

  function describe(issue: unknown) {
    if (issue instanceof GitHubError && issue.status === 401) {
      expired = true;
      try { forgetToken(localStorage); } catch { /* Storage may be blocked. */ }
    }
    return issue instanceof Error ? issue.message : 'An unexpected error occurred. Try again.';
  }

  async function run(action: () => Promise<void>, inPanel = false) {
    if (busy) return;
    busy = true;
    error = '';
    panelError = '';
    feedback = '';
    try {
      await action();
    } catch (issue) {
      if (inPanel) {
        panelError = describe(issue);
        conflict = isConflict(issue) || (issue instanceof GitHubError && issue.status === 404);
      } else {
        error = describe(issue);
      }
    } finally {
      busy = false;
    }
  }

  function accept(next: Connection, client: Notebook, loaded: Snapshot) {
    connection = next;
    api = client;
    snapshot = loaded;
    lastLoaded = new Date();
    pending = '';
    expired = false;
    rememberConnection(next);
  }

  async function connect(next: Connection) {
    await run(async () => {
      const client = new Notebook(next);
      const result = await client.open();
      if (result.kind === 'ready') {
        accept(next, client, result.snapshot);
      } else {
        if (client.readOnly) throw new Error('Open an initialized public notebook or connect with a token to set up this repository.');
        connection = next;
        api = client;
        pending = result.kind;
      }
    });
  }

  async function initialize() {
    await run(async () => {
      if (connection && api) accept(connection, api, await api.initialize());
    });
  }

  function cancelConnection() {
    pending = '';
    connection = undefined;
    api = undefined;
    error = '';
  }

  async function refresh(inPanel = false) {
    await run(async () => {
      if (!api || !snapshot) return;
      const result = await api.open(snapshot);
      if (result.kind !== 'ready') throw new Error('The notebook is no longer initialized.');
      snapshot = result.snapshot;
      lastLoaded = new Date();
      conflict = false;
      feedback = 'Notebook refreshed.';
    }, inPanel);
  }

  async function showPanel(next: typeof panel) {
    panel = next;
    panelError = '';
    conflict = false;
    confirmDelete = false;
    await tick();
    if (!dialog.open) dialog.showModal();
    const target = dialog.querySelector<HTMLElement>('[data-focus]:not(:disabled)') ?? dialog.querySelector('h2');
    target?.focus();
  }

  async function setConfirmation(action: 'delete' | 'disconnect', open: boolean) {
    if (action === 'delete') confirmDelete = open;
    else confirmDisconnect = open;
    await tick();
    dialog.querySelector<HTMLElement>(open ? '[data-cancel-confirmation]' : '[data-destructive]')?.focus();
  }

  function closePanel() {
    if (busy) return;
    if ((draftChanged || tagChanged) && !window.confirm('Discard your unsaved changes?')) return;
    finishPanel();
  }

  function finishPanel() {
    dialog.close();
    panel = '';
    draft = undefined;
    tagDraft = undefined;
    replacement = '';
    reopeningPanel = '';
  }

  function openNote(note?: Note) {
    draft = { original: note, body: note?.body ?? '', tags: [...note?.tags ?? []] };
    void showPanel('note');
  }

  function openTag(name?: string) {
    if (!snapshot) return;
    tagDraft = { original: name && snapshot.definitions.has(name) ? name : undefined, originalSha: snapshot.tagsSha, name: name ?? '',
      description: name ? snapshot.definitions.get(name) ?? '' : '' };
    void showPanel('tag');
  }

  function openSettings() {
    reopeningPanel = panel === 'note' || panel === 'tag' ? panel : '';
    replacement = '';
    rememberReplacement = connection?.remember ?? false;
    confirmDisconnect = false;
    void showPanel('settings');
  }

  async function replaceToken(event: SubmitEvent) {
    event.preventDefault();
    if (!connection || !replacement.trim() || confirmDisconnect) return;
    const next = { ...connection, token: replacement.trim(), remember: rememberReplacement };
    await run(async () => {
      const client = new Notebook(next);
      const loaded = await client.open(snapshot);
      if (loaded.kind === 'ready') {
        accept(next, client, loaded.snapshot);
        if (reopeningPanel) {
          const previous = reopeningPanel;
          reopeningPanel = '';
          replacement = '';
          await showPanel(previous);
        } else finishPanel();
      } else throw new Error('The notebook is no longer initialized.');
    }, true);
  }

  function disconnectNotebook() {
    try { disconnect(localStorage); } catch { /* Local storage may be unavailable. */ }
    finishPanel();
    snapshot = undefined;
    connection = undefined;
    api = undefined;
    initialUrl = '';
    resumeAuthorization = false;
    search = '';
    page = 'notes';
    view = 'notes';
    advanced = false;
    expression = '';
    selectedTags = [];
    matchMode = 'AND';
    sort = 'title';
    lastLoaded = undefined;
    error = '';
    feedback = '';
    expired = false;
  }

  async function saveNote(event: SubmitEvent) {
    event.preventDefault();
    if (!draft || !api || !snapshot || staleNote || expired || confirmDelete) return;
    const { body, tags, original } = draft;
    const client = api;
    const before = snapshot;
    await run(async () => {
      const saved = await client.saveNote(before, body, tags, original);
      snapshot = { ...before, revision: '', notes: [...before.notes.filter(note => note.path !== saved.path), saved] };
      finishPanel();
      feedback = 'Note saved.';
    }, true);
  }

  async function removeNote() {
    if (!api || !snapshot || !draft?.original || staleNote || expired) return;
    const original = draft.original;
    const before = snapshot;
    const client = api;
    await run(async () => {
      await client.deleteNote(before, original);
      snapshot = { ...before, revision: '', notes: before.notes.filter(note => note.path !== original.path) };
      finishPanel();
      feedback = 'Note deleted.';
    }, true);
  }

  async function saveTag(event: Event, remove = false) {
    event.preventDefault();
    if (!snapshot || !api || !tagDraft || staleTag || expired || (confirmDelete && !remove)) return;
    const { name, description, original } = tagDraft;
    const before = snapshot;
    const client = api;
    await run(async () => {
      if (!remove && !validTag(name)) throw new Error('Enter a tag name without commas, control characters, or surrounding spaces.');
      if (!remove && name !== original && before.definitions.has(name)) throw new Error('That tag already exists.');
      if (tagUsage && (remove || name !== original)) throw new Error('A tag used by a note cannot be renamed or deleted.');
      const definitions = new Map(before.definitions);
      if (original) definitions.delete(original);
      if (!remove) definitions.set(name, description);
      const tagsSha = await client.saveDefinitions(before, definitions);
      if (original && (remove || original !== name)) selectedTags = selectedTags.flatMap(tag =>
        tag === original ? (remove ? [] : [name]) : [tag]);
      snapshot = { ...before, revision: '', tagsSha, definitions };
      finishPanel();
      feedback = remove ? 'Tag deleted.' : 'Tag saved.';
    }, true);
  }

  function toggle(items: string[], tag: string) {
    return items.includes(tag) ? items.filter(item => item !== tag) : [...items, tag];
  }

  function switchQuery() {
    if (!advanced) expression = visualQuery(selectedTags, matchMode);
    advanced = !advanced;
  }

  async function copyAggregate() {
    try {
      await navigator.clipboard.writeText(documentText);
      feedback = 'Document copied.';
    } catch {
      feedback = 'Clipboard access is unavailable. You can select and copy the document.';
    }
  }
</script>

{#if snapshot}<a class="skip-link" href="#main-content">Skip to content</a>{/if}
<header class="masthead">
  <div class="header-content">
    <div class="brand"><Icon name="book" size={20} /> Githago</div>
    {#if snapshot && connection}
      <a class="repo-link" href={repositoryUrl(connection)} target="_blank" rel="noreferrer">
        <span>{connection.owner}/{connection.repo}</span><Icon name="external" size={14} />
      </a>
      <div class="toolbar">
        <button class="quiet refresh" onclick={() => refresh()} disabled={busy} aria-label={busy ? 'Working…' : 'Refresh'} title="Refresh">
          <Icon name="refresh" size={18} /><span>{busy ? 'Working…' : 'Refresh'}</span>
        </button>
        <button class="quiet icon-button" onclick={openSettings} disabled={busy} aria-label="Settings" title="Settings"><Icon name="settings" size={20} /></button>
        {#if !readOnly}<button class="primary" onclick={() => openNote()} disabled={busy || expired}><Icon name="plus" size={18} /> New note</button>{/if}
      </div>
    {/if}
  </div>
</header>

{#if snapshot}
  <div class="workspace">
    <div class="workspace-bar">
      <nav aria-label="Notebook">
        <button aria-current={page === 'notes' ? 'page' : undefined} onclick={() => page = 'notes'}>Notes</button>
        <button aria-current={page === 'tags' ? 'page' : undefined} onclick={() => page = 'tags'}>Tag definitions</button>
      </nav>
      {#if readOnly}<span class="badge">Read-only</span>{/if}
    </div>

    <main id="main-content" class="main-content" tabindex="-1">
      {#if error}
        <div class="notice error banner" role="alert">
          <p>{error}</p>
          {#if expired}<button type="button" onclick={openSettings}>Replace token</button>{/if}
        </div>
      {/if}
      <p class="workspace-feedback" role="status">{feedback}</p>
      {#if page === 'notes'}
        <div class="section-heading">
          <h1>Notes</h1>
          <fieldset class="segmented">
            <legend class="sr-only">View</legend>
            <label><input type="radio" name="note-view" value="notes" bind:group={view} /> Notes</label>
            <label><input type="radio" name="note-view" value="aggregate" bind:group={view} /> Aggregate</label>
          </fieldset>
        </div>

        <label class="search">
          <Icon name="search" size={20} />
          <input type="search" aria-label="Search notes" placeholder="Search notes" bind:value={search} />
        </label>

        <details class="filters">
          <summary class="button">
            <Icon name="filter" size={18} />
            {advanced && expression.trim() ? 'Tag query' : 'Tag filters'}
            {#if !advanced && selectedTags.length}<span class="filter-count">({selectedTags.length})</span>{/if}
            <span class="disclosure-icon"><Icon name="down" size={16} /></span>
          </summary>
          <div class="filter-options">
            <div class="filter-actions">
              {#if !advanced && tags.length}
                <label class="sr-only" for="match-mode">Match tags</label>
                <select id="match-mode" bind:value={matchMode}><option value="AND">All tags</option><option value="OR">Any tag</option></select>
              {/if}
              <button class="quiet" type="button" onclick={switchQuery}>{advanced ? 'Use tag selection' : 'Use boolean query'}</button>
              {#if selectedTags.length || expression}
                <button class="quiet" type="button" onclick={() => { selectedTags = []; expression = ''; }}>Clear tag filters</button>
              {/if}
            </div>
            {#if advanced}
              <div class="field">
                <label for="query">Boolean tag query</label>
                <textarea id="query" rows="3" bind:value={expression} aria-describedby="query-help" aria-invalid={result.error ? true : undefined} placeholder={'ideas AND NOT "in progress"'}></textarea>
                <p id="query-help" class="muted small">Use AND, OR, NOT and parentheses. Quote names with spaces.</p>
              </div>
            {:else if tags.length}
              <div class="filter-tags">
                {#each tags as tag (tag)}
                  <label class="chip-check"><input type="checkbox" checked={selectedTags.includes(tag)} onchange={() => selectedTags = toggle(selectedTags, tag)} /><span>{tag}</span></label>
                {/each}
              </div>
            {:else}
              <p class="muted">No tags yet.</p>
            {/if}
          </div>
        </details>

        <div class="results-bar">
          <p aria-live="polite">{result.notes.length} {result.notes.length === 1 ? 'note' : 'notes'}</p>
          <div class="results-actions">
            <label for="sort" class="sr-only">Sort notes</label>
            <select id="sort" bind:value={sort}><option value="title">First line A–Z</option><option value="filename">Filename A–Z</option></select>
            {#if view === 'aggregate'}<button type="button" onclick={copyAggregate} disabled={!result.notes.length}><Icon name="copy" size={16} /> Copy</button>{/if}
          </div>
        </div>

        {#if result.error}
          <p class="notice error" role="alert">{result.error}</p>
        {:else if !result.notes.length}
          <div class="empty">
            <span class="empty-icon"><Icon name="document" size={20} /></span>
            <h2>{snapshot.notes.length ? 'No matching notes' : 'No notes yet'}</h2>
            {#if snapshot.notes.length}<p>Try a different search or tag filter.</p>{/if}
          </div>
        {:else if view === 'aggregate'}
          <pre class="aggregate">{documentText}</pre>
        {:else}
          <ul class="entry-list">
            {#each result.notes as note (note.path)}
              <li>
                <button class="entry" onclick={() => openNote(note)} disabled={busy} aria-label={noteLabel(note) + ' · Open ' + note.path}>
                  <span class="entry-content">
                    <span class="entry-title">{noteLabel(note)}</span>
                    {#if note.body.trim().includes('\n')}<span class="entry-preview">{note.body.trim().split(/\r?\n/).slice(1).join('\n').trim()}</span>{/if}
                    {#if note.tags.length}<span class="chips">{#each note.tags as tag (tag)}<span class="badge">{tag}</span>{/each}</span>{/if}
                  </span>
                  <Icon name="right" size={18} />
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      {:else}
        <div class="section-heading">
          <h1>Tag definitions</h1>
          {#if !readOnly}<button onclick={() => openTag()} disabled={busy || expired}><Icon name="plus" size={18} /> New tag</button>{/if}
        </div>
        {#if !tags.length}
          <div class="empty"><span class="empty-icon"><Icon name="tags" size={20} /></span><h2>No tags yet</h2></div>
        {:else}
          <ul class="entry-list">
            {#each tags as tag (tag)}
              <li>
                {#if readOnly}
                  <div class="entry">
                    <div class="entry-content"><h2 class="entry-title">{tag}</h2><p class="entry-description">{snapshot.definitions.get(tag) ?? 'No definition.'}</p></div>
                  </div>
                {:else}
                  <button class="entry" onclick={() => openTag(tag)} disabled={busy || expired}>
                    <span class="entry-content"><span class="entry-title">{tag}</span><span class="entry-description">{snapshot.definitions.get(tag) ?? 'No definition.'}</span></span>
                    <Icon name="right" size={18} />
                  </button>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
      <footer class="workspace-footer">
        {#if lastLoaded}<p>Last refreshed <time datetime={lastLoaded.toISOString()} title={lastLoaded.toLocaleString()}>{lastLoaded.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time></p>{/if}
      </footer>
    </main>
  </div>
{:else if loading}
  <main class="connect"><p role="status">Opening Githago…</p></main>
{:else}
  <Connect {initialUrl} {resumeAuthorization} {busy} {error} {pending} onConnect={connect} onInitialize={initialize} onBack={cancelConnection} />
{/if}

<dialog bind:this={dialog} aria-labelledby="dialog-title" oncancel={(event) => { event.preventDefault(); closePanel(); }}>
  <div class="dialog-heading">
    <h2 id="dialog-title" tabindex="-1">{panel === 'settings' ? 'Settings' : panel === 'tag' ? tagDraft?.original ? 'Edit tag' : 'New tag' :
      readOnly ? 'Note' : draft?.original ? 'Edit note' : 'New note'}</h2>
    <button class="quiet icon-button" onclick={closePanel} aria-label="Close" disabled={busy}><Icon name="close" /></button>
  </div>
  {#if panelError}<p class="notice error" role="alert">{panelError}</p>{/if}
  {#if expired && panel !== 'settings'}<button type="button" onclick={openSettings}>Replace token</button>{/if}
  {#if panel === 'note' && draft}
    {#if draft.original}<p class="filename">{draft.original.path}</p>{/if}
    {#if readOnly}
      <pre class="note-text">{draft.body}</pre>
      <div class="chips">{#each draft.tags as tag (tag)}<span class="badge">{tag}</span>{/each}</div>
    {:else}
      <form onsubmit={saveNote}>
        {#if staleNote}
          <section class="notice warning" aria-label="Remote changes">
            <p>{liveNote ? 'This note changed on GitHub. Review the current version before saving your draft.' : 'This note was deleted on GitHub. You can keep your draft as a new note.'}</p>
            {#if liveNote}
              <pre class="note-text remote-text">{liveNote.body}</pre>
              <p>Current tags: {liveNote.tags.join(', ') || 'None'}</p>
            {/if}
            <button type="button" disabled={busy} onclick={() => { if (draft) draft.original = liveNote; }}>{liveNote ? 'Keep draft and use current revision' : 'Keep as a new note'}</button>
          </section>
        {/if}
        <div class="field">
          <label for="note-body">Note text</label>
          <textarea id="note-body" class="editor" data-focus rows="10" bind:value={draft.body} disabled={busy}></textarea>
        </div>
        {#if tags.length || draft.tags.length}
          <fieldset class="editor-tags" disabled={busy}>
            <legend>Tags</legend>
            {#each [...new Set([...tags, ...draft.tags])] as tag (tag)}
              <label class="chip-check"><input type="checkbox" checked={draft.tags.includes(tag)} disabled={!snapshot?.definitions.has(tag) && !draft.tags.includes(tag)} onchange={() => { if (draft) draft.tags = toggle(draft.tags, tag); }} />{tag}</label>
            {/each}
          </fieldset>
        {/if}
        {#if confirmDelete}
          <div class="notice warning" role="alert">Delete this note from the notebook?{#if draftChanged} Your unsaved edits will also be discarded.{/if}</div>
        {/if}
        <div class="actions split">
          <div class="actions">
            {#if draft.original}
              <button class="danger" class:danger-solid={confirmDelete} data-destructive type="button" disabled={busy || staleNote || expired || conflict} onclick={() => confirmDelete ? removeNote() : setConfirmation('delete', true)}>{confirmDelete ? 'Confirm deletion' : 'Delete'}</button>
            {/if}
            {#if confirmDelete}<button class="quiet" data-cancel-confirmation type="button" onclick={() => setConfirmation('delete', false)} disabled={busy}>Cancel</button>{/if}
            {#if conflict}<button type="button" onclick={() => refresh(true)} disabled={busy}>Refresh</button>{/if}
          </div>
          {#if !confirmDelete}<button class="primary" type="submit" disabled={busy || staleNote || expired || conflict}>{busy ? 'Working…' : 'Save note'}</button>{/if}
        </div>
      </form>
    {/if}
  {:else if panel === 'tag' && tagDraft}
    <form onsubmit={saveTag}>
      {#if staleTag}
        <div class="notice warning">
          <p>Tag definitions changed on GitHub. Review the current definition before saving your draft.</p>
          {#if tagDraft.original}<pre class="note-text remote-text">{snapshot?.definitions.get(tagDraft.original) ?? 'This tag no longer exists.'}</pre>{/if}
          <button type="button" disabled={busy} onclick={() => { if (tagDraft && snapshot) {
            if (tagDraft.original && !snapshot.definitions.has(tagDraft.original)) tagDraft.original = undefined;
            tagDraft.originalSha = snapshot.tagsSha;
          } }}>Keep draft and use current revision</button>
        </div>
      {/if}
      <div class="field">
        <label for="tag-name">Tag name</label>
        <input id="tag-name" data-focus bind:value={tagDraft.name} required disabled={busy || Boolean(tagUsage)} />
      </div>
      <div class="field">
        <label for="tag-description">Description</label>
        <textarea id="tag-description" data-focus rows="5" bind:value={tagDraft.description} disabled={busy}></textarea>
      </div>
      {#if tagUsage}<p class="muted small">Used by {tagUsage} {tagUsage === 1 ? 'note' : 'notes'}. Remove it from those notes to rename or delete it.</p>{/if}
      {#if confirmDelete}<p class="notice warning" role="alert">Delete this tag definition?</p>{/if}
      <div class="actions split">
        <div class="actions">
          {#if tagDraft.original && !tagUsage}
            <button class="danger" class:danger-solid={confirmDelete} data-destructive type="button" disabled={busy || staleTag || expired || conflict} onclick={(event) => confirmDelete ? saveTag(event, true) : setConfirmation('delete', true)}>{confirmDelete ? 'Confirm deletion' : 'Delete'}</button>
          {/if}
          {#if confirmDelete}<button class="quiet" data-cancel-confirmation type="button" onclick={() => setConfirmation('delete', false)} disabled={busy}>Cancel</button>{/if}
          {#if conflict}<button type="button" onclick={() => refresh(true)} disabled={busy}>Refresh</button>{/if}
        </div>
        {#if !confirmDelete}<button class="primary" type="submit" disabled={busy || staleTag || expired || conflict}>{busy ? 'Working…' : 'Save tag'}</button>{/if}
      </div>
    </form>
  {:else if panel === 'settings' && connection}
    <p><a href={repositoryUrl(connection)} target="_blank" rel="noreferrer">{connection.owner}/{connection.repo} <Icon name="external" size={13} /></a></p>
    <p class="muted">{readOnly ? 'Public read-only connection.' : 'Connected with a token. GitHub authorizes each write when you save.'}</p>
    <form onsubmit={replaceToken}>
      <div class="field">
        <label for="replacement">{readOnly ? 'Add a personal access token' : 'Replace personal access token'}</label>
        <input id="replacement" data-focus type="password" autocomplete="off" spellcheck="false" bind:value={replacement} required disabled={busy} />
      </div>
      <label class="check"><input type="checkbox" bind:checked={rememberReplacement} disabled={busy} aria-describedby={rememberReplacement ? 'remember-replacement-warning' : undefined} /> Remember token on this device</label>
      {#if rememberReplacement}<p id="remember-replacement-warning" class="notice warning">Other apps hosted on this same origin can read browser storage, even at different paths.</p>{/if}
      <p><a href={tokenUrl(connection.owner)} target="_blank" rel="noreferrer">Create a fine-grained token <Icon name="external" size={13} /></a></p>
      {#if confirmDisconnect}<p class="notice warning" role="alert">Disconnect this notebook and remove its local settings and credentials? Unsaved edits will be discarded.</p>{/if}
      <div class="actions split">
        <button class="danger" class:danger-solid={confirmDisconnect} data-destructive type="button" onclick={() => confirmDisconnect ? disconnectNotebook() : setConfirmation('disconnect', true)} disabled={busy}>{confirmDisconnect ? 'Confirm disconnect' : 'Disconnect'}</button>
        {#if reopeningPanel && !confirmDisconnect}<button type="button" onclick={() => { if (reopeningPanel) void showPanel(reopeningPanel); reopeningPanel = ''; }} disabled={busy}>Back to draft</button>{/if}
        {#if confirmDisconnect}
          <button class="quiet" data-cancel-confirmation type="button" onclick={() => setConfirmation('disconnect', false)} disabled={busy}>Cancel</button>
        {:else}
          <button class="primary" type="submit" disabled={busy || !replacement.trim()}>{busy ? 'Connecting…' : 'Connect token'}</button>
        {/if}
      </div>
    </form>
  {/if}
</dialog>
