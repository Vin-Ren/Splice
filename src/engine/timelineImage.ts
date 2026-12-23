import { decompressFrame, parseGIF, type ParsedGif } from 'gifuct-js';

/** A frame stays valid until the compositor finishes drawing it. */
export interface ImageFrame {
  bitmap: ImageBitmap;
  close(): void;
}

export interface TimelineImage {
  frameAt(sourceTime: number): Promise<ImageFrame>;
  close(): void;
}

export function stillImage(bitmap: ImageBitmap): TimelineImage {
  return {
    async frameAt() {
      return { bitmap, close() {} };
    },
    close: () => bitmap.close()
  };
}

type GifFrame = Parameters<typeof decompressFrame>[0];

class GifAnimation implements TimelineImage {
  private readonly frames: GifFrame[];
  private readonly ends: number[];
  private readonly canvas: OffscreenCanvas;
  private readonly context: OffscreenCanvasRenderingContext2D;
  private readonly patch = new OffscreenCanvas(1, 1);
  private readonly patchContext = this.patch.getContext('2d')!;
  private current = -1;
  private restore: ImageData | null = null;

  constructor(
    private readonly gif: ParsedGif,
    frames: GifFrame[]
  ) {
    this.frames = frames;
    let duration = 0;
    this.ends = frames.map((frame) => {
      // GIF delays are in centiseconds. Browsers treat missing and very short
      // delays as 100 ms; use the same timing in preview and export.
      const delay = frame.gce?.delay ?? 0;
      duration += delay < 2 ? 100 : delay * 10;
      return duration;
    });
    this.canvas = new OffscreenCanvas(gif.lsd.width, gif.lsd.height);
    this.context = this.canvas.getContext('2d')!;
  }

  private background(frame: GifFrame, x: number, y: number, w: number, h: number) {
    const color = this.gif.gct?.[this.gif.lsd.backgroundColorIndex];
    this.context.clearRect(x, y, w, h);
    if (color && !frame.gce?.extras.transparentColorGiven) {
      this.context.fillStyle = `rgb(${color.join(',')})`;
      this.context.fillRect(x, y, w, h);
    }
  }

  private advance(index: number) {
    if (this.current >= 0) {
      const previous = this.frames[this.current];
      const disposal = previous.gce?.extras.disposal;
      const { left, top, width, height } = previous.image.descriptor;
      if (disposal === 2) this.background(previous, left, top, width, height);
      else if (disposal === 3 && this.restore) this.context.putImageData(this.restore, 0, 0);
    }
    const frame = this.frames[index];
    this.restore =
      frame.gce?.extras.disposal === 3
        ? this.context.getImageData(0, 0, this.canvas.width, this.canvas.height)
        : null;
    const { dims, patch } = decompressFrame(frame, this.gif.gct, true);
    this.patch.width = dims.width;
    this.patch.height = dims.height;
    const data = this.patchContext.createImageData(dims.width, dims.height);
    data.data.set(patch);
    this.patchContext.putImageData(data, 0, 0);
    // Compositing the patch preserves pixels beneath transparent GIF pixels.
    this.context.drawImage(this.patch, dims.left, dims.top);
    this.current = index;
  }

  async frameAt(sourceTime: number): Promise<ImageFrame> {
    const duration = this.ends[this.ends.length - 1];
    const time = (Math.max(0, sourceTime) * 1000 + 1e-6) % duration;
    const index = this.ends.findIndex((end) => time < end);
    if (this.current < 0 || index < this.current) {
      this.background(this.frames[0], 0, 0, this.canvas.width, this.canvas.height);
      this.current = -1;
      this.restore = null;
    }
    // Retain only the current composition and any disposal-3 restore buffer.
    // Rebuild from frame zero on a backward seek or animation loop.
    while (this.current < index) this.advance(this.current + 1);
    const bitmap = await createImageBitmap(this.canvas);
    return { bitmap, close: () => bitmap.close() };
  }

  close() {
    this.canvas.width = this.canvas.height = 0;
    this.patch.width = this.patch.height = 0;
    this.restore = null;
  }
}

export async function loadTimelineImage(file: File, bitmap?: ImageBitmap): Promise<TimelineImage> {
  try {
    if (file.type.toLowerCase() === 'image/gif' || /\.gif$/i.test(file.name)) {
      const gif = parseGIF(await file.arrayBuffer());
      const frames = gif.frames.filter((frame): frame is GifFrame => 'image' in frame);
      if (frames.length > 1) {
        const animation = new GifAnimation(gif, frames);
        bitmap?.close();
        return animation;
      }
    }
    return stillImage(bitmap ?? (await createImageBitmap(file)));
  } catch (error) {
    bitmap?.close();
    throw error;
  }
}
