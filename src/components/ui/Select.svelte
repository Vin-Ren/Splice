<script lang="ts">
  import { tick } from 'svelte';
  import { ChevronDown, Check } from '@lucide/svelte';

  type Option = { value: string; label: string; disabled?: boolean };
  let {
    value,
    options,
    label,
    onchange,
    disabled = false
  }: {
    value: string;
    options: Option[];
    label: string;
    onchange: (value: string) => void;
    disabled?: boolean;
  } = $props();
  const id = $props.id();
  let trigger: HTMLButtonElement;
  let menu: HTMLDivElement;
  let open = $state(false);
  let active = $state(0);
  let position = $state('');
  let search = '';
  let lastSearch = 0;
  const selected = $derived(options.find((option) => option.value === value));

  function place() {
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const up = below < 180 && above > below;
    const height = Math.min(260, Math.max(40, up ? above : below));
    const width = Math.min(rect.width, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    position = `left:${left}px;width:${width}px;max-height:${height}px;${up ? `bottom:${window.innerHeight - rect.top + 4}px;top:auto` : `top:${rect.bottom + 4}px;bottom:auto`}`;
  }
  function scrollActive() {
    menu?.querySelector(`#${id}-option-${active}`)?.scrollIntoView({ block: 'nearest' });
  }
  async function show() {
    if (disabled || !options.length) return;
    active = Math.max(
      0,
      options.findIndex((option) => option.value === value && !option.disabled)
    );
    place();
    menu.showPopover();
    open = true;
    await tick();
    scrollActive();
    trigger.focus();
  }
  function close() {
    menu?.hidePopover();
    open = false;
    search = '';
  }
  function choose(index: number) {
    if (options[index]?.disabled) return;
    onchange(options[index].value);
    close();
    trigger.focus();
  }
  function move(direction: number) {
    for (let offset = 1; offset <= options.length; offset++) {
      const index = (active + direction * offset + options.length) % options.length;
      if (!options[index].disabled) {
        active = index;
        scrollActive();
        return;
      }
    }
  }
  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      close();
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (!open) {
        void show();
        return;
      }
      if (event.key === 'ArrowDown') move(1);
      else if (event.key === 'ArrowUp') move(-1);
      else if (event.key === 'Home') {
        active = options.length - 1;
        move(1);
      } else if (event.key === 'End') {
        active = 0;
        move(-1);
      } else choose(active);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      const now = performance.now();
      search = now - lastSearch > 700 ? event.key : search + event.key;
      lastSearch = now;
      if (!open) void show();
      const query = search.toLowerCase();
      for (let offset = 1; offset <= options.length; offset++) {
        const index = (active + offset) % options.length;
        if (!options[index].disabled && options[index].label.toLowerCase().startsWith(query)) {
          active = index;
          scrollActive();
          break;
        }
      }
    }
  }
  $effect(() => {
    if (!open) return;
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  });
</script>

<button
  bind:this={trigger}
  type="button"
  class="ds-select-trigger"
  role="combobox"
  aria-label={label}
  aria-expanded={open}
  aria-controls={`${id}-listbox`}
  aria-haspopup="listbox"
  aria-activedescendant={open ? `${id}-option-${active}` : undefined}
  data-value={value}
  {disabled}
  onkeydown={onKey}
  onclick={() => (open ? close() : show())}
>
  <span>{selected?.label ?? 'Select…'}</span><ChevronDown size={14} aria-hidden="true" />
</button>
<div
  bind:this={menu}
  popover="auto"
  class="ds-menu ds-select-list"
  id={`${id}-listbox`}
  role="listbox"
  aria-label={label}
  style={position}
  ontoggle={(event) => {
    open = event.newState === 'open';
  }}
>
  {#each options as option, index (option.value)}
    <button
      type="button"
      class="ds-menu-item ds-select-option"
      class:is-highlighted={active === index}
      role="option"
      aria-selected={option.value === value}
      disabled={option.disabled}
      tabindex="-1"
      id={`${id}-option-${index}`}
      data-value={option.value}
      onpointermove={() => (active = index)}
      onclick={() => choose(index)}
    >
      <span>{option.label}</span>
      {#if option.value === value}<Check size={14} aria-hidden="true" />{/if}
    </button>
  {/each}
</div>
