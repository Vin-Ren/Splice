import { describe, it, expect, vi } from 'vitest';
import { TransactionalDestination, GiB, sizeWarning } from './exportDestinations.js';
import { StreamTarget } from 'mediabunny';
function handle() {
  let committed = new Uint8Array([9, 8, 7]);
  const transactions: {
    abort: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    write: ReturnType<typeof vi.fn>;
  }[] = [];
  return {
    name: 'test.webm',
    get committed() {
      return committed;
    },
    transactions,
    createWritable: vi.fn(async () => {
      const data = new Uint8Array(64);
      const transaction = {
        write: vi.fn(async (chunk: { position: number; data: Uint8Array }) => {
          data.set(chunk.data, chunk.position);
        }),
        close: vi.fn(async () => {
          committed = data;
        }),
        abort: vi.fn(async () => {})
      };
      transactions.push(transaction);
      return transaction as unknown as FileSystemWritableFileStream;
    })
  };
}
describe('export destinations', () => {
  it('writes positional rewrites and commits only on explicit close', async () => {
    const h = handle(),
      destination = new TransactionalDestination(h);
    expect(await destination.open()).toBeInstanceOf(StreamTarget);
    await destination.writeChunk({ type: 'write', position: 0, data: new Uint8Array([1, 2, 3]) });
    await destination.writeChunk({ type: 'write', position: 1, data: new Uint8Array([4]) });
    expect([...h.committed]).toEqual([9, 8, 7]);
    const result = await destination.commit('webm', 'out.webm');
    expect(result).toEqual({ kind: 'saved', filename: 'test.webm', sizeBytes: 3 });
    expect([...h.committed.slice(0, 3)]).toEqual([1, 4, 3]);
  });
  it('aborts without replacing existing data and opens fresh retry transactions', async () => {
    const h = handle(),
      destination = new TransactionalDestination(h);
    await destination.open();
    await destination.writeChunk({ type: 'write', position: 0, data: new Uint8Array([0]) });
    await destination.abort();
    expect([...h.committed]).toEqual([9, 8, 7]);
    await destination.open();
    expect(h.createWritable).toHaveBeenCalledTimes(2);
    expect(h.transactions[0].abort).toHaveBeenCalledOnce();
    expect(h.transactions[0].close).not.toHaveBeenCalled();
  });
  it('awaits commit and propagates commit and disk-write errors', async () => {
    const h = handle(),
      destination = new TransactionalDestination(h);
    await destination.open();
    h.transactions[0].write.mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'));
    await expect(
      destination.writeChunk({ type: 'write', position: 0, data: new Uint8Array([1]) })
    ).rejects.toMatchObject({ code: 'destination' });
    await destination.writeChunk({ type: 'write', position: 0, data: new Uint8Array([1]) });
    h.transactions[0].close.mockRejectedValueOnce(new Error('permission revoked'));
    await expect(destination.commit('webm', 'out.webm')).rejects.toMatchObject({
      code: 'destination'
    });
    expect([...h.committed]).toEqual([9, 8, 7]);
    await destination.abort();
  });
  it('guards payload before muxer writes and positional growth with small limits', async () => {
    const destination = new TransactionalDestination(undefined, 100);
    await destination.open();
    expect(() => destination.accountPayload(99)).toThrow(/capacity/);
    await expect(
      destination.writeChunk({ type: 'write', position: 99, data: new Uint8Array(2) })
    ).rejects.toMatchObject({ code: 'size-limit' });
    await destination.abort();
  });
  it('buffered output preserves sparse positions and rewrites', async () => {
    const destination = new TransactionalDestination(undefined, 100);
    await destination.open();
    await destination.writeChunk({ type: 'write', position: 2, data: new Uint8Array([1, 2, 3]) });
    await destination.writeChunk({ type: 'write', position: 3, data: new Uint8Array([8]) });
    const result = await destination.commit('mp4', 'out.mp4');
    expect(result.kind).toBe('download');
    if (result.kind === 'download')
      expect([...new Uint8Array(await result.blob.arrayBuffer())]).toEqual([0, 0, 1, 8, 3]);
  });
  it('uses binary warning thresholds without promising a safe maximum', () => {
    expect(sizeWarning(undefined)).toMatch(/unknown/);
    expect(sizeWarning(GiB - 1)).toBeNull();
    expect(sizeWarning(GiB)).toMatch(/1 GiB/);
    expect(sizeWarning(2 * GiB)).toMatch(/2 GiB/);
    expect(sizeWarning(2 * GiB, true)).toBeNull();
  });
});
