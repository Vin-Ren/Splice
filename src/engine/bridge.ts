/**
 * Shared reference to the engine worker so App.svelte, Preview.svelte,
 * and Topbar.svelte can all send messages without prop drilling.
 */

let _worker: Worker | null = null;
let _editRevision = 0;
let _sourceRevision = 0;

export function setWorker(w: Worker) {
  _worker = w;
}

export function getWorker(): Worker | null {
  return _worker;
}

export function getEditRevision(): number {
  return _editRevision;
}

export function getSourceRevision(): number {
  return _sourceRevision;
}

export function engineSend(msg: object, transfer?: Transferable[]) {
  if (!_worker) return;
  const type = (msg as { type?: string }).type;
  if (type === 'update_edit_list') {
    _editRevision++;
    msg = { ...(msg as Record<string, unknown>), revision: _editRevision };
  }
  if (type === 'load_source' || type === 'load_image' || type === 'release_sources')
    _sourceRevision++;
  if (transfer?.length) {
    _worker.postMessage(msg, transfer);
  } else {
    _worker.postMessage(msg);
  }
}
