<script lang="ts">
  import { tick } from 'svelte';
  // Segmented HH:MM:SS.mmm editor. Displays a seconds value as four monospace fields.
  // Edits commit on change; ↑/↓ nudge a segment, ←/→ hop between segments, and typing
  // a full segment auto-advances to the next. Over/underflow rolls (59s + 1 → +1min).
  let {
    value,
    onCommit,
    min = 0,
    tip,
    label = 'Timecode'
  }: {
    value: number;
    onCommit: (sec: number) => void;
    min?: number;
    tip?: string;
    label?: string;
  } = $props();

  type Seg = 'h' | 'm' | 's' | 'ms';
  const SEGS: { key: Seg; pad: number }[] = [
    { key: 'h', pad: 2 },
    { key: 'm', pad: 2 },
    { key: 's', pad: 2 },
    { key: 'ms', pad: 3 }
  ];

  // Plain (non-reactive) refs — used only for focus(); reactivity isn't needed and
  // keeps DOM nodes out of a state proxy.
  const els: (HTMLInputElement | null)[] = [];

  function parts(sec: number): Record<Seg, number> {
    sec = Math.max(0, sec || 0);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    let ms = Math.round((sec - Math.floor(sec)) * 1000);
    if (ms === 1000) return { h, m, s: s + 1, ms: 0 };
    return { h, m, s, ms };
  }

  const p = $derived(parts(value));
  const pad = (n: number, w: number) => String(n).padStart(w, '0');

  function commit(seg: Seg, raw: string) {
    const n = parseInt(raw, 10);
    const next = { ...parts(value), [seg]: Number.isFinite(n) ? Math.max(0, n) : 0 };
    const total = Math.max(min, next.h * 3600 + next.m * 60 + next.s + next.ms / 1000);
    onCommit(total);
  }

  // Commit, then force the edited field to show the authoritative value. Needed because
  // these are controlled inputs: if the result is unchanged (e.g. an empty/duplicate
  // entry) or the parent clamps it (e.g. duration capped to source length), the `value`
  // prop doesn't change, so Svelte wouldn't otherwise reformat the raw text the user typed.
  async function commitAndSync(i: number, el: HTMLInputElement, raw: string) {
    commit(SEGS[i].key, raw);
    await tick();
    el.value = pad(parts(value)[SEGS[i].key], SEGS[i].pad);
  }

  function focusSeg(i: number, atEnd = false) {
    const el = els[i];
    if (!el) return;
    el.focus();
    const pos = atEnd ? el.value.length : 0;
    requestAnimationFrame(() => el.setSelectionRange(pos, pos));
  }

  function onChange(i: number, e: Event) {
    const el = e.target as HTMLInputElement;
    commitAndSync(i, el, el.value);
  }

  function onInput(i: number, e: Event) {
    // Auto-advance once a segment is full (blur commits it on the way out).
    const el = e.target as HTMLInputElement;
    if (el.value.replace(/\D/g, '').length >= SEGS[i].pad && i < SEGS.length - 1) focusSeg(i + 1);
  }

  function onKey(i: number, e: KeyboardEvent) {
    const el = e.target as HTMLInputElement;
    const atStart = (el.selectionStart ?? 0) === 0 && (el.selectionEnd ?? 0) === 0;
    const atEnd =
      (el.selectionStart ?? 0) === el.value.length && (el.selectionEnd ?? 0) === el.value.length;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const cur = parseInt(el.value, 10) || 0;
      commitAndSync(i, el, String(cur + (e.key === 'ArrowUp' ? 1 : -1)));
    } else if (e.key === 'ArrowRight' && atEnd && i < SEGS.length - 1) {
      e.preventDefault();
      focusSeg(i + 1);
    } else if (e.key === 'ArrowLeft' && atStart && i > 0) {
      e.preventDefault();
      focusSeg(i - 1, true);
    } else if (
      (e.key === ':' || e.key === '.' || e.key === 'Tab') &&
      !e.shiftKey &&
      i < SEGS.length - 1
    ) {
      // ':' / '.' jump like a real timecode field.
      if (e.key !== 'Tab') {
        e.preventDefault();
        focusSeg(i + 1);
      }
    } else if (e.key === 'Backspace' && atStart && i > 0) {
      e.preventDefault();
      focusSeg(i - 1, true);
    }
  }

  function selectAll(e: FocusEvent) {
    (e.target as HTMLInputElement).select();
  }
</script>

<span class="tc" role="group" aria-label={label} data-tip={tip}>
  {#each SEGS as seg, i}
    {#if i > 0}<span class="tc-sep">{seg.key === 'ms' ? '.' : ':'}</span>{/if}
    <input
      bind:this={els[i]}
      class="tc-seg{seg.pad === 3 ? ' tc-seg--ms' : ''} mono"
      inputmode="numeric"
      aria-label={`${label}: ${{ h: 'hours', m: 'minutes', s: 'seconds', ms: 'milliseconds' }[seg.key]}`}
      value={pad(p[seg.key], seg.pad)}
      onchange={(e) => onChange(i, e)}
      oninput={(e) => onInput(i, e)}
      onkeydown={(e) => onKey(i, e)}
      onfocus={selectAll}
    />
  {/each}
</span>

<style>
  .tc {
    display: inline-flex;
    align-items: center;
    border: 2px solid var(--ink);
    background: var(--surface);
    padding: 0 8px;
    min-height: var(--control-height);
    border-color: var(--divider);
    border-radius: 0;
    gap: 2px;
  }
  .tc-seg {
    width: 2ch;
    padding: 4px 0;
    border: 0;
    background: transparent;
    color: var(--ink);
    font-size: 13px;
    text-align: center;
    border-radius: 0;
    -moz-appearance: textfield;
    appearance: textfield;
  }
  .tc-seg::-webkit-inner-spin-button,
  .tc-seg::-webkit-outer-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }
  .tc-seg--ms {
    width: 3ch;
  }
  .tc-seg:focus {
    outline: 0;
    background: var(--hover);
    color: var(--ink);
  }
  .tc:hover {
    border-color: var(--ink);
  }
  .tc-seg::selection {
    background: var(--divider);
    color: var(--ink);
  }
  .tc-sep {
    font-size: 13px;
    color: var(--muted);
    user-select: none;
    pointer-events: none;
    font-family: var(--mono);
    margin: 0;
  }

  .tc:focus-within {
    border-color: var(--ink);
    outline: 2px solid var(--divider);
    outline-offset: 2px;
  }
  .tc-seg {
    box-sizing: content-box;
    font-family: var(--mono);
    min-width: 0;
  }
</style>
