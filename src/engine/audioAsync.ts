export function audioAbortError() {
  return new DOMException('Audio preparation canceled', 'AbortError');
}

/** Stop waiting immediately, while retaining a rejection handler on native work. */
export function waitForAudio<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    // Native work may already have started before the caller noticed the abort.
    // Keep its later rejection handled even though the caller stops waiting now.
    void promise.catch(() => {});
    return Promise.reject(audioAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(audioAbortError());
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
