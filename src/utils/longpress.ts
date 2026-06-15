// Svelte action: fire a callback when the user presses and holds a touch on the
// element (the touch equivalent of a right-click). Desktop keeps using
// `oncontextmenu`; this only handles `pointerType === 'touch'`, so the two never
// fight. The callback receives the press coordinates so a context menu can open
// where the finger is.
//
//   <div use:longpress={(x, y) => openMenu(x, y, items)}>
//
// Cancels if the finger moves past a small threshold (it's a drag, not a press)
// or lifts before the hold delay. A short vibration confirms the menu when the
// device supports it.

type LongPressHandler = (x: number, y: number, target: EventTarget | null) => void;

const HOLD_MS = 500;
const MOVE_CANCEL_PX = 10;

export function longpress(node: HTMLElement, handler: LongPressHandler) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;
  let target: EventTarget | null = null;
  let fired = false;

  function clear() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
  }

  function onMove(e: PointerEvent) {
    if (
      Math.abs(e.clientX - startX) > MOVE_CANCEL_PX ||
      Math.abs(e.clientY - startY) > MOVE_CANCEL_PX
    )
      clear();
  }

  function onUp() {
    clear();
  }

  function onDown(e: PointerEvent) {
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    fired = false;
    startX = e.clientX;
    startY = e.clientY;
    target = e.target;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    timer = setTimeout(() => {
      timer = null;
      fired = true;
      try {
        navigator.vibrate?.(10);
      } catch {
        /* vibration unsupported / blocked */
      }
      handler(startX, startY, target);
    }, HOLD_MS);
  }

  // A long-press that fired shouldn't also register as a tap/click afterwards.
  function onClick(e: MouseEvent) {
    if (fired) {
      e.preventDefault();
      e.stopPropagation();
      fired = false;
    }
  }

  node.addEventListener('pointerdown', onDown);
  node.addEventListener('click', onClick, true);

  return {
    update(next: LongPressHandler) {
      handler = next;
    },
    destroy() {
      clear();
      node.removeEventListener('pointerdown', onDown);
      node.removeEventListener('click', onClick, true);
    }
  };
}
