<script lang="ts">
  import { dispatch, canUndo, canRedo, project } from '../state/document.svelte.js';
  import { ui, openChangelog, setTheme } from '../state/ui.svelte.js';
  import {
    Settings,
    ArrowUpFromLine as ExportIcon,
    Undo2,
    Redo2,
    Ellipsis,
    Flag,
    Sun,
    Moon,
    Monitor,
    Info,
    Keyboard,
    BookOpen,
    History,
    ChevronDown
  } from '@lucide/svelte';

  let {
    onExport,
    onProjectSettings
  }: {
    onExport?: () => void;
    onProjectSettings?: () => void;
  } = $props();

  let lastBurst = -Infinity;
  function celebrate(event: MouseEvent) {
    if (
      matchMedia('(prefers-reduced-motion: reduce)').matches ||
      performance.now() - lastBurst < 1500
    )
      return;
    lastBurst = performance.now();
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    for (let i = 0; i < 28; i++) {
      const piece = document.createElement('span');
      piece.setAttribute('aria-hidden', 'true');
      Object.assign(piece.style, {
        position: 'fixed',
        pointerEvents: 'none',
        zIndex: '10000',
        width: '6px',
        height: '9px',
        left: `${bounds.left + bounds.width / 2}px`,
        top: `${bounds.top + bounds.height / 2}px`,
        background: ['#13b9cf', '#ead145', '#de6a9f', '#53bb87'][i % 4]
      });
      document.body.append(piece);
      const dx = (Math.random() - 0.5) * 320;
      const animation = piece.animate(
        [
          { transform: 'translate(0, 0) rotate(0)', opacity: 1 },
          {
            transform: `translate(${dx}px, ${-50 - Math.random() * 60}px) rotate(180deg)`,
            opacity: 1,
            offset: 0.35
          },
          { transform: `translate(${dx * 1.4}px, 200px) rotate(500deg)`, opacity: 0 }
        ],
        { duration: 1000 + Math.random() * 500, easing: 'ease-out' }
      );
      animation.onfinish = () => piece.remove();
      animation.oncancel = () => piece.remove();
    }
  }

  // "⋯ More" overflow menu holding the secondary actions (shortcuts / guide / report).
  let moreOpen = $state(false);

  function focusMore() {
    document.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.focus();
  }

  function onGlobalKeydown(event: KeyboardEvent) {
    if (moreOpen && event.key === 'Escape') {
      moreOpen = false;
      document.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.focus();
    }
  }

  function onAppearanceKeydown(event: KeyboardEvent) {
    const themes = ['system', 'light', 'dark'] as const;
    const index = themes.indexOf(ui.theme);
    let nextIndex = index;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown')
      nextIndex = (index + 1) % themes.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      nextIndex = (index + themes.length - 1) % themes.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = themes.length - 1;
    else return;
    event.preventDefault();
    const nextTheme = themes[nextIndex];
    setTheme(nextTheme);
    document.querySelector<HTMLButtonElement>(`[data-theme-option="${nextTheme}"]`)?.focus();
  }

  function handleExport() {
    if (ui.exportJob?.status === 'running') return;
    onExport?.();
  }

  function openAbout() {
    moreOpen = false;
    ui.aboutOpen = true;
  }

  function openShortcuts() {
    focusMore();
    moreOpen = false;
    ui.shortcutsOpen = true;
  }
  function openGuide() {
    focusMore();
    moreOpen = false;
    ui.onboardingVisible = true;
    localStorage.removeItem('splice_onboard');
  }
  function openReport() {
    focusMore();
    moreOpen = false;
    ui.reportOpen = true;
  }
</script>

<svelte:window onkeydown={onGlobalKeydown} />

