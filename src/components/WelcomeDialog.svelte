<script lang="ts">
  import { ui } from '../state/ui.svelte.js';

  function close() {
    ui.welcomeDone = true;
    localStorage.setItem('splice_welcome', '1');
  }
</script>

{#if !ui.welcomeDone}
  <div class="welcome-overlay">
    <div class="welcome-dialog">
      <div class="welcome-head">
        <span class="mono-caps">Welcome to Splice</span>
        <span class="welcome-version mono">v0.1-ALPHA</span>
      </div>
      <div class="welcome-body">
        <p class="welcome-notice mono">⚠ PLEASE READ BEFORE USING</p>
        <ul class="welcome-list">
          <li><span class="w-icon">🖥</span><span><strong>Locally processed only</strong> — all media stays in your browser. Nothing is uploaded to any server.</span></li>
          <li><span class="w-icon">⚙</span><span><strong>Real in-browser engine</strong> — decode, playback, and H.264/AAC MP4 export all run locally via WebCodecs &amp; WebAssembly. Large files or long timelines can take a while to export.</span></li>
          <li><span class="w-icon">📦</span><span><strong>File size limits</strong> — very large files may cause performance issues depending on your browser and device.</span></li>
          <li><span class="w-icon">✂</span><span><strong>Simple editor only</strong> — Splice is designed for quick cuts, not complex colour grading or effects pipelines.</span></li>
          <li><span class="w-icon">💾</span><span><strong>Auto-saves locally</strong> — your edit is saved to localStorage. Clearing browser data will erase it.</span></li>
        </ul>
        <div class="welcome-divider"></div>
        <ul class="welcome-list">
          <li><span class="w-icon">▶</span>Drag assets from the left rail onto the timeline to build your edit</li>
          <li><span class="w-icon">✂</span>Use blade mode ( B ) or S to split clips at the playhead</li>
          <li><span class="w-icon">⌘</span>Undo / redo with ⌘Z / ⌘⇧Z — full history is tracked</li>
          <li><span class="w-icon">?</span>Press ? anytime to see the full keyboard map</li>
        </ul>
      </div>
      <div class="welcome-foot">
        <button class="btn btn--mono btn--solid" onclick={close}>I UNDERSTAND — GET STARTED</button>
      </div>
    </div>
  </div>
{/if}
