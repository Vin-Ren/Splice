import { describe, expect, it, vi } from 'vitest';
import { waitForAudio } from './audioAsync.js';

describe('audio cancellation', () => {
  it('observes a native promise even when cancellation already happened', async () => {
    const controller = new AbortController();
    controller.abort();
    const native = Promise.resolve(1);
    const handled = vi.spyOn(native, 'then');
    await expect(waitForAudio(native, controller.signal)).rejects.toMatchObject({
      name: 'AbortError'
    });
    expect(handled).toHaveBeenCalled();
  });
});
