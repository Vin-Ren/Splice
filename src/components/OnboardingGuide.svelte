<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { ui } from '../state/ui.svelte.js';
  import { ChevronLeft, ChevronRight, X, BookOpen } from '@lucide/svelte';

  const steps = [
    {
      title: 'Bring in your media',
      action: 'Import',
      detail: 'video, audio or images from your device.',
      tip: 'You can also drop files into the Assets panel.',
      target: '.rail-head-import',
      panel: 'media',
      keys: []
    },
    {
      title: 'Build your timeline',
      action: 'Drag an asset',
      detail: 'onto the timeline to create a clip.',
      tip: 'On touch screens, use the asset’s Add button. Drop below the tracks to create a new one.',
      target: '.rail-list',
      panel: 'media',
      keys: []
    },
    {
      title: 'Keep the best parts',
      action: 'Drag either clip edge',
      detail: 'to trim. Move the playhead and split a clip into two.',
      tip: 'Select a clip first. Each edit can be undone.',
      target: '.tl-scroll',
      panel: 'timeline',
      keys: ['S · Split', 'Ctrl / ⌘ Z · Undo']
    },
    {
      title: 'Watch your edit',
      action: 'Press Play',
      detail: 'to preview the timeline.',
      tip: 'Adjust the preview volume and playback speed beside the transport controls.',
      target: '.transport',
      panel: 'timeline',
      keys: ['Space · Play / Pause']
    },
    {
      title: 'Fine-tune a clip',
      action: 'Select a clip',
      detail: 'to adjust its timing, speed, pitch and gain in Properties.',
      tip: 'For a video with audio, Split Audio (Track) gives its sound an independent track.',
      target: '.props.panel',
      panel: 'props',
      keys: []
    },
    {
      title: 'Export and keep a backup',
      action: 'Export',
      detail: 'renders your timeline to a video file.',
      tip: 'Project Settings exports a .splice backup of your edit. Keep the source media alongside it.',
      target: '[data-guide-export]',
      panel: 'timeline',
      keys: []
    }
  ] as const;
  let step = $state(0);
  let card: HTMLElement | undefined = $state();
  let rect = $state<{ left: number; top: number; width: number; height: number } | null>(null);
  let position = $state({ left: 16, top: 16 });
  const current = $derived(steps[step]);
  function dismiss() {
    ui.onboardingVisible = false;
    localStorage.setItem('splice_onboard', '1');
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.focus()
    );
  }
  function update() {
    const mobile = matchMedia(
      '(max-width: 768px), (max-height: 540px) and (orientation: landscape)'
    ).matches;
    const target = document.querySelector(current.target)?.getBoundingClientRect();
    rect =
      target && target.width && target.height
        ? { left: target.left, top: target.top, width: target.width, height: target.height }
        : null;
    const width = card?.offsetWidth ?? 340;
    const height = card?.offsetHeight ?? 280;
    const margin = 16;
    let left = (innerWidth - width) / 2;
    let top = innerHeight - height - margin;
    if (target && !mobile) {
      if (target.right + width + 28 < innerWidth) {
        left = target.right + 20;
        top = target.top;
      } else if (target.left > width + 28) {
        left = target.left - width - 20;
        top = target.top;
      } else if (target.top > height + 28) top = target.top - height - 20;
      else if (target.bottom + height + 28 < innerHeight) top = target.bottom + 20;
    }
    position = {
      left: Math.max(margin, Math.min(innerWidth - width - margin, left)),
      top: Math.max(margin, Math.min(innerHeight - height - margin, top))
    };
  }
  $effect(() => {
    if (!ui.onboardingVisible) {
      step = 0;
      return;
    }
    if (matchMedia('(max-width: 768px), (max-height: 540px) and (orientation: landscape)').matches)
      ui.mobilePanel = current.panel;
    void current;
    void tick().then(update);
  });
  $effect(() => {
    if (!card) return;
    const observer = new ResizeObserver(update);
    observer.observe(card);
    return () => observer.disconnect();
  });
  onMount(() => {
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  });
  function onKey(event: KeyboardEvent) {
    if (
      !ui.onboardingVisible ||
      (event.target as HTMLElement)?.closest(
        'input, textarea, [role="combobox"], [contenteditable="true"]'
      )
    )
      return;
    if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
    }
  }
