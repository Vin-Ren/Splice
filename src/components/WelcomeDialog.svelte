<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import { APP_VERSION } from '../version.js';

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
        <span class="welcome-version mono">v{APP_VERSION} ALPHA</span>
      </div>
      <div class="welcome-body">
        <p class="welcome-notice mono">⚠ PLEASE READ BEFORE USING</p>
        <ul class="welcome-list">
          <li>
            <span class="w-icon">🖥</span><span
              ><strong>Locally processed only</strong> — all media stays in your browser. Nothing is uploaded
              to any server.</span
            >
          </li>
          <li>
            <span class="w-icon">⚙</span><span
              ><strong>Real in-browser engine</strong> — decode, playback, and H.264/AAC MP4 export all
              run locally via WebCodecs &amp; WebAssembly. Large files or long timelines can take a while
              to export.</span
            >
          </li>
          <li>
            <span class="w-icon">📦</span><span
              ><strong>File size limits</strong> — very large files may cause performance issues depending
              on your browser and device.</span
            >
          </li>
          <li>
            <span class="w-icon">✂</span><span
              ><strong>Simple editor only</strong> — Splice is designed for quick cuts, not complex colour
              grading or effects pipelines.</span
            >
          </li>
          <li>
            <span class="w-icon">💾</span><span
              ><strong>Auto-saves locally</strong> — your edit is saved to localStorage. Clearing browser
              data will erase it.</span
            >
          </li>
        </ul>
        <div class="welcome-divider"></div>
        <p class="welcome-notice mono">HOW TO USE</p>
        <ul class="welcome-list">
          <li>
            <span class="w-icon">1</span><span
              ><strong>Import</strong> — click <em>+ IMPORT</em> in the left rail (or drag files in)
              to add video, audio and images. Select an asset to preview it and see its details (and
              an image's length) in the <em>Properties</em> panel.</span
            >
          </li>
          <li>
            <span class="w-icon">2</span><span
              ><strong>Build the timeline</strong> — drag assets onto a track. Drop onto empty space to
              make a new track. Drag clips to move them, or across tracks to restack. Edges snap to clips
              and the playhead.</span
            >
          </li>
          <li>
            <span class="w-icon">3</span><span
              ><strong>Trim &amp; cut</strong> — drag a clip's left/right edge to trim, or select it
              and set exact <em>START / DURATION / END</em> (plus speed &amp; gain) in the
              <em>Properties</em>
              panel. Split at the playhead with <em>S</em>, or toggle blade mode (<em>B</em>) and
              click. <em>Delete</em> ripple-removes (hold <em>Alt</em> to leave a gap).</span
            >
          </li>
          <li>
            <span class="w-icon">4</span><span
              ><strong>Tracks</strong> — add video/audio tracks, mute with <em>M</em>, double-click
              a track name to rename, right-click for more. Upper tracks composite over lower ones.</span
            >
          </li>
          <li>
            <span class="w-icon">5</span><span
              ><strong>Play &amp; navigate</strong> — <em>Space</em> to play/pause,
              <em>J / K / L</em>
              to shuttle, <em>←/→</em> to step, <em>Home/End</em> to jump, <em>↻</em> to toggle
              loop. Scroll to pan; <em>Ctrl/⌘+scroll</em> or scroll over the ruler to zoom;
              <em>F</em> fits.</span
            >
          </li>
          <li>
            <span class="w-icon">6</span><span
              ><strong>Export</strong> — the <em>EXPORT</em> button renders to MP4 (H.264/AAC) or
              WebM. <em>⚡ Fast Remux</em> joins compatible clips with no re-encode — instant and
              lossless. In <em>⚙ Settings</em> set the resolution/format defaults and an optional
              fixed <em>Sequence Length</em>.</span
            >
          </li>
          <li>
            <span class="w-icon">⌘</span><span
              ><strong>Undo / redo</strong> with ⌘Z / ⌘⇧Z (full history). Edits auto-save locally.
              Press <em>?</em> anytime for the full keyboard map.</span
            >
          </li>
        </ul>
      </div>
      <div class="welcome-foot">
        <button class="btn btn--mono btn--solid" onclick={close}>I UNDERSTAND — GET STARTED</button>
      </div>
    </div>
  </div>
{/if}
