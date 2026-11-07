<script lang="ts">
  import { ui, resolveConfirm } from '../state/ui.svelte.js';
  import { X } from '@lucide/svelte';

  function onKey(e: KeyboardEvent) {
    if (!ui.confirm) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      resolveConfirm(false);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      resolveConfirm(true);
    }
  }
</script>

<svelte:window onkeydown={onKey} />

{#if ui.confirm}
  <div class="shortcuts-overlay confirm-overlay">
    <div class="shortcuts-dialog confirm-dialog">
      <div class="shortcuts-head">
        <span class="mono-caps">{ui.confirm.title}</span>
        <button
          class="btn btn--icon"
          aria-label="Close confirmation"
          onclick={() => resolveConfirm(false)}><X size={16} /></button
        >
      </div>
      <div class="confirm-body">{ui.confirm.message}</div>
      <div class="confirm-actions">
        <button class="btn btn--mono" onclick={() => resolveConfirm(false)}>CANCEL</button>
        <button
          class="btn btn--mono btn--solid{ui.confirm.danger ? ' btn--danger-ghost' : ''}"
          onclick={() => resolveConfirm(true)}>{ui.confirm.confirmLabel}</button
        >
      </div>
    </div>
  </div>
{/if}

<style>
  .confirm-overlay {
    z-index: 2100;
  }
  .confirm-body {
    padding: 18px 16px;
    font-size: 13px;
    line-height: 1.5;
    white-space: pre-line;
  }
  .confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 12px 16px;
    border-top: 2px solid var(--ink);
  }
</style>
