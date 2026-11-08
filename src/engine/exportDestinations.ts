import { StreamTarget, type Target, type StreamTargetChunk } from 'mediabunny';
import { ExportError } from './exportErrors.js';
export const GiB = 1024 ** 3;
export const BUFFER_CAPACITY = 4 * GiB;
export type ExportResult =
  | { kind: 'download'; blob: Blob; filename: string; sizeBytes: number }
  | { kind: 'saved'; filename: string; sizeBytes: number };
export interface ExportDestination {
  readonly disk: boolean;
  readonly sizeBytes: number;
  readonly capacity: number;
  open(): Promise<Target>;
  accountPayload(bytes: number): void;
  writeChunk(chunk: StreamTargetChunk): Promise<void>;
  commit(container: 'mp4' | 'webm', filename: string): Promise<ExportResult>;
  abort(): Promise<void>;
}
export interface ExportFileHandle {
  name: string;
  createWritable(): Promise<FileSystemWritableFileStream>;
}
export function sizeWarning(bytes: number | undefined, disk = false): string | null {
  if (bytes === undefined || !Number.isFinite(bytes))
    return 'Size estimate unavailable. Output memory requirements are unknown.';
  if (disk) return null;
  if (bytes >= 2 * GiB)
    return 'Large buffered export (2 GiB or more). Prefer saving directly to disk or lower settings; browser memory limits vary.';
  if (bytes >= GiB)
    return 'Buffered export may require substantial memory (1 GiB or more). Saving directly to disk is recommended.';
  return null;
}
/** One instance per job; open() starts a fresh transaction after a failed codec attempt. */
export class TransactionalDestination implements ExportDestination {
  readonly disk: boolean;
  private pages: Uint8Array<ArrayBuffer>[] = [];
  private writable: FileSystemWritableFileStream | null = null;
  private size = 0;
  private payload = 0;
  private state: 'idle' | 'open' | 'committed' | 'aborted' = 'idle';
  get sizeBytes() {
    return this.size;
  }
  constructor(
    private handle?: ExportFileHandle,
    public readonly capacity = handle ? Number.MAX_SAFE_INTEGER : BUFFER_CAPACITY
  ) {
    this.disk = !!handle;
  }
  private checkSize(bytes: number) {
    if (!Number.isSafeInteger(bytes) || bytes > this.capacity)
      throw new ExportError(
        'size-limit',
        'Output exceeds this destination’s capacity. Save to disk or lower export settings.'
      );
  }
  accountPayload(bytes: number) {
    this.payload += bytes;
    // Reserve container/index headroom before delayed muxer writes reach the target.
    this.checkSize(Math.ceil(this.payload * 1.02 + Math.min(16 * 1024 ** 2, this.capacity * 0.01)));
  }
  async open(): Promise<Target> {
    if (this.state === 'committed')
      throw new ExportError('invalid-plan', 'Destination has already committed');
    await this.abort();
    this.size = this.payload = 0;
    this.state = 'open';
    if (this.handle) {
      try {
        this.writable = await this.handle.createWritable();
      } catch (cause) {
        throw new ExportError('destination', 'Unable to open the selected file for writing.', {
          cause
        });
      }
    }
    return new StreamTarget(
      new WritableStream<StreamTargetChunk>({
        write: (chunk) => this.writeChunk(chunk),
        // Muxer cancellation/finalization closes this wrapper, never the user file.
        close() {},
        abort() {}
      }),
      { chunked: true, chunkSize: 1024 ** 2 }
    );
  }
  async writeChunk({ position, data }: StreamTargetChunk) {
    if (this.state !== 'open')
      throw new ExportError('destination', 'Destination is no longer open');
    if (!Number.isSafeInteger(position) || position < 0)
      throw new ExportError('destination', 'Invalid positional output write');
    this.checkSize(position + data.byteLength);
    if (this.writable) {
      try {
        await this.writable.write({ type: 'write', position, data });
      } catch (cause) {
        throw new ExportError(
          'destination',
          'Writing the selected file failed. Check disk space and permission.',
          { cause }
        );
      }
    } else {
      const pageSize = 1024 ** 2;
      for (let offset = 0; offset < data.byteLength;) {
        const index = Math.floor((position + offset) / pageSize),
          within = (position + offset) % pageSize;
        const count = Math.min(pageSize - within, data.byteLength - offset);
        this.pages[index] ??= new Uint8Array(Math.min(pageSize, this.capacity - index * pageSize));
        this.pages[index].set(data.subarray(offset, offset + count), within);
        offset += count;
      }
    }
    this.size = Math.max(this.size, position + data.byteLength);
  }
  async commit(container: 'mp4' | 'webm', filename: string): Promise<ExportResult> {
    if (this.state !== 'open')
      throw new ExportError('invalid-plan', 'No destination transaction to commit');

    if (!this.size) throw new ExportError('destination', 'The export produced an empty output');
    this.checkSize(this.size);
    if (this.writable) {
      try {
        await this.writable.close();
      } catch (cause) {
        throw new ExportError(
          'destination',
          'Saving the file failed. The export was not committed.',
          { cause }
        );
      }
      this.writable = null;
      this.state = 'committed';
      return { kind: 'saved', filename: this.handle?.name ?? filename, sizeBytes: this.size };
    }
    const pageSize = 1024 ** 2;
    const parts = Array.from({ length: Math.ceil(this.size / pageSize) }, (_, index) =>
      (this.pages[index] ?? new Uint8Array(pageSize)).subarray(
        0,
        Math.min(pageSize, this.size - index * pageSize)
      )
    );
    const blob = new Blob(parts, { type: `video/${container}` });
    this.pages = [];
    this.state = 'committed';
    return { kind: 'download', blob, filename, sizeBytes: blob.size };
  }
  async abort() {
    if (this.state === 'committed') return;
    const writable = this.writable;
    this.writable = null;
    this.pages = [];
    this.state = 'aborted';
    if (writable) {
      try {
        await writable.abort();
      } catch (cause) {
        throw new ExportError('destination', 'Unable to abort the selected file transaction.', {
          cause
        });
      }
    }
  }
}
export interface SavePickerDiagnostics {
  supported: boolean;
  secureContext: boolean | null;
  apiType: string;
  protocol: string | null;
  reason: 'not-in-browser' | 'insecure-context' | 'api-unavailable' | null;
}
export function savePickerDiagnostics(): SavePickerDiagnostics {
  if (typeof window === 'undefined') {
    return {
      supported: false,
      secureContext: null,
      apiType: 'no-window',
      protocol: null,
      reason: 'not-in-browser'
    };
  }
  const apiType =
    typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  const secureContext = window.isSecureContext;
  const supported = secureContext && apiType === 'function';
  return {
    supported,
    secureContext,
    apiType,
    protocol: window.location.protocol,
    reason: supported ? null : !secureContext ? 'insecure-context' : 'api-unavailable'
  };
}
export function savePickerAvailable(): boolean {
  return savePickerDiagnostics().supported;
}
export function pickExportFile(
  filename: string,
  container: 'mp4' | 'webm'
): Promise<ExportFileHandle> {
  const picker = (
    window as unknown as { showSaveFilePicker: (options: unknown) => Promise<ExportFileHandle> }
  ).showSaveFilePicker;
  return picker.call(window, {
    suggestedName: filename,
    types: [
      {
        description: container.toUpperCase(),
        accept: { [`video/${container}`]: [`.${container}`] }
      }
    ]
  });
}
