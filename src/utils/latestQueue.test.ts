import { describe, expect, it } from 'vitest';
import { createLatestQueue } from './latestQueue.js';

describe('latest-only update queue', () => {
  it('keeps one outstanding update and replaces intermediate pending values', () => {
    const sent: number[] = [];
    const queue = createLatestQueue((value: number) => sent.push(value));
    queue.push(1);
    queue.push(2);
    queue.push(3);
    queue.push(4);
    expect(sent).toEqual([1]);
    queue.acknowledge();
    expect(sent).toEqual([1, 4]);
    queue.acknowledge();
    expect(queue.busy).toBe(false);
  });

  it('discards a pending draft when a gesture is canceled', () => {
    const sent: string[] = [];
    const queue = createLatestQueue((value: string) => sent.push(value));
    queue.push('current');
    queue.push('obsolete-final');
    queue.reset();
    queue.acknowledge();
    expect(sent).toEqual(['current']);
    expect(queue.busy).toBe(false);
  });
});
