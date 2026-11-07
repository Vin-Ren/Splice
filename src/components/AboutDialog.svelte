<script lang="ts">
  import { tick } from 'svelte';
  import { ui } from '../state/ui.svelte.js';
  import { APP_VERSION } from '../version.js';
  import { X, ExternalLink } from '@lucide/svelte';

  let closeButton = $state<HTMLButtonElement>();

  function close() {
    ui.aboutOpen = false;
    document.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.focus();
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (ui.aboutOpen && event.key === 'Escape') close();
  }

  $effect(() => {
    if (ui.aboutOpen) void tick().then(() => closeButton?.focus());
  });
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#if ui.aboutOpen}
  <div class="shortcuts-overlay" role="presentation" onclick={close}>
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_element_to_interactive_role -->
    <div
      class="shortcuts-dialog about-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="about-title"
      tabindex="-1"
      onclick={(event) => event.stopPropagation()}
    >
      <header class="shortcuts-head">
        <span class="mono-caps" id="about-title">About Splice</span>
        <button
          class="btn btn--icon"
          aria-label="Close About"
          bind:this={closeButton}
          onclick={close}><X size={16} /></button
        >
      </header>
      <div class="about-body">
        <div class="mono-caps">SPLICE · {APP_VERSION}</div>
        <p>A minimalist video editor for quick cuts. Your media stays on your device.</p>
        <a href="https://vinren.id/" target="_blank" rel="noopener noreferrer">
          Made by Vincent · Portfolio <ExternalLink size={14} />
          <span class="sr-only">(opens in a new tab)</span>
        </a>
      </div>
    </div>
  </div>
{/if}
