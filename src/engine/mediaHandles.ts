/** Persist references to original files only. Never store File/Blob contents. */
import { AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS } from '../utils/helpers.js';

export interface MediaFileHandle {
  readonly kind: 'file';
  getFile(): Promise<File>;
  queryPermission(options: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'read' }): Promise<PermissionState>;
}

type PickerWindow = Window & {
  showOpenFilePicker?: (options: {
    multiple: boolean;
    types: { description: string; accept: Record<string, string[]> }[];
    excludeAcceptAllOption: boolean;
  }) => Promise<MediaFileHandle[]>;
};
const importedHandles = new WeakMap<File, MediaFileHandle>();
let database: Promise<IDBDatabase> | undefined;
const mediaExtensions = [...new Set([...VIDEO_EXTS, ...AUDIO_EXTS, ...IMAGE_EXTS])].map(
  (extension) => `.${extension}`
);

function openDatabase(): Promise<IDBDatabase> {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('splice.mediaHandles', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('handles');
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        database = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Handle storage blocked'));
  }).catch((error) => {
    database = undefined;
    throw error;
  }));
}

async function access<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('handles', mode);
    const request = operation(tx.objectStore('handles'));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? request.error);
  });
}

/** Use the native picker when possible; ordinary file inputs remain the fallback. */
export async function pickMediaFiles(fallback: () => void, multiple = true): Promise<File[]> {
  const picker = (window as PickerWindow).showOpenFilePicker;
  if (!picker) {
    fallback();
    return [];
  }
  try {
    const handles = await picker.call(window, {
      multiple,
      types: [
        {
          description: 'Supported media',
          accept: { 'application/octet-stream': mediaExtensions }
        }
      ],
      excludeAcceptAllOption: true
    });
    return await Promise.all(
      handles.map(async (handle) => {
        const file = await handle.getFile();
        importedHandles.set(file, handle);
        return file;
      })
    );
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) fallback();
    return [];
  }
}

/** Capture drag/drop handles synchronously, while the data-transfer store is readable. */
export async function droppedMediaFiles(data: DataTransfer): Promise<File[]> {
  const files = Array.from(data.files);
  const pending = Array.from(data.items)
    .filter((item) => item.kind === 'file')
    .map((item) => {
      const supported = item as DataTransferItem & {
        getAsFileSystemHandle?: () => Promise<MediaFileHandle | null>;
      };
      return supported.getAsFileSystemHandle?.().catch(() => null);
    });
  await Promise.all(
    pending.map(async (promise, index) => {
      const handle = await promise;
      if (handle?.kind === 'file' && files[index]) importedHandles.set(files[index], handle);
    })
  );
  return files;
}

export async function rememberMediaHandle(
  projectId: string,
  assetId: string,
  file: File
): Promise<void> {
  try {
    const handle = importedHandles.get(file);
    // A manual rebind without a handle must not leave an older file reference behind.
    if (handle) await access('readwrite', (store) => store.put(handle, [projectId, assetId]));
    else await access('readwrite', (store) => store.delete([projectId, assetId]));
  } catch {
    // Unsupported storage or serialization: retain manual relinking.
  }
}

export async function recoverMediaFile(
  projectId: string,
  assetId: string,
  requestPermission = false
): Promise<File | undefined> {
  try {
    const handle: MediaFileHandle | undefined = await access('readonly', (store) =>
      store.get([projectId, assetId])
    );
    if (!handle) return;
    let permission = await handle.queryPermission({ mode: 'read' });
    if (permission !== 'granted' && requestPermission && handle.requestPermission)
      permission = await handle.requestPermission({ mode: 'read' });
    if (permission !== 'granted') return;
    const file = await handle.getFile();
    importedHandles.set(file, handle);
    return file;
  } catch {
    // Includes missing/moved files, revoked permissions and unavailable IndexedDB.
    return;
  }
}

export async function forgetMediaHandles(projectId: string, assetId?: string): Promise<void> {
  try {
    const range =
      assetId === undefined
        ? IDBKeyRange.bound([projectId], [projectId, []])
        : IDBKeyRange.only([projectId, assetId]);
    await access('readwrite', (store) => store.delete(range));
  } catch {
    // Cleanup is best-effort when browser storage is unavailable.
  }
}
