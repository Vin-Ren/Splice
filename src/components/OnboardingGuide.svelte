<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import { doc, assets, canRedo } from '../state/document.svelte.js';
  import type { Asset, Clip } from '../utils/helpers.js';
  import { onMount } from 'svelte';
  import {
    FolderOpen,
    Film,
    Move,
    Scissors,
    Square,
    Trash2,
    Timer,
    Search,
    Grip,
    MapPin,
    SlidersHorizontal,
    Download,
    FolderKanban,
    Package,
    Command,
    CircleCheck,
    ChevronLeft,
    ChevronRight
  } from '@lucide/svelte';

  type Step = {
    icon: string;
    title: string;
    text: string;
    keys?: string[];
    done?: () => boolean;
    /** CSS selector of the element to spotlight. No hole when omitted or not found. */
    target?: string;
    /** Switch to this mobile panel before spotlighting (mobile only). */
    panel?: 'media' | 'timeline' | 'props';
  };

  const stepIcons: Record<string, typeof FolderOpen> = {
    'folder-open': FolderOpen,
    film: Film,
    move: Move,
    scissors: Scissors,
    square: Square,
    trash: Trash2,
    timer: Timer,
    search: Search,
    grip: Grip,
    'map-pin': MapPin,
    sliders: SlidersHorizontal,
    download: Download,
    'folder-kanban': FolderKanban,
    package: Package,
    command: Command
  };

  const z0 = ui.zoom;

  const isTrimmed = (c: Clip) => {
    if (c.in > 0.02) return true;
    const a = assets.find((x: Asset) => x.id === c.sourceId);
    return !!a && a.kind !== 'image' && c.out < a.duration - 0.02;
  };

  // Desktop steps — keyboard-centric
  const steps: Step[] = [
    {
      icon: 'folder-open',
      title: 'IMPORT MEDIA',
      text: 'Click + IMPORT in the asset rail, or drag video, audio & image files straight onto it.',
      target: '.rail-head-import',
      done: () => assets.length > 0
    },
    {
      icon: 'film',
      title: 'ADD TO THE TIMELINE',
      text: 'Drag an asset from the rail down onto a track lane. Drop it below all the lanes to auto-create a new track for it.',
      target: '.rail-list',
      done: () => doc.clips.length > 0
    },
    {
      icon: 'move',
      title: 'MOVE CLIPS',
      text: 'Drag a clip sideways to slide it along its track, or up/down onto another track. Edges snap to nearby clips and the playhead.',
      target: '.tl-scroll',
      done: () => ui.tour.moved
    },
    {
      icon: 'scissors',
      title: 'TRIM & SPLIT',
      text: "Drag a clip's left or right edge to trim it. Press B for blade mode then click to cut, or move the playhead and press S to split there. Cuts and trim edges snap nearby; hold Alt to bypass. Escape cancels a trim.",
      keys: ['B', 'S'],
      target: '.tl-scroll',
      done: () => doc.clips.some(isTrimmed)
    },
    {
      icon: 'square',
      title: 'SELECT & DUPLICATE',
      text: 'With CUT and DELETE off, click a clip to select it and edit it in Properties. Shift-click adds or removes clips from the selection. D duplicates the selected clip.',
      keys: ['D', 'Shift-click'],
      target: '.tl-scroll',
      done: () => doc.selectedClipId != null
    },
    {
      icon: 'trash',
      title: 'DELETE CLIPS',
      text: 'Click DELETE in the toolbar to turn on the delete tool. Left-click a clip to remove it and close the gap; Shift-click removes it and keeps the space. Only the clicked clip is deleted. Click DELETE again or press Esc to exit. For selected clips, Del closes the gap; Alt+Del or Shift+Del keeps it. Alt-click DELETE to remove the selection and keep the space.',
      keys: ['Shift-click', 'Esc', 'Del', 'Alt+Del'],
      target: '.tl-tools'
    },
    {
      icon: 'timer',
      title: 'SCRUB & PLAY',
      text: 'Click or drag the ruler (or a lane) to move the red playhead. Space plays, J K L shuttle, , and . step one frame, Home/End jump to the ends.',
      keys: ['Space', 'J', 'K', 'L'],
      target: '.transport',
      done: () => ui.playing || ui.playhead > 0.01
    },
    {
      icon: 'search',
      title: 'ZOOM & PAN',
      text: 'Ctrl/command+scroll (or scroll over the ruler) to zoom; Shift+scroll to pan sideways. F fits the whole sequence, + and − step the zoom.',
      keys: ['F', '+', '−'],
      target: '.tl-zoom',
      done: () => Math.abs(ui.zoom - z0) > 0.01
    },
    {
      icon: 'grip',
      title: 'RESIZE THE LAYOUT',
      text: "Drag the dividers to resize panels: the asset rail's right edge, the split between Properties and the preview, and the bar above the timeline.",
      target: '.resize-handle--v',
      done: () => ui.tour.resized
    },
    {
      icon: 'film',
      title: 'TRACKS',
      text: 'Add video/audio tracks, click M on a track header to mute, double-click a head to rename, and right-click to reorder or remove. Upper tracks composite over lower ones.',
      target: '.tl-tools',
      done: () => ui.tour.tracks
    },
    {
      icon: 'map-pin',
      title: 'TIMELINE MARKERS',
      text: 'Press M to drop a marker at the playhead (or click + MARKER in the toolbar). Press M again on a marker or double-click its flag to edit label & color. Drag flags along the ruler to snap to cuts. Jump with Shift+M and ⌥/command+Shift+M, or delete with ⌥M.',
      keys: ['M', 'Shift+M', 'Alt+M'],
      target: '.tl-tools',
      done: () => doc.markers.length > 0
    },
    {
      icon: 'sliders',
      title: 'CLIP PROPERTIES',
      text: 'With a clip selected, dial in speed, gain, and exact start / duration / end. Trim its edges to the playhead with I and O.',
      keys: ['I', 'O'],
      target: '.props.panel',
      done: () =>
        doc.clips.some((c) => Math.abs(c.speed - 1) > 0.001 || Math.abs(c.gain - 1) > 0.001)
    },
    {
      icon: 'download',
      title: 'EXPORT',
      text: 'Render to MP4 (H.264/AAC) or WebM at any resolution & fps. Fast Remux copies compatible clips losslessly — no re-encode. Watch the log for live progress detail.',
      target: '.btn.btn--solid',
      done: () => ui.tour.exported
    },
    {
      icon: 'folder-kanban',
      title: 'PROJECTS',
      text: 'Open the project name to switch projects or manage .splice files. Use Project Settings for this project’s name and export defaults.',
      target: '.topbar-project',
      done: () => ui.tour.openedProjects
    },
    {
      icon: 'package',
      title: 'SHARE A PROJECT',
      text: 'Download a .splice from Projects, then zip it alongside the asset files. The recipient opens the .splice and re-imports the folder — clips relink by filename.',
      target: '.topbar-lead',
      done: () => ui.tour.sharedFile
    },
    {
      icon: 'command',
      title: 'UNDO ANYTHING',
      text: 'Full undo / redo history (commandZ / command⇧Z), and your edit also survives a page reload — nothing is lost. Try an undo now.',
      keys: ['commandZ', 'command⇧Z'],
      target: '.topbar-actions',
      done: () => canRedo.value
    }
  ];

  // Mobile steps — touch-centric, no keyboard shortcuts
  const mobileSteps: Step[] = [
    {
      icon: 'folder-open',
      title: 'IMPORT MEDIA',
      text: 'Tap + IMPORT to pick video, audio & image files from your device.',
      target: '.rail-head-actions',
      panel: 'media',
      done: () => assets.length > 0
    },
    {
      icon: 'film',
      title: 'ADD TO TIMELINE',
      text: 'Tap + ADD on any asset, or long-press it for more options. The clip lands at the current playhead position.',
      target: '.rail-list',
      panel: 'media',
      done: () => doc.clips.length > 0
    },
    {
      icon: 'move',
      title: 'MOVE CLIPS',
      text: 'Drag a clip left or right to reposition it, or up/down onto another track. Edges snap to nearby clips.',
      target: '.tl-scroll',
      panel: 'timeline',
      done: () => ui.tour.moved
    },
    {
      icon: 'scissors',
      title: 'TRIM & SPLIT',
      text: "Drag a clip's left or right edge to trim it. Tap a clip to select it, then tap Split in the action bar to cut at the playhead.",
      target: '.tl-scroll',
      panel: 'timeline',
      done: () => doc.clips.some(isTrimmed)
    },
    {
      icon: 'square',
      title: 'SELECT & EDIT',
      text: 'With CUT and DELETE off, tap a clip to select it. The action bar shows Split, Dup (duplicate), Del (delete and close the gap), and Props (open Properties). To keep the space when deleting, long-press the clip and choose Delete · keep space. You can also tap DELETE in the timeline toolbar, then tap clips to delete and close their gaps. Tap DELETE again to exit.',
      target: '.tl-scroll',
      panel: 'timeline',
      done: () => doc.selectedClipId != null
    },
    {
      icon: 'timer',
      title: 'SCRUB & PLAY',
      text: 'Drag the scrub bar or tap the ruler to move the playhead. Tap the play button in the transport controls to play/pause.',
      target: '.transport',
      done: () => ui.playing || ui.playhead > 0.01
    },
    {
      icon: 'search',
      title: 'ZOOM & PAN',
      text: 'Pinch on the timeline to zoom in and out. Drag sideways to pan. Tap + or − in the toolbar to step the zoom.',
      target: '.tl-zoom',
      panel: 'timeline',
      done: () => Math.abs(ui.zoom - z0) > 0.01
    },
    {
      icon: 'film',
      title: 'TRACKS',
      text: 'Tap +VID or +AUD in the timeline footer to add tracks. Tap M to mute. Long-press a track header to rename or remove it.',
      target: '.tl-tools',
      panel: 'timeline',
      done: () => ui.tour.tracks
    },
    {
      icon: 'map-pin',
      title: 'MARKERS',
      text: 'Long-press the timeline or ruler to drop a marker. Tap a marker to seek, drag its flag to reposition, or long-press it to edit its label and color.',
      target: '.tl-scroll',
      panel: 'timeline',
      done: () => doc.markers.length > 0
    },
    {
      icon: 'sliders',
      title: 'CLIP PROPERTIES',
      text: 'Tap a clip, then tap Props (or the Properties tab) to adjust speed, gain, and exact start / duration / end.',
      target: '.props.panel',
      panel: 'props',
      done: () =>
        doc.clips.some((c) => Math.abs(c.speed - 1) > 0.001 || Math.abs(c.gain - 1) > 0.001)
    },
    {
      icon: 'download',
      title: 'EXPORT',
      text: 'Tap EXPORT in the top bar to render an MP4 or WebM. The log shows live progress. Set resolution & fps in Project Settings.',
      target: '.btn.btn--solid',
      done: () => ui.tour.exported
    },
    {
      icon: 'folder-kanban',
      title: 'PROJECTS',
      text: 'Tap the project name to switch projects or manage .splice files. Open Project Settings to rename this project or change its export defaults.',
      target: '.topbar-project',
      done: () => ui.tour.openedProjects
    },
    {
      icon: 'command',
      title: 'UNDO ANYTHING',
      text: 'Tap the undo / redo buttons in the top bar. Your edits survive a page reload — nothing is lost.',
      target: '.topbar-actions',
      done: () => canRedo.value
    }
  ];

  // Mirror the mobile CSS breakpoint
  const mq =
    typeof window !== 'undefined'
      ? window.matchMedia('(max-width: 768px), (max-height: 540px) and (orientation: landscape)')
      : null;
  let isMobile = $state(mq?.matches ?? false);
  $effect(() => {
    if (!mq) return;
    const handler = (e: MediaQueryListEvent) => {
      isMobile = e.matches;
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  });

  const activeSteps = $derived(isMobile ? mobileSteps : steps);

  let step = $state(0);

  // Clamp step when switching between desktop/mobile step sets
  $effect(() => {
    if (step >= activeSteps.length) step = activeSteps.length - 1;
  });

  const isLast = $derived(step === activeSteps.length - 1);
  const progress = $derived(((step + 1) / activeSteps.length) * 100);

  const completed = $derived(new Set(activeSteps.flatMap((s, i) => (s.done?.() ? [i] : []))));
  const curDone = $derived(completed.has(step));
  const ActiveStepIcon = $derived(stepIcons[activeSteps[step]?.icon] ?? CircleCheck);
  const doneCount = $derived(completed.size);

  const doneOnArrival = new Set<number>();
  const autoAdvanced = new Set<number>();
  function recordArrival(i: number) {
    if (activeSteps[i].done?.()) doneOnArrival.add(i);
  }
  recordArrival(0);

  function goTo(i: number) {
    step = i;
    recordArrival(i);
  }

  function dismiss() {
    ui.onboardingVisible = false;
    localStorage.setItem('splice_onboard', '1');
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.focus()
    );
  }

  function next() {
    if (step < activeSteps.length - 1) goTo(step + 1);
    else dismiss();
  }
  function prev() {
    if (step > 0) goTo(step - 1);
  }

  $effect(() => {
    const i = step;
    if (!activeSteps[i].done || !completed.has(i)) return;
    if (doneOnArrival.has(i) || autoAdvanced.has(i) || i >= activeSteps.length - 1) return;
    autoAdvanced.add(i);
    const t = setTimeout(() => {
      if (step === i) goTo(i + 1);
    }, 1200);
    return () => clearTimeout(t);
  });

  // ── Spotlight / backdrop ─────────────────────────────────────────────────────
  const PAD = 8;

  let spotRect = $state<DOMRect | null>(null);
  let cardEl: HTMLElement | undefined = $state();
  let cardPos = $state<{ left: number; top: number } | null>(null);

  function computeCardPos() {
    if (!cardEl) return;
    const cRect = cardEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 14;
    const cH = cRect.height || 220;
    const cW = cRect.width || 300;

    if (!spotRect) {
      cardPos = {
        left: Math.max(margin, (vw - cW) / 2),
        top: Math.max(margin, (vh - cH) / 2)
      };
      return;
    }

    const r = spotRect;
    const spaceBelow = vh - r.bottom - PAD;
    const spaceAbove = r.top - PAD;
    const spaceRight = vw - r.right - PAD;
    const spaceLeft = r.left - PAD;

    let left: number, top: number;

    if (spaceBelow >= cH + margin) {
      top = r.bottom + PAD + margin;
      left = r.left + r.width / 2 - cW / 2;
    } else if (spaceAbove >= cH + margin) {
      top = r.top - PAD - cH - margin;
      left = r.left + r.width / 2 - cW / 2;
    } else if (spaceRight >= cW + margin) {
      left = r.right + PAD + margin;
      top = r.top + r.height / 2 - cH / 2;
    } else if (spaceLeft >= cW + margin) {
      left = r.left - PAD - cW - margin;
      top = r.top + r.height / 2 - cH / 2;
    } else {
      // No adjacent room — float near target vertically
      left = (vw - cW) / 2;
      top = Math.max(margin, r.top - cH - PAD - margin);
      if (top < margin) top = Math.min(vh - cH - margin, r.bottom + PAD + margin);
    }

    left = Math.max(margin, Math.min(vw - cW - margin, left));
    top = Math.max(margin, Math.min(vh - cH - margin, top));
    cardPos = { left, top };
  }

  function applySpotlight() {
    const currentStep = activeSteps[step];
    const sel = currentStep?.target;
    const el = sel ? document.querySelector(sel) : null;
    spotRect = el ? el.getBoundingClientRect() : null;
    computeCardPos();
  }

  $effect(() => {
    if (!ui.onboardingVisible) {
      spotRect = null;
      cardPos = null;
      return;
    }
    const currentStep = activeSteps[step];

    // Switch to the right mobile panel before spotlighting
    if (isMobile && currentStep.panel) {
      ui.mobilePanel = currentStep.panel;
    }

    // Two rAFs: first for panel DOM switch, second for layout flush
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        applySpotlight();
      })
    );
  });

  onMount(() => {
    const onResize = () => {
      if (ui.onboardingVisible) applySpotlight();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  });

  // ── Swipe navigation (mobile) ────────────────────────────────────────────────
  let swipeStartX = 0;
  let swipeStartY = 0;
  function onSwipeStart(e: PointerEvent) {
    swipeStartX = e.clientX;
    swipeStartY = e.clientY;
  }
  function onSwipeEnd(e: PointerEvent) {
    const dx = e.clientX - swipeStartX;
    const dy = e.clientY - swipeStartY;
    if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 40) {
      if (dx < 0) next();
      else prev();
    }
  }

  // ── Arrow-key navigation (desktop only) ─────────────────────────────────────
  $effect(() => {
    if (!ui.onboardingVisible || isMobile) return;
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
  <!-- SVG backdrop: darkens everything with a cut-out around the target.
       pointer-events:none so "try it" interactions still reach the highlighted area. -->
  <svg class="ob-backdrop" xmlns="http://www.w3.org/2000/svg">
    {#if spotRect}
      {@const rx = spotRect.left - PAD}
      {@const ry = spotRect.top - PAD}
      {@const rw = spotRect.width + PAD * 2}
      {@const rh = spotRect.height + PAD * 2}
      <defs>
        <mask id="ob-hole">
          <rect width="100%" height="100%" fill="white" />
          <rect x={rx} y={ry} width={rw} height={rh} fill="black" />
        </mask>
      </defs>
      <rect width="100%" height="100%" fill="rgba(0,0,0,0.72)" mask="url(#ob-hole)" />
      <!-- Pulsing highlight ring around the spotlighted element -->
      <rect
        x={rx}
        y={ry}
        width={rw}
        height={rh}
        fill="none"
        stroke="rgba(255,255,255,0.88)"
        stroke-width="2"
        class="ob-ring"
      />
    {:else}
      <rect width="100%" height="100%" fill="rgba(0,0,0,0.72)" />
    {/if}
  </svg>

  <!-- Onboarding card — dynamically positioned near the spotlighted element -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="onboarding"
    style={cardPos ? `left:${cardPos.left}px;top:${cardPos.top}px` : ''}
    bind:this={cardEl}
    onpointerdown={onSwipeStart}
    onpointerup={onSwipeEnd}
  >
    <div class="onboarding-progress">
      <div class="onboarding-progress-fill" style="width:{progress}%"></div>
    </div>
    <div class="onboarding-head">
      <span class="mono-caps" style="color:var(--bg);font-size:10px">
        GETTING STARTED
        <span class="onboarding-pager"
          >{step + 1}/{activeSteps.length}{#if doneCount > 0}
            &middot; {doneCount} &#x2713;{/if}</span
        >
      </span>
      <button class="onboarding-close-btn mono" onclick={dismiss} data-tip="Skip the tour ( Esc )"
        >SKIP</button
      >
    </div>
    <div class="onboarding-body">
      {#if curDone}
        <div class="onboarding-icon"><CircleCheck size={22} /></div>
      {:else}
        <div class="onboarding-icon"><ActiveStepIcon size={22} /></div>
      {/if}
      <div class="onboarding-copy">
        <div class="onboarding-title mono-caps">{activeSteps[step].title}</div>
        <div class="onboarding-text">{activeSteps[step].text}</div>
        {#if !isMobile && activeSteps[step].keys}
          <div class="onboarding-keys">
            {#each activeSteps[step].keys ?? [] as key}
              <span class="kbd mono">{key}</span>
            {/each}
          </div>
        {/if}
        {#if curDone}
          <div class="onboarding-done mono">&#x2713; DONE{isLast ? '' : ' — NICE!'}</div>
        {:else if activeSteps[step].done}
          <div class="onboarding-try mono">&#x21B3; TRY IT — this checks off automatically</div>
        {/if}
      </div>
    </div>
    <div class="onboarding-foot">
      <div class="onboarding-dots">
        {#each activeSteps as _, i}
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
          <button
            class="btn btn--icon"
            aria-label="Previous step"
            onclick={prev}
            data-tip="Previous ( ← )"><ChevronLeft size={16} aria-hidden="true" /></button
          >
        {/if}
        <button
          class="btn btn--mono btn--solid{curDone && !isLast ? ' is-ready' : ''}"
          onclick={next}
        >
          {#if isLast}DONE{:else}NEXT <ChevronRight size={14} aria-hidden="true" />{/if}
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
