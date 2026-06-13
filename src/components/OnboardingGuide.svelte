<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import { doc, assets, canRedo } from '../state/document.svelte.js';
  import type { Asset, Clip } from '../utils/helpers.js';

  // `done` (optional) makes a step interactive: it lights up / auto-advances once the
  // user actually performs the action, read live from app state. Steps without it are
  // informational and advanced manually.
  type Step = { icon: string; title: string; text: string; keys?: string[]; done?: () => boolean };

  // Baselines captured when the guide first mounts, so "you zoomed" / "you added a
  // track" compare against the state at the start rather than absolute values.
  const z0 = ui.zoom;

  const isTrimmed = (c: Clip) => {
    if (c.in > 0.02) return true;
    const a = assets.find((x: Asset) => x.id === c.sourceId);
    return !!a && a.kind !== 'image' && c.out < a.duration - 0.02;
  };

  const steps: Step[] = [
    {
      icon: '📂',
      title: 'IMPORT MEDIA',
      text: 'Click + IMPORT in the asset rail, or drag video, audio & image files straight onto it.',
      done: () => assets.length > 0
    },
    {
      icon: '🎬',
      title: 'ADD TO THE TIMELINE',
      text: 'Drag an asset from the rail down onto a track lane. Drop it below all the lanes to auto-create a new track for it.',
      done: () => doc.clips.length > 0
    },
    {
      icon: '↔',
      title: 'MOVE CLIPS',
      text: 'Drag a clip sideways to slide it along its track, or up/down onto another track to restack it. Edges snap to nearby clips and the playhead.',
      done: () => ui.tour.moved
    },
    {
      icon: '✂',
      title: 'TRIM & SPLIT',
      text: 'Drag a clip’s left or right edge to trim it. Press B for blade mode then click to cut, or move the playhead and press S to split there.',
      keys: ['B', 'S'],
      done: () => doc.clips.some(isTrimmed)
    },
    {
      icon: '▢',
      title: 'SELECT & DELETE',
      text: 'Click a clip to select it (then edit it in Properties). D duplicates it; Del removes it and closes the gap, while ⌥Del leaves the gap.',
      keys: ['D', 'Del', '⌥Del'],
      done: () => doc.selectedClipId != null
    },
    {
      icon: '⏱',
      title: 'SCRUB & PLAY',
      text: 'Click or drag the ruler (or a lane) to move the red playhead. Space plays, J K L shuttle, , and . step one frame, Home/End jump to the ends.',
      keys: ['Space', 'J', 'K', 'L'],
      done: () => ui.playing || ui.playhead > 0.01
    },
    {
      icon: '🔍',
      title: 'ZOOM & PAN',
      text: 'Ctrl/⌘+scroll (or scroll over the ruler) to zoom; Shift+scroll to pan sideways. F fits the whole sequence, + and − step the zoom.',
      keys: ['F', '+', '−'],
      done: () => Math.abs(ui.zoom - z0) > 0.01
    },
    {
      icon: '⠿',
      title: 'RESIZE THE LAYOUT',
      text: 'Drag the dividers to resize panels: the asset rail’s right edge, the split between Properties and the preview, and the bar above the timeline. Collapse the rail with the ‹ button.',
      done: () => ui.tour.resized
    },
    {
      icon: '🎞',
      title: 'TRACKS',
      text: 'Add video/audio tracks, mute with M, double-click a head to rename, and right-click to reorder or remove. Upper tracks composite over lower ones.',
      keys: ['M'],
      done: () => ui.tour.tracks
    },
    {
      icon: '🎚',
      title: 'CLIP PROPERTIES',
      text: 'With a clip selected, dial in speed, gain, and exact start / duration / end. Trim its edges to the playhead with I and O.',
      keys: ['I', 'O'],
      done: () =>
        doc.clips.some((c) => Math.abs(c.speed - 1) > 0.001 || Math.abs(c.gain - 1) > 0.001)
    },
    {
      icon: '⤓',
      title: 'EXPORT',
      text: 'Render to MP4 (H.264/AAC) or WebM at any resolution & fps. Fast Remux copies compatible clips losslessly — no re-encode.',
      done: () => ui.tour.exported
    },
    {
      icon: '🗂',
      title: 'PROJECTS',
      text: 'Switch projects from the title menu, or open ⚙ Settings to rename, tweak export defaults, and export a portable .splice file (timeline & settings, not media).',
      done: () => ui.tour.openedProjects
    },
    {
      icon: '📦',
      title: 'SHARE A PROJECT',
      text: 'Export a .splice from Settings, then zip a folder with it alongside the asset files. The recipient imports the .splice and re-imports the folder (select all) — clips relink by filename.',
      done: () => ui.tour.sharedFile
    },
    {
      icon: '⌘',
      title: 'UNDO ANYTHING',
      text: 'Full undo / redo history (⌘Z / ⌘⇧Z), and your edit also survives a page reload — nothing is lost. Try an undo now.',
      keys: ['⌘Z', '⌘⇧Z'],
      done: () => canRedo.value
    }
  ];

  let step = $state(0);

  const isLast = $derived(step === steps.length - 1);
  const progress = $derived(((step + 1) / steps.length) * 100);

  // Live set of completed step indices (recomputes as app state changes).
  const completed = $derived(new Set(steps.flatMap((s, i) => (s.done?.() ? [i] : []))));
  const curDone = $derived(completed.has(step));
  const doneCount = $derived(completed.size);

  // Steps already complete the moment they're first shown shouldn't auto-advance
  // (e.g. reopening the guide on an existing project) — only ones completed live do.
  const doneOnArrival = new Set<number>();
  const autoAdvanced = new Set<number>();
  function recordArrival(i: number) {
    if (steps[i].done?.()) doneOnArrival.add(i);
  }
  recordArrival(0);

  function goTo(i: number) {
    step = i;
    recordArrival(i);
  }

  function dismiss() {
    ui.onboardingVisible = false;
    localStorage.setItem('splice_onboard', '1');
  }

  function next() {
    if (step < steps.length - 1) goTo(step + 1);
    else dismiss();
  }
  function prev() {
    if (step > 0) goTo(step - 1);
  }

  // Gentle auto-advance: when the active step is completed live, move on after a beat
  // so the user sees the ✓ confirmation first.
  $effect(() => {
    const i = step;
    if (!steps[i].done || !completed.has(i)) return;
    if (doneOnArrival.has(i) || autoAdvanced.has(i) || i >= steps.length - 1) return;
    autoAdvanced.add(i);
    const t = setTimeout(() => {
      if (step === i) goTo(i + 1);
    }, 1200);
    return () => clearTimeout(t);
  });

  // Arrow-key navigation. Capture phase + stopPropagation so the editor's global
  // shortcuts (←/→ step frames, Esc deselects) don't also fire while the guide is up.
  $effect(() => {
    if (!ui.onboardingVisible) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = ((e.target as HTMLElement)?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        prev();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
</script>

{#if ui.onboardingVisible}
  <div class="onboarding">
    <div class="onboarding-progress">
      <div class="onboarding-progress-fill" style="width:{progress}%"></div>
    </div>
    <div class="onboarding-head">
      <span class="mono-caps" style="color:var(--bg);font-size:10px">
        GETTING STARTED
        <span class="onboarding-pager"
          >{step + 1}/{steps.length}{#if doneCount > 0}
            · {doneCount} ✓{/if}</span
        >
      </span>
      <button class="onboarding-close-btn mono" onclick={dismiss} data-tip="Skip the tour ( Esc )"
        >SKIP</button
      >
    </div>
    <div class="onboarding-body">
      <div class="onboarding-icon">{curDone ? '✓' : steps[step].icon}</div>
      <div class="onboarding-copy">
        <div class="onboarding-title mono-caps">{steps[step].title}</div>
        <div class="onboarding-text">{steps[step].text}</div>
        {#if steps[step].keys}
          <div class="onboarding-keys">
            {#each steps[step].keys ?? [] as key}
              <span class="kbd mono">{key}</span>
            {/each}
          </div>
        {/if}
        {#if curDone}
          <div class="onboarding-done mono">✓ DONE{isLast ? '' : ' — NICE!'}</div>
        {:else if steps[step].done}
          <div class="onboarding-try mono">↳ TRY IT — this checks off automatically</div>
        {/if}
      </div>
    </div>
    <div class="onboarding-foot">
      <div class="onboarding-dots">
        {#each steps as _, i}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="onboarding-dot{i === step ? ' is-active' : ''}{completed.has(i)
              ? ' is-done'
              : ''}"
            onclick={() => goTo(i)}
            onkeydown={(e) => {
              if (e.key === 'Enter') goTo(i);
            }}
            role="button"
            tabindex="0"
            aria-label="Step {i + 1}{completed.has(i) ? ' (done)' : ''}"
          ></div>
        {/each}
      </div>
      <div class="onboarding-nav">
        {#if step > 0}
          <button class="btn btn--icon" onclick={prev} data-tip="Previous ( ← )">←</button>
        {/if}
        <button
          class="btn btn--mono btn--solid{curDone && !isLast ? ' is-ready' : ''}"
          onclick={next}
        >
          {isLast ? 'DONE' : 'NEXT →'}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .onboarding-progress {
    height: 3px;
    background: var(--divider);
  }
  .onboarding-progress-fill {
    height: 100%;
    background: var(--ink);
    transition: width 0.2s ease;
  }
  .onboarding-copy {
    min-width: 0;
  }
  .onboarding-keys {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 8px;
  }
  .onboarding-done {
    font-size: 10px;
    letter-spacing: 0.06em;
    color: var(--success);
    margin-top: 8px;
  }
  .onboarding-try {
    font-size: 10px;
    letter-spacing: 0.04em;
    color: var(--muted);
    margin-top: 8px;
  }
  .onboarding-nav {
    display: flex;
    gap: 6px;
  }
  .onboarding-nav .is-ready {
    box-shadow: 0 0 0 2px var(--success);
  }
  .onboarding-dot.is-done {
    background: var(--success);
    border-color: var(--success);
  }
</style>