<header class="topbar">
  <!-- Lead: wordmark + current project (opens project settings/switcher) -->
  <div class="topbar-lead">
    <button class="topbar-brand mono-caps brand-button" aria-label="Splice" onclick={celebrate}
      >SPLICE</button
    >
    <button
      class="topbar-project"
      data-tip="Manage projects"
      disabled={ui.exportJob?.status === 'running'}
      onclick={() => (ui.projectManagerOpen = true)}
    >
      <span class="proj-name-label">{project.name || 'Untitled Project'}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </button>
  </div>

  <div class="topbar-actions">
    <div class="topbar-group">
      <button
        class="btn btn--icon mobile-hide"
        data-tip="Project settings"
        onclick={() => onProjectSettings?.()}><Settings size={14} /> SETTINGS</button
      >
    </div>
    <span class="tb-div mobile-hide"></span>
    <div class="topbar-group">
      <button
        class="btn btn--icon"
        disabled={!canUndo.value}
        onclick={() => dispatch({ type: 'UNDO' })}
        data-tip="Undo ( ⌘Z )"><Undo2 size={14} /><span class="btn-label">UNDO</span></button
      >
      <button
        class="btn btn--icon"
        disabled={!canRedo.value}
        onclick={() => dispatch({ type: 'REDO' })}
        data-tip="Redo ( ⌘⇧Z )"><Redo2 size={14} /><span class="btn-label">REDO</span></button
      >
    </div>
    <span class="tb-div"></span>

    <!-- Overflow menu: shortcuts / guide / report -->
    <div class="tb-more">
      <button
        class="btn btn--icon"
        data-tip="More"
        aria-label="More options"
        aria-controls="tb-more-popover"
        aria-expanded={moreOpen}
        onclick={() => (moreOpen = !moreOpen)}><Ellipsis size={16} /></button
      >
      {#if moreOpen}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="tb-more-backdrop" onclick={() => (moreOpen = false)}></div>
        <div class="ds-menu tb-more-menu" id="tb-more-popover">
          <div class="tb-more-label">APPEARANCE</div>
          <div
            class="tb-theme-options"
            role="radiogroup"
            aria-label="Appearance"
            tabindex="-1"
            onkeydown={onAppearanceKeydown}
          >
            <button
              class="ds-menu-item tb-more-item"
              role="radio"
              aria-checked={ui.theme === 'system'}
              tabindex={ui.theme === 'system' ? 0 : -1}
              data-theme-option="system"
              onclick={() => setTheme('system')}><Monitor size={14} /> System</button
            >
            <button
              class="ds-menu-item tb-more-item"
              role="radio"
              aria-checked={ui.theme === 'light'}
              tabindex={ui.theme === 'light' ? 0 : -1}
              data-theme-option="light"
              onclick={() => setTheme('light')}><Sun size={14} /> Light</button
            >
            <button
              class="ds-menu-item tb-more-item"
              role="radio"
              aria-checked={ui.theme === 'dark'}
              tabindex={ui.theme === 'dark' ? 0 : -1}
              data-theme-option="dark"
              onclick={() => setTheme('dark')}><Moon size={14} /> Dark</button
            >
          </div>
          <button
            class="ds-menu-item tb-more-item tb-mobile-settings"
            onclick={() => {
              focusMore();
              moreOpen = false;
              onProjectSettings?.();
            }}><Settings size={14} aria-hidden="true" /> Project Settings</button
          >
          <button class="ds-menu-item tb-more-item" onclick={openAbout}
            ><Info size={14} aria-hidden="true" /> About Splice</button
          >
          <button class="ds-menu-item tb-more-item" onclick={openShortcuts}
            ><Keyboard size={14} aria-hidden="true" /> Keyboard shortcuts
            <span class="tb-more-key mono">?</span></button
          >
          <button
            class="ds-menu-item tb-more-item"
            onclick={() => {
              focusMore();
              moreOpen = false;
              openChangelog();
            }}><History size={14} aria-hidden="true" /> What's new</button
          >
          <button class="ds-menu-item tb-more-item" onclick={openGuide}
            ><BookOpen size={14} aria-hidden="true" /> Getting started guide</button
          >
          <button class="ds-menu-item tb-more-item" onclick={openReport}
            ><Flag size={14} /> Report an issue</button
          >
        </div>
      {/if}
    </div>

    <button
      class="btn btn--mono btn--solid"
      disabled={ui.exportJob?.status === 'running'}
      data-tip="Export timeline to MP4 (H.264 + AAC)"
      data-guide-export
      onclick={handleExport}
      ><ExportIcon size={14} aria-hidden="true" />{ui.exportJob?.status === 'running'
        ? `${ui.exportJob.pct}%`
        : 'EXPORT'}</button
    >
  </div>
</header>

<style>
  .brand-button {
    background: transparent;
    color: inherit;
    border: 0;
    padding: 0;
    cursor: pointer;
  }
  .brand-button:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 5px;
  }
</style>
