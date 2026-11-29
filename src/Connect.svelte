<script lang="ts">
  import Icon from './Icon.svelte';
  import { parseRepository, tokenUrl } from './lib/connection.ts';
  import type { Connection } from './lib/connection.ts';

  let { initialUrl, resumeAuthorization, busy, error, pending, onConnect, onInitialize, onBack }:
    { initialUrl: string; resumeAuthorization: boolean; busy: boolean; error: string;
      pending: '' | 'empty' | 'incomplete'; onConnect: (connection: Connection) => void;
      onInitialize: () => void; onBack: () => void } = $props();

  let step = $state(1);
  let url = $state('');
  let token = $state('');
  let remember = $state(false);
  let repositoryError = $state('');
  let owner = $state('');
  let repo = $state('');

  $effect(() => {
    if (initialUrl) {
      url = initialUrl;
      if (resumeAuthorization) {
        ({ owner, repo } = parseRepository(initialUrl));
        step = 2;
      }
    }
  });

  function next(event: SubmitEvent) {
    event.preventDefault();
    try {
      ({ owner, repo } = parseRepository(url));
      repositoryError = '';
      step = 2;
    } catch (issue) {
      repositoryError = (issue as Error).message;
    }
  }

  function connect(event: SubmitEvent) {
    event.preventDefault();
    if (!token.trim()) return;
    onConnect({ owner, repo, token: token.trim(), remember });
  }
</script>

<main class="connect" aria-labelledby="connect-title">
  <h1 id="connect-title">Connect a notebook</h1>
  <p class="connect-intro">Keep your plain-text notes in a GitHub repository you own.</p>
  <ol class="steps" aria-label="Connection steps">
    <li class:current={step === 1 && !pending && !busy} aria-current={step === 1 && !pending && !busy ? 'step' : undefined}><span>1</span> Repository</li>
    <li class:current={step === 2 && !pending && !busy} aria-current={step === 2 && !pending && !busy ? 'step' : undefined}><span>2</span> Authorization</li>
    <li class:current={Boolean(pending) || busy} aria-current={pending || busy ? 'step' : undefined}><span>3</span> Connection</li>
  </ol>
  <div class="connect-content">
    {#if pending}
      <h2>{pending === 'empty' ? 'Initialize this notebook?' : 'Finish notebook setup?'}</h2>
      <p>{pending === 'empty' ? 'Githago will create the notebook marker and tag definitions on the default branch.' : 'The notebook marker exists. Githago will add the missing tag definitions file.'}</p>
      <div class="actions">
        <button type="button" onclick={onBack} disabled={busy}>Back</button>
        <button class="primary" type="button" onclick={onInitialize} disabled={busy}>{busy ? 'Initializing…' : 'Initialize notebook'}</button>
      </div>
    {:else if step === 1}
      <form onsubmit={next}>
        <label for="repo">GitHub repository URL</label>
        <input id="repo" type="url" bind:value={url} required placeholder="https://github.com/owner/notebook" />
        <p>Connect an existing Githago notebook or <a href="https://github.com/new" target="_blank" rel="noreferrer">create an empty repository <Icon name="external" size={13} /></a>. Use a private repository for personal notes.</p>
        {#if repositoryError}<p class="error" role="alert">{repositoryError}</p>{/if}
        <div class="actions"><button class="primary" type="submit">Continue <Icon name="arrow" size={16} /></button></div>
      </form>
    {:else}
      <form onsubmit={connect}>
        <p class="repository-name">{owner}/{repo}</p>
        <a class="button token-link" href={tokenUrl(owner)} target="_blank" rel="noreferrer">Create a fine-grained token <Icon name="external" size={15} /></a>
        <ul class="permissions">
          <li>Under Repository access, choose <strong>Only select repositories</strong> and select your notebook.</li>
          <li>Set <strong>Contents</strong> to <strong>Read and write</strong>. GitHub adds read-only <strong>Metadata</strong> automatically.</li>
        </ul>
        <label for="token">Personal access token</label>
        <input id="token" type="password" bind:value={token} autocomplete="off" spellcheck="false" required disabled={busy} />
        <label class="check"><input type="checkbox" bind:checked={remember} disabled={busy} /> Remember token on this device</label>
        {#if remember}<p class="notice">Other apps hosted on this same origin can read browser storage, even at different paths. Only remember the token on a trusted origin and device.</p>{/if}
        <div class="actions auth-actions">
          <button type="button" onclick={() => { step = 1; token = ''; onBack(); }} disabled={busy}>Back</button>
          <div class="actions">
            <button type="button" onclick={() => onConnect({ owner, repo, token: '', remember: false })} disabled={busy}>Open public read-only</button>
            <button class="primary" type="submit" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
          </div>
        </div>
      </form>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  </div>
</main>
