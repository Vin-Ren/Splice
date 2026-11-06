<script lang="ts">
  import { ui } from '../state/ui.svelte.js';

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
        { desc: 'Blade mode toggle', keys: ['B'] },
        { desc: 'Set In point', keys: ['I'] },
        { desc: 'Set Out point', keys: ['O'] },
        { desc: 'Duplicate clip', keys: ['D'] },
        { desc: 'Delete (ripple)', keys: ['Del'] },
        { desc: 'Delete (leave gap)', keys: ['⌥Del'] },
        { desc: 'Add / remove from selection', keys: ['⇧click'] },
        { desc: 'Marquee-select clips', keys: ['drag'] },
        { desc: 'Move selected clips together', keys: ['drag'] },
        { desc: 'Select none / exit blade', keys: ['Esc'] }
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

{#if ui.shortcutsOpen}
  <div class="shortcuts-overlay">
    <div class="shortcuts-dialog">
      <div class="shortcuts-head">
        <span class="mono-caps">Keyboard Shortcuts</span>
        <button
          class="btn btn--icon"
          onclick={() => {
            ui.shortcutsOpen = false;
          }}>✕</button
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
