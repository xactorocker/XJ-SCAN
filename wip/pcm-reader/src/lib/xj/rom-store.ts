/** Partial PCM code reads kept in this browser (IndexedDB) so a dropped USB link or reload can resume. */

export type RomCheckpoint = { address: number; value: number };

export type SavedRomRead = {
  /** "serial" or "demo": a demo read never resumes onto a real computer, and vice versa. */
  key: string;
  startedAt: string;
  updatedAt: string;
  /** Bytes read so far, in order from $8000. */
  data: Uint8Array;
  /** Bytes at fixed addresses read at the start, re-read before a resume to confirm the same computer. */
  checkpoints: RomCheckpoint[];
  spotChecks: number;
  spotMismatches: string[];
  retries: number;
  complete: boolean;
  elapsedMs: number;
};

const DB_NAME = "xj-scan-rom";
const STORE = "reads";

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveRomRead(record: SavedRomRead): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
    return true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

export async function loadRomRead(key: string): Promise<SavedRomRead | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    return await new Promise<SavedRomRead | null>((resolve) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => {
        const value = req.result as SavedRomRead | undefined;
        if (!value) return resolve(null);
        const data = value.data instanceof Uint8Array ? value.data : new Uint8Array(value.data as ArrayBuffer);
        resolve({ ...value, data });
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function deleteRomRead(key: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore
  } finally {
    db.close();
  }
}