</script>

<svelte:window onkeydown={onKey} />
{#if ui.onboardingVisible}
  {#if rect}<div
      class="guide-spotlight"
      style={`left:${rect.left - 5}px;top:${rect.top - 5}px;width:${rect.width + 10}px;height:${rect.height + 10}px`}
    ></div>{/if}
  <aside
    class="onboarding guide-card"
    aria-label="Getting started guide"
    bind:this={card}
    style={`left:${position.left}px;top:${position.top}px`}
  >
    <header class="guide-head">
      <span><BookOpen size={16} /> Getting started</span><button
        class="btn btn--icon"
        aria-label="SKIP"
        data-tip="Skip guide"
        onclick={dismiss}><X size={16} /></button
      >
    </header>
    <div class="guide-progress" aria-label={`Step ${step + 1} of ${steps.length}`}>
      {#each steps as _, index}<span class:active={index <= step}></span>{/each}
    </div>
    <div class="guide-copy" aria-live="polite">
      <span class="guide-counter mono">Step {step + 1} of {steps.length}</span>
      <h2>{current.title}</h2>
      <p><strong>{current.action}</strong>{' '}{current.detail}</p>
      <p class="guide-tip">{current.tip}</p>
      {#if current.keys.length}<div class="guide-keys">
          {#each current.keys as key}<kbd>{key}</kbd>{/each}
        </div>{/if}
    </div>
    <footer class="guide-footer">
      <button class="btn" disabled={step === 0} onclick={() => step--}
        ><ChevronLeft size={14} /> Back</button
      ><button
        class="btn btn--solid"
        onclick={() => (step === steps.length - 1 ? dismiss() : step++)}
        >{step === steps.length - 1 ? 'Finish' : 'Next'}<ChevronRight size={14} /></button
      >
    </footer>
  </aside>
{/if}

<style>
  .guide-spotlight {
    position: fixed;
    border: 2px solid var(--ink);
    box-shadow: 0 0 0 9999px #0005;
    z-index: 899;
    pointer-events: none;
  }
  .guide-card {
    position: fixed;
    width: min(350px, calc(100vw - 32px));
    max-height: calc(100dvh - 32px);
    overflow-y: auto;
    z-index: 900;
    background: var(--surface);
    color: var(--ink);
    border: 2px solid var(--ink);
    padding: 0;
    box-shadow: 5px 5px 0 #0003;
  }
  .guide-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 16px;
    border-bottom: 1px solid var(--divider);
  }
  .guide-head > span {
    display: flex;
    align-items: center;
    gap: 8px;
    font: 12px var(--mono);
  }
  .guide-progress {
    display: flex;
    gap: 4px;
    padding: 16px 18px 0;
  }
  .guide-progress span {
    height: 3px;
    flex: 1;
    background: var(--divider);
  }
  .guide-progress span.active {
    background: var(--ink);
  }
  .guide-copy {
    padding: 16px 18px;
  }
  .guide-counter {
    color: var(--muted);
    font-size: 11px;
  }
  h2 {
    font-size: 19px;
    line-height: 1.25;
    margin: 8px 0 14px;
  }
  p {
    font-size: 14px;
    line-height: 1.5;
    margin: 0 0 10px;
  }
  .guide-copy strong {
    font-weight: 600;
  }
  .guide-tip {
    font-size: 12px;
    color: var(--muted);
    margin-bottom: 0;
  }
  .guide-keys {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 14px;
  }
  kbd {
    border: 1px solid var(--divider);
    padding: 4px 6px;
    font: 11px var(--mono);
  }
  .guide-footer {
    display: flex;
    justify-content: space-between;
    padding: 12px 16px;
    border-top: 1px solid var(--divider);
  }
</style>
