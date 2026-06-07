/**
 * Shared reference to the engine worker so App.svelte, Preview.svelte,
 * and Topbar.svelte can all send messages without prop drilling.
 */

let _worker: Worker | null = null;

export function setWorker(w: Worker) {
  _worker = w;
}

export function getWorker(): Worker | null {
  return _worker;
}

export function engineSend(msg: object, transfer?: Transferable[]) {
  if (!_worker) return;
  if (transfer?.length) {
    _worker.postMessage(msg, transfer);
  } else {
    _worker.postMessage(msg);
  }
}
