// Engine worker stub — black-frame compositor
// Receives: { type: 'init', canvas: OffscreenCanvas }
//           { type: 'seek', time: number }
//           { type: 'play' }
//           { type: 'pause' }

let ctx: WebGLRenderingContext | null = null;
let rafId = 0;
let isPlaying = false;
let currentTime = 0;
let lastTs = 0;

function render() {
  if (!ctx) return;
  ctx.clearColor(0, 0, 0, 1);
  ctx.clear(ctx.COLOR_BUFFER_BIT);
}

function tick(ts: number) {
  if (isPlaying) {
    const dt = (ts - lastTs) / 1000;
    currentTime += dt;
  }
  lastTs = ts;
  render();
  rafId = requestAnimationFrame(tick);
}

self.onmessage = (e: MessageEvent) => {
  const msg = e.data;
  switch (msg.type) {
    case 'init': {
      const canvas = msg.canvas as OffscreenCanvas;
      ctx = canvas.getContext('webgl') as WebGLRenderingContext | null;
      if (!ctx) {
        // fallback: 2d context black fill
        const ctx2d = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | null;
        if (ctx2d) {
          ctx2d.fillStyle = '#000';
          ctx2d.fillRect(0, 0, canvas.width, canvas.height);
        }
        return;
      }
      rafId = requestAnimationFrame(tick);
      break;
    }
    case 'seek':
      currentTime = msg.time as number;
      render();
      break;
    case 'play':
      isPlaying = true;
      lastTs = performance.now();
      break;
    case 'pause':
      isPlaying = false;
      break;
  }
};
