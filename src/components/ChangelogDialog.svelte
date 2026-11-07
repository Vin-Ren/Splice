<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import { APP_VERSION, CHANGELOG, isNewerVersion } from '../version.js';
  import { X, ChevronRight } from '@lucide/svelte';

  function changeParts(change: string) {
    const colon = change.indexOf(':');
    return colon > 0 && colon < 85
      ? { title: change.slice(0, colon), detail: change.slice(colon + 1).trim() }
      : { title: '', detail: change };
  }
  function category(change: string) {
    const title = changeParts(change).title || change;
    if (/fix|correct|stability|desync|lockup/i.test(title)) return 'Fixed';
    if (/^added|new |separat|marker|pitch control/i.test(title)) return 'Added';
    return 'Improved';
  }
  function close() {
    ui.changelogOpen = false;
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.focus()
    );
  }

  // Releases newer than the version the user last saw get a NEW badge. On a manual
  // open `changelogSince` is the current version, so nothing is flagged.
  function isNew(version: string): boolean {
    return isNewerVersion(version, ui.changelogSince);
  }

  function fmtDate(iso: string): string {
    try {
      return new Date(iso + 'T00:00:00').toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
      });
    } catch {
      return iso;
    }
  }
</script>

{#if ui.changelogOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="shortcuts-overlay" onclick={close} role="presentation">
    <div
      class="shortcuts-dialog cl-dialog"
      onclick={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      tabindex="-1"
    >
      <div class="shortcuts-head">
        <span class="cl-head-left">
          <span class="mono-caps">What’s New</span>
          <span class="cl-version mono">v{APP_VERSION}</span>
        </span>
        <button class="btn btn--icon" aria-label="Close changelog" onclick={close}
          ><X size={16} /></button
        >
      </div>

      <div class="cl-body">
        {#each CHANGELOG as rel, index (rel.version)}
          <details class="cl-release" open={index === 0 || isNew(rel.version)}>
            <summary class="cl-rel-head">
              <ChevronRight size={14} class="cl-toggle" aria-hidden="true" />
              <span class="cl-rel-version mono">v{rel.version}</span>
              {#if index === 0}<span class="cl-new mono">LATEST</span
                >{:else if isNew(rel.version)}<span class="cl-new mono">NEW</span>{/if}
              <time class="cl-rel-date mono" datetime={rel.date}>{fmtDate(rel.date)}</time>
              {#if rel.title}<strong class="cl-rel-title">{rel.title}</strong>{/if}
            </summary>
            {#each ['Added', 'Improved', 'Fixed'] as group}
              {@const changes = rel.changes.filter((change) => category(change) === group)}
              {#if changes.length}
                <h3 class="cl-group-label">{group}</h3>
                <ul class="cl-changes">
                  {#each changes as change}
                    {@const parts = changeParts(change)}
                    <li>
                      {#if parts.title}<strong>{parts.title}.</strong>
                      {/if}{parts.detail}
                    </li>
                  {/each}
                </ul>
              {/if}
            {/each}
          </details>
        {/each}
      </div>

      <div class="cl-foot">
        <button class="btn btn--mono btn--solid" onclick={close}>GOT IT</button>
      </div>
    </div>
  </div>
{/if}

<style>
  /* .shortcuts-dialog already provides the flex column + max-height; only widen it. */
  .cl-dialog {
    width: min(700px, 94vw);
  }
  .cl-head-left {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
  }
  .cl-version {
    font-size: 11px;
    color: var(--muted);
  }
  .cl-release[open] :global(.cl-toggle) {
    transform: rotate(90deg);
  }
  .cl-group-label {
    font: 600 12px var(--mono);
    margin: 20px 0 10px;
    text-transform: uppercase;
  }
  .cl-rel-head {
    cursor: pointer;
    list-style: revert;
  }
  .cl-release + .cl-release {
    border-top: 1px solid var(--divider);
    padding-top: 18px;
  }
  .cl-body {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 22px;
  }

  .cl-release {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .cl-rel-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .cl-rel-version {
    font-size: 12px;
    letter-spacing: 0.04em;
  }
  .cl-rel-title {
    font-size: 16px;
    line-height: 1.4;
    color: var(--ink);
    flex-basis: 100%;
  }
  .cl-new {
    font-size: 9px;
    letter-spacing: 0.08em;
    padding: 1px 5px;
    background: var(--ink);
    color: var(--surface);
    border-radius: 0;
  }
  .cl-rel-date {
    margin-left: auto;
    font-size: 10px;
    color: var(--muted);
  }

  .cl-changes {
    margin: 0;
    padding-left: 18px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .cl-changes strong {
    font-weight: 600;
  }
  .cl-changes li {
    font-size: 13px;
    line-height: 1.6;
  }

  .cl-foot {
    display: flex;
    justify-content: flex-end;
    padding: 14px 18px;
    border-top: 2px solid var(--ink);
  }
</style>
