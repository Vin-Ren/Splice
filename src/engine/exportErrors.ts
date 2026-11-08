export type ExportErrorCode =
  'canceled' | 'unavailable-codec' | 'codec' | 'destination' | 'size-limit' | 'invalid-plan';
export class ExportError extends Error {
  constructor(
    public readonly code: ExportErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'ExportError';
  }
}
export function checkExport(signal?: AbortSignal) {
  if (signal?.aborted) throw new ExportError('canceled', 'Export canceled');
}
export function codecFailure(error: unknown): boolean {
  return error instanceof ExportError
    ? error.code === 'codec' || error.code === 'unavailable-codec'
    : error instanceof DOMException &&
        ['NotSupportedError', 'EncodingError', 'OperationError'].includes(error.name);
}
