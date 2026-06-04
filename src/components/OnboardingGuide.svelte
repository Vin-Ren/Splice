<script lang="ts">
  import { ui } from '../state/ui.svelte.js';

  const steps = [
    { icon: '📂', title: 'IMPORT MEDIA', text: 'Click IMPORT in the top bar, or drag files from your computer directly onto the asset rail on the left.' },
    { icon: '🎬', title: 'ADD TO TIMELINE', text: 'Drag an asset from the rail onto a timeline lane. Drop below all lanes to auto-create a new track.' },
    { icon: '✂', title: 'TRIM & SPLIT', text: 'Drag clip edges to trim. Press B for blade mode and click to split. Press S to split at the playhead.' },
    { icon: '⌘', title: 'UNDO ANYTHING', text: 'Full history with Cmd+Z / Cmd+Shift+Z. Your edit also survives a page reload.' },
  ];

  let step = $state(0);

  function dismiss() {
    ui.onboardingVisible = false;
    localStorage.setItem('splice_onboard', '1');
  }

  function next() {
    if (step < steps.length - 1) step++; else dismiss();
  }
  function prev() {
    if (step > 0) step--;
  }
</script>

{#if ui.onboardingVisible}
  <div class="onboarding">
    <div class="onboarding-head">
      <span class="mono-caps" style="color:var(--bg);font-size:10px">
        GETTING STARTED
        <span class="onboarding-pager">{step + 1}/{steps.length}</span>
      </span>
      <button class="onboarding-close-btn mono" onclick={dismiss}>CLOSE</button>
    </div>
    <div class="onboarding-body">
      <div class="onboarding-icon">{steps[step].icon}</div>
      <div>
        <div class="onboarding-title mono-caps">{steps[step].title}</div>
        <div class="onboarding-text">{steps[step].text}</div>
      </div>
    </div>
    <div class="onboarding-foot">
      <div class="onboarding-dots">
        {#each steps as _, i}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="onboarding-dot{i === step ? ' is-active' : ''}"
            onclick={() => { step = i; }}
            onkeydown={(e) => { if (e.key === 'Enter') step = i; }}
            role="button"
            tabindex="0"
            aria-label="Step {i + 1}"
          ></div>
        {/each}
      </div>
      <div style="display:flex;gap:6px">
        {#if step > 0}
          <button class="btn btn--icon" onclick={prev}>←</button>
        {/if}
        <button class="btn btn--mono btn--solid" onclick={next}>
          {step < steps.length - 1 ? 'NEXT →' : 'DONE'}
        </button>
      </div>
    </div>
  </div>
{/if}
