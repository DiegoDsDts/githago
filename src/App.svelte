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
    else dialog.querySelector<HTMLElement>('[data-focus]')?.focus();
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
    if (!connection || !replacement.trim()) return;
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
    if (!draft || !api || !snapshot || staleNote || expired) return;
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
    if (!snapshot || !api || !tagDraft || staleTag || expired) return;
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

<header class="masthead">
  <div class="brand"><span class="brand-icon"><Icon name="book" size={19} /></span><span>Githago</span></div>
  {#if snapshot && connection}
    <a class="repo-link" href={repositoryUrl(connection)} target="_blank" rel="noreferrer">{connection.owner}/{connection.repo} <Icon name="external" size={13} /></a>
    <div class="toolbar">
      <button class="quiet" onclick={() => refresh()} disabled={busy}><Icon name="refresh" size={16} /> <span>{busy ? 'Working…' : 'Refresh'}</span></button>
      <button class="quiet icon-button" onclick={openSettings} disabled={busy} aria-label="Settings" title="Settings"><Icon name="settings" size={18} /></button>
      {#if !readOnly}<button class="primary" onclick={() => openNote()} disabled={busy || expired}><Icon name="plus" size={17} /> New note</button>{/if}
    </div>
  {/if}
</header>

{#if snapshot}
  <div class="workspace">
    <aside class="sidebar">
      <nav aria-label="Notebook">
        <button class:active={page === 'notes'} aria-current={page === 'notes' ? 'page' : undefined} onclick={() => page = 'notes'}><Icon name="notes" /> Notes</button>
        <button class:active={page === 'tags'} aria-current={page === 'tags' ? 'page' : undefined} onclick={() => page = 'tags'}><Icon name="tags" /> Tag definitions</button>
      </nav>
      {#if page === 'notes'}
        <details class="filters" open>
          <summary><Icon name="filter" size={16} /> Tag filters</summary>
          <div class="filter-options">
            <button class="quiet small" type="button" onclick={switchQuery}>{advanced ? 'Use tag selection' : 'Use boolean query'}</button>
            {#if advanced}
              <label class="sr-only" for="query">Boolean tag query</label>
              <textarea id="query" rows="3" bind:value={expression} placeholder={'ideas AND NOT "in progress"'}></textarea>
              <p class="muted small">Use AND, OR, NOT and parentheses. Quote names with spaces.</p>
            {:else}
              {#if tags.length}
                <div class="match">
                  <label for="match-mode">Match</label>
                  <select id="match-mode" bind:value={matchMode}><option value="AND">All tags</option><option value="OR">Any tag</option></select>
                </div>
                <div class="filter-tags">
                  {#each tags as tag (tag)}
                    <label class="check"><input type="checkbox" checked={selectedTags.includes(tag)} onchange={() => selectedTags = toggle(selectedTags, tag)} /> <span>{tag}</span></label>
                  {/each}
                </div>
              {:else}<p class="muted small">No tags yet.</p>{/if}
            {/if}
            {#if selectedTags.length || expression}
              <button class="quiet small" onclick={() => { selectedTags = []; expression = ''; }}>Clear tag filters</button>
            {/if}
          </div>
        </details>
      {/if}
      <div class="sidebar-foot">
        {#if readOnly}<p>Read-only</p>{/if}
        {#if lastLoaded}<p>Last refreshed <time datetime={lastLoaded.toISOString()} title={lastLoaded.toLocaleString()}>{lastLoaded.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time></p>{/if}
      </div>
    </aside>

    <main class="main-content">
      {#if error}<div class="error banner" role="alert">{error} {#if expired}<button onclick={openSettings}>Replace token</button>{/if}</div>{/if}
      <p class="sr-only" role="status">{feedback}</p>
      {#if page === 'notes'}
        <div class="section-heading">
          <h1>Notes</h1>
          <div class="view-switch" role="group" aria-label="View">
            <button class:active={view === 'notes'} aria-pressed={view === 'notes'} onclick={() => view = 'notes'}><Icon name="notes" size={16} /> Notes</button>
            <button class:active={view === 'aggregate'} aria-pressed={view === 'aggregate'} onclick={() => view = 'aggregate'}><Icon name="document" size={16} /> Aggregate</button>
          </div>
        </div>
        <label class="search"><Icon name="search" size={18} /><input type="search" aria-label="Search notes" placeholder="Search notes" bind:value={search} /></label>
        <div class="results-bar">
          <span aria-live="polite">{result.notes.length} {result.notes.length === 1 ? 'note' : 'notes'}</span>
          <div class="results-actions">
            <label for="sort" class="sr-only">Sort notes</label>
            <select id="sort" bind:value={sort}><option value="title">First line A–Z</option><option value="filename">Filename A–Z</option></select>
            {#if view === 'aggregate'}<button onclick={copyAggregate} disabled={!result.notes.length}><Icon name="copy" size={15} />Copy</button>{/if}
          </div>
        </div>
        {#if view === 'aggregate' && feedback}<p class="muted small">{feedback}</p>{/if}
        {#if result.error}
          <p class="error" role="alert">{result.error}</p>
        {:else if !result.notes.length}
          <div class="empty"><Icon name="book" size={24} /><h2>{snapshot.notes.length ? 'No matching notes' : 'No notes yet'}</h2>
            {#if snapshot.notes.length}<p>Try a different search or tag filter.</p>
            {:else if !readOnly}<button onclick={() => openNote()} disabled={expired || busy}><Icon name="plus" size={16} /> Create a note</button>{/if}
          </div>
        {:else if view === 'aggregate'}
          <pre class="aggregate">{documentText}</pre>
        {:else}
          <ul class="note-list">
            {#each result.notes as note (note.path)}
              <li><button class="note-item" onclick={() => openNote(note)} disabled={busy} aria-label={'Open ' + note.path}>
                <Icon name="document" size={19} />
                <div>
                  <h2>{noteLabel(note)}</h2>
                  {#if note.body.trim().includes('\n')}<p>{note.body.trim().split(/\r?\n/).slice(1).join('\n').trim()}</p>{/if}
                  {#if note.tags.length}<div class="chips">{#each note.tags as tag (tag)}<span>{tag}</span>{/each}</div>{/if}
                </div>
                <Icon name="chevron" size={15} />
              </button></li>
            {/each}
          </ul>
        {/if}
      {:else}
        <div class="section-heading"><h1>Tag definitions</h1>
          {#if !readOnly}<button onclick={() => openTag()} disabled={busy || expired}><Icon name="plus" size={16} /> New tag</button>{/if}
        </div>
        {#if !tags.length}
          <div class="empty"><Icon name="tags" size={24} /><h2>No tags yet</h2></div>
        {:else}
          <ul class="note-list">
            {#each tags as tag (tag)}
              <li>
                {#if readOnly}
                  <div class="tag-item"><h2>{tag}</h2><p>{snapshot.definitions.get(tag) ?? 'No definition.'}</p></div>
                {:else}
                  <button class="note-item" onclick={() => openTag(tag)} disabled={busy || expired}>
                    <Icon name="tags" size={18} />
                    <div><h2>{tag}</h2><p>{snapshot.definitions.get(tag) ?? 'No definition.'}</p></div>
                    <Icon name="chevron" size={15} />
                  </button>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    </main>
  </div>
{:else if loading}
  <main class="connect"><p role="status">Opening Githago…</p></main>
{:else}
  <Connect {initialUrl} {resumeAuthorization} {busy} {error} {pending} onConnect={connect} onInitialize={initialize} onBack={cancelConnection} />
{/if}

<dialog bind:this={dialog} aria-labelledby="dialog-title" oncancel={(event) => { event.preventDefault(); closePanel(); }}>
  <div class="dialog-heading">
    <h2 id="dialog-title">{panel === 'settings' ? 'Settings' : panel === 'tag' ? tagDraft?.original ? 'Edit tag' : 'New tag' :
      readOnly ? 'Note' : draft?.original ? 'Edit note' : 'New note'}</h2>
    <button class="quiet icon-button" onclick={closePanel} aria-label="Close" disabled={busy}><Icon name="close" /></button>
  </div>
  {#if panelError}<p class="error" role="alert">{panelError}</p>{/if}
  {#if expired && panel !== 'settings'}<button type="button" onclick={openSettings}>Replace token</button>{/if}
  {#if panel === 'note' && draft}
    {#if draft.original}<p class="filename">{draft.original.path}</p>{/if}
    {#if readOnly}
      <pre class="note-text">{draft.body}</pre>
      <div class="chips">{#each draft.tags as tag (tag)}<span>{tag}</span>{/each}</div>
    {:else}
      <form onsubmit={saveNote}>
        {#if staleNote}
          <section class="notice">
            <p>{liveNote ? 'This note changed on GitHub. Review the current version before saving your draft.' : 'This note was deleted on GitHub. You can keep your draft as a new note.'}</p>
            {#if liveNote}
              <pre class="note-text remote-text">{liveNote.body}</pre>
              <p>Current tags: {liveNote.tags.join(', ') || 'None'}</p>
            {/if}
            <button type="button" disabled={busy} onclick={() => { if (draft) draft.original = liveNote; }}>{liveNote ? 'Keep draft and use current revision' : 'Keep as a new note'}</button>
          </section>
        {/if}
        <label for="note-body">Note text</label>
        <textarea id="note-body" class="editor" data-focus rows="10" bind:value={draft.body} disabled={busy}></textarea>
        {#if tags.length || draft.tags.length}
          <fieldset class="editor-tags" disabled={busy}>
            <legend>Tags</legend>
            {#each [...new Set([...tags, ...draft.tags])] as tag (tag)}
              <label class="chip-check"><input type="checkbox" checked={draft.tags.includes(tag)} disabled={!snapshot?.definitions.has(tag) && !draft.tags.includes(tag)} onchange={() => { if (draft) draft.tags = toggle(draft.tags, tag); }} />{tag}</label>
            {/each}
          </fieldset>
        {/if}
        {#if confirmDelete}
          <div class="notice" role="alert">Delete this note from the notebook?{#if draftChanged} Your unsaved edits will also be discarded.{/if}</div>
        {/if}
        <div class="actions split">
          <div class="actions">
            {#if draft.original}
              <button class="danger" type="button" disabled={busy || staleNote || expired} onclick={() => confirmDelete ? removeNote() : confirmDelete = true}>{confirmDelete ? 'Confirm deletion' : 'Delete'}</button>
            {/if}
            {#if conflict}<button type="button" onclick={() => refresh(true)} disabled={busy}>Refresh</button>{/if}
          </div>
          <button class="primary" type="submit" disabled={busy || staleNote || expired || conflict}>{busy ? 'Working…' : 'Save note'}</button>
        </div>
      </form>
    {/if}
  {:else if panel === 'tag' && tagDraft}
    <form onsubmit={saveTag}>
      {#if staleTag}
        <div class="notice">
          <p>Tag definitions changed on GitHub. Review the current definition before saving your draft.</p>
          {#if tagDraft.original}<pre class="note-text remote-text">{snapshot?.definitions.get(tagDraft.original) ?? 'This tag no longer exists.'}</pre>{/if}
          <button type="button" disabled={busy} onclick={() => { if (tagDraft && snapshot) {
            if (tagDraft.original && !snapshot.definitions.has(tagDraft.original)) tagDraft.original = undefined;
            tagDraft.originalSha = snapshot.tagsSha;
          } }}>Keep draft and use current revision</button>
        </div>
      {/if}
      <label for="tag-name">Tag name</label>
      <input id="tag-name" data-focus bind:value={tagDraft.name} required disabled={busy || Boolean(tagUsage)} />
      <label for="tag-description">Description</label>
      <textarea id="tag-description" rows="5" bind:value={tagDraft.description} disabled={busy}></textarea>
      {#if tagUsage}<p class="muted small">Used by {tagUsage} {tagUsage === 1 ? 'note' : 'notes'}. Remove it from those notes to rename or delete it.</p>{/if}
      {#if confirmDelete}<p class="notice" role="alert">Delete this tag definition?</p>{/if}
      <div class="actions split">
        <div class="actions">
          {#if tagDraft.original && !tagUsage}
            <button class="danger" type="button" disabled={busy || staleTag || expired} onclick={(event) => confirmDelete ? saveTag(event, true) : confirmDelete = true}>{confirmDelete ? 'Confirm deletion' : 'Delete'}</button>
          {/if}
          {#if conflict}<button type="button" onclick={() => refresh(true)} disabled={busy}>Refresh</button>{/if}
        </div>
        <button class="primary" type="submit" disabled={busy || staleTag || expired || conflict}>Save tag</button>
      </div>
    </form>
  {:else if panel === 'settings' && connection}
    <p><a href={repositoryUrl(connection)} target="_blank" rel="noreferrer">{connection.owner}/{connection.repo} <Icon name="external" size={13} /></a></p>
    <p class="muted">{readOnly ? 'Public read-only connection.' : 'Connected with a token. GitHub authorizes each write when you save.'}</p>
    <form onsubmit={replaceToken}>
      <label for="replacement">{readOnly ? 'Add a personal access token' : 'Replace personal access token'}</label>
      <input id="replacement" data-focus type="password" autocomplete="off" spellcheck="false" bind:value={replacement} required disabled={busy} />
      <label class="check"><input type="checkbox" bind:checked={rememberReplacement} disabled={busy} /> Remember token on this device</label>
      {#if rememberReplacement}<p class="notice">Other apps hosted on this same origin can read browser storage, even at different paths.</p>{/if}
      <p><a href={tokenUrl(connection.owner)} target="_blank" rel="noreferrer">Create a fine-grained token <Icon name="external" size={13} /></a></p>
      {#if confirmDisconnect}<p class="notice" role="alert">Disconnect this notebook and remove its local settings and credentials? Unsaved edits will be discarded.</p>{/if}
      <div class="actions split">
        <button class="danger" type="button" onclick={() => confirmDisconnect ? disconnectNotebook() : confirmDisconnect = true} disabled={busy}>{confirmDisconnect ? 'Confirm disconnect' : 'Disconnect'}</button>
        {#if reopeningPanel}<button type="button" onclick={() => { if (reopeningPanel) void showPanel(reopeningPanel); reopeningPanel = ''; }} disabled={busy}>Back to draft</button>{/if}
        <button class="primary" type="submit" disabled={busy || !replacement.trim()}>Connect token</button>
      </div>
    </form>
  {/if}
</dialog>
