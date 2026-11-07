<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import { X } from '@lucide/svelte';

  let closeButton = $state<HTMLButtonElement | undefined>();
  let previousFocus: HTMLElement | null = null;

  $effect(() => {
    if (!ui.shortcutsOpen) return;
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => closeButton?.focus());
    return () => cancelAnimationFrame(frame);
  });

  function close() {
    ui.shortcutsOpen = false;
    requestAnimationFrame(() => {
      if (previousFocus?.isConnected) previousFocus.focus();
      else document.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.focus();
      previousFocus = null;
    });
  }

  function onKeydown(e: KeyboardEvent) {
    if (!ui.shortcutsOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    } else if (e.key === 'Tab') {
      const focusable = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.shortcuts-dialog button:not([disabled]), .shortcuts-dialog [href], .shortcuts-dialog input:not([disabled]), .shortcuts-dialog [tabindex]:not([tabindex="-1"])'
        )
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !focusable.includes(active as HTMLElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !focusable.includes(active as HTMLElement))) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function onBackdropPointerdown(e: PointerEvent) {
    if (e.target === e.currentTarget) close();
  }

  const sections = [
    {
      label: 'PLAYBACK',
      rows: [
        { desc: 'Play / Pause', keys: ['Space'] },
        { desc: 'Pause (reset speed)', keys: ['K'] },
        { desc: 'Play / shuttle faster', keys: ['L'] },
        { desc: 'Shuttle slower', keys: ['J'] },
        { desc: 'Step back 1 frame', keys: [','] },
        { desc: 'Step forward 1 frame', keys: ['.'] },
        { desc: 'Step back 10 frames', keys: ['⇧,'] },
        { desc: 'Step forward 10 frames', keys: ['⇧.'] },
        { desc: 'Jump to start', keys: ['Home'] },
        { desc: 'Jump to end', keys: ['End'] }
      ]
    },
    {
      label: 'TIMELINE',
      rows: [
        { desc: 'Split at playhead', keys: ['S'] },
        { desc: 'Bypass cut / trim snapping', keys: ['Alt'] },
        { desc: 'Cancel active trim', keys: ['Esc'] },
        { desc: 'Toggle cut tool (also toolbar CUT)', keys: ['B'] },
        { desc: 'Set In point', keys: ['I'] },
        { desc: 'Set Out point', keys: ['O'] },
        { desc: 'Duplicate clip', keys: ['D'] },
        { desc: 'Delete selection and close gaps', keys: ['Del'] },
        { desc: 'Delete selection and keep space', keys: ['Alt/Shift + Del'] },
        { desc: 'Toggle delete tool', keys: ['toolbar DELETE'] },
        { desc: 'Delete tool: delete clicked clip and close gap', keys: ['left-click'] },
        { desc: 'Delete tool: delete clicked clip and keep space', keys: ['Shift-click'] },
        { desc: 'Delete selection and keep space', keys: ['Alt-click DELETE'] },
        { desc: 'Add / remove selection (CUT and DELETE off)', keys: ['Shift-click'] },
        { desc: 'Marquee-select clips', keys: ['drag'] },
        { desc: 'Move selected clips together', keys: ['drag'] },
        { desc: 'Select none / exit cut or delete tool', keys: ['Esc'] }
      ]
    },
    {
      label: 'MARKERS',
      rows: [
        { desc: 'Add marker / edit marker at playhead', keys: ['M'] },
        { desc: 'Jump to next marker', keys: ['Shift + M'] },
        { desc: 'Jump to previous marker', keys: ['⌘⇧M', 'Alt + Shift + M'] },
        { desc: 'Delete marker at playhead', keys: ['Alt/Option + M'] },
        { desc: 'Move marker with cut snapping', keys: ['drag flag'] },
        { desc: 'Edit marker label and color', keys: ['double-click flag'] }
      ]
    },
    {
      label: 'VIEW',
      rows: [
        { desc: 'Fit to window', keys: ['F'] },
        { desc: 'Zoom in', keys: ['+'] },
        { desc: 'Zoom out', keys: ['−'] }
      ]
    },
    {
      label: 'HISTORY',
      rows: [
        { desc: 'Undo', keys: ['⌘Z'] },
        { desc: 'Redo', keys: ['⌘⇧Z'] }
      ]
    },
    { label: 'APP', rows: [{ desc: 'Show shortcuts', keys: ['?'] }] }
  ];
</script>

<svelte:window onkeydown={onKeydown} />

{#if ui.shortcutsOpen}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="shortcuts-overlay" role="presentation" onpointerdown={onBackdropPointerdown}>
    <div
      class="shortcuts-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-title"
      tabindex="-1"
    >
      <div class="shortcuts-head">
        <span id="shortcuts-title" class="mono-caps">Keyboard Shortcuts</span>
        <button
          bind:this={closeButton}
          class="btn btn--icon"
          onclick={close}
          aria-label="Close shortcuts"><X size={16} /></button
        >
      </div>
      <div class="shortcuts-scroll">
        {#each sections as section}
          <div class="shortcuts-section-label mono">{section.label}</div>
          {#each section.rows as row}
            <div class="shortcuts-row">
              <span class="shortcut-desc">{row.desc}</span>
              <div class="kbd-group">
                {#each row.keys as key}
                  <span class="kbd mono">{key}</span>
                {/each}
              </div>
            </div>
          {/each}
        {/each}
      </div>
    </div>
  </div>
{/if}
