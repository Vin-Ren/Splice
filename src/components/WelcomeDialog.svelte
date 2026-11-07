<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import { APP_VERSION } from '../version.js';
  import { LockKeyhole, Zap, HardDrive, Scissors, Smartphone } from '@lucide/svelte';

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
        <p class="welcome-tagline">
          A fast, <strong>fully local</strong> video editor for quick cuts — trim, arrange, export. No
          accounts, no uploads.
        </p>
        <ul class="welcome-list">
          <li>
            <span class="w-icon"><LockKeyhole size={16} /></span><span
              ><strong>Private</strong> — your media never leaves this browser. Nothing is uploaded.</span
            >
          </li>
          <li>
            <span class="w-icon"><Zap size={16} /></span><span
              ><strong>Runs on your device</strong> — playback &amp; MP4 export happen locally. Big files
              or long timelines can take a while.</span
            >
          </li>
          <li>
            <span class="w-icon"><HardDrive size={16} /></span><span
              ><strong>Saved in this browser</strong> — clearing site data erases projects. Export a
              <em>.splice</em> file to keep one.</span
            >
          </li>
          <li>
            <span class="w-icon"><Scissors size={16} /></span><span
              ><strong>Quick cuts, not effects</strong> — built for simple assembly, not colour grading.</span
            >
          </li>
        </ul>
        <p class="welcome-mobile mono">
          <Smartphone size={14} aria-hidden="true" /> Built for desktop. It works on phones &amp; tablets,
          but a larger screen and a mouse give the best experience.
        </p>
      </div>
      <div class="welcome-foot">
        <span class="welcome-foot-note mono">A quick guided tour starts next.</span>
        <button class="btn btn--mono btn--solid" onclick={close}>GET STARTED</button>
      </div>
    </div>
  </div>
{/if}
