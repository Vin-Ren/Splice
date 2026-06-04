<script lang="ts">
  import { ui } from '../state/ui.svelte.js';

  function close() {
    ui.welcomeDone = true;
    localStorage.setItem('cr_welcome', '1');
  }
</script>

{#if !ui.welcomeDone}
  <div class="welcome-overlay">
    <div class="welcome-dialog">
      <div class="welcome-head">
        <span class="mono-caps">Welcome to Cutroom</span>
        <span class="welcome-version mono">v0.1-ALPHA</span>
      </div>
      <div class="welcome-body">
        <p class="welcome-notice mono">A BROWSER-NATIVE NON-LINEAR EDITOR</p>
        <ul class="welcome-list">
          <li><span class="w-icon">▶</span>Drag assets from the left rail onto the timeline to build your edit</li>
          <li><span class="w-icon">✂</span>Use blade mode ( B ) or S to split clips at the playhead</li>
          <li><span class="w-icon">⌘</span>Undo / redo with ⌘Z / ⌘⇧Z — full history is tracked</li>
          <li><span class="w-icon">?</span>Press ? anytime to see the full keyboard map</li>
        </ul>
      </div>
      <div class="welcome-foot">
        <button class="btn btn--mono btn--solid" onclick={close}>GET STARTED</button>
      </div>
    </div>
  </div>
{/if}
