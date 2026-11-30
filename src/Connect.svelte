<script lang="ts">
  import { tick } from 'svelte';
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
  let repositoryInput = $state<HTMLInputElement>();
  let authorizationHeading = $state<HTMLHeadingElement>();

  $effect(() => {
    if (initialUrl) {
      url = initialUrl;
      if (resumeAuthorization) {
        ({ owner, repo } = parseRepository(initialUrl));
        step = 2;
      }
    }
  });

  async function next(event: SubmitEvent) {
    event.preventDefault();
    try {
      ({ owner, repo } = parseRepository(url));
      repositoryError = '';
      step = 2;
      await tick();
      authorizationHeading?.focus();
    } catch (issue) {
      repositoryError = (issue as Error).message;
    }
  }

  async function backToRepository() {
    step = 1;
    token = '';
    onBack();
    await tick();
    repositoryInput?.focus();
  }

  function connect(event: SubmitEvent) {
    event.preventDefault();
    if (!token.trim()) return;
    onConnect({ owner, repo, token: token.trim(), remember });
  }
</script>

<main class="connect" aria-labelledby="connect-title">
  <div class="connect-heading">
    <p class="step-label" aria-live="polite">Step {pending || busy ? 3 : step} of 3</p>
    <h1 id="connect-title">Connect a notebook</h1>
  </div>

  {#if pending}
    <div class="connect-content">
      <h2>{pending === 'empty' ? 'Initialize this notebook?' : 'Finish notebook setup?'}</h2>
      <p class="muted">{pending === 'empty' ? 'Githago will create the notebook marker and tag definitions on the default branch.' : 'The notebook marker exists. Githago will add the missing tag definitions file.'}</p>
      {#if error}<p class="notice error" role="alert">{error}</p>{/if}
      <div class="actions end">
        <button class="quiet" type="button" onclick={onBack} disabled={busy}>Back</button>
        <button class="primary" type="button" onclick={onInitialize} disabled={busy}>{busy ? 'Initializing…' : 'Initialize notebook'}</button>
      </div>
    </div>
  {:else if step === 1}
    <form class="connect-content" onsubmit={next}>
      <div class="field">
        <label for="repo">GitHub repository URL</label>
        <input id="repo" type="url" bind:this={repositoryInput} bind:value={url} required aria-describedby="repo-help" aria-invalid={repositoryError ? true : undefined} placeholder="https://github.com/owner/notebook" />
        <p id="repo-help" class="muted">Use an existing notebook or <a href="https://github.com/new" target="_blank" rel="noreferrer">create an empty repository <Icon name="external" size={14} /></a>. Choose a private repository for personal notes.</p>
      </div>
      {#if repositoryError || error}<p class="notice error" role="alert">{repositoryError || error}</p>{/if}
      <div class="actions end"><button class="primary" type="submit" disabled={busy}>Continue <Icon name="arrow" size={16} /></button></div>
    </form>
  {:else}
    <form class="connect-content" onsubmit={connect}>
      <div class="authorization">
        <h2 bind:this={authorizationHeading} tabindex="-1">Authorize access</h2>
        <p class="muted repository-name">{owner}/{repo}</p>
        <a href={tokenUrl(owner)} target="_blank" rel="noreferrer">Create a fine-grained token <Icon name="external" size={14} /></a>
        <ul class="permissions muted">
          <li>Choose <strong>Only select repositories</strong> and select your notebook.</li>
          <li>Grant <strong>Contents: Read and write</strong>. GitHub automatically grants read-only <strong>Metadata</strong>.</li>
        </ul>
      </div>
      <div class="field">
        <label for="token">Personal access token</label>
        <input id="token" type="password" bind:value={token} autocomplete="off" spellcheck="false" required disabled={busy} />
        <label class="check"><input type="checkbox" bind:checked={remember} disabled={busy} aria-describedby={remember ? 'remember-warning' : undefined} /> Remember token on this device</label>
      </div>
      {#if remember}<p id="remember-warning" class="notice warning">Other apps on this origin can read browser storage. Remember the token only on a trusted origin and device.</p>{/if}
      {#if error}<p class="notice error" role="alert">{error}</p>{/if}
      <div class="actions split">
        <button class="quiet" type="button" onclick={backToRepository} disabled={busy}>Back</button>
        <div class="actions">
          <button type="button" onclick={() => onConnect({ owner, repo, token: '', remember: false })} disabled={busy}>Open public read-only</button>
          <button class="primary" type="submit" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
        </div>
      </div>
    </form>
  {/if}
</main>
