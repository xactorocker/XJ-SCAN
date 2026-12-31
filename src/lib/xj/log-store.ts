import type { LogRow } from "./session";

/**
 * Drive logs saved in the browser (IndexedDB) so a refresh, a reconnect, or a crash
 * does not lose them.
 *
 * v2 stores new drives as lightweight metadata in "drives" plus append-only row chunks
 * in "chunks", so long drives never re-serialize the whole log on every flush.
 * Legacy v1 drives (with inline rows[] on the metadata record) are read transparently.
 */
export type SavedDrive = {
  id: string;
  startedAt: string;
  updatedAt: string;
  pids: number[];
  columns: string[];
  rows: LogRow[];
  transport: string;
  ecuPartNumber?: string;
};

export type SavedDriveMeta = {
  id: string;
  startedAt: string;
  updatedAt: string;
  pids: number[];
  columns: string[];
  transport: string;
  rowCount: number;
  chunked: true;
  ecuPartNumber?: string;
};

type StoredDriveRecord =
  | SavedDriveMeta
  | (SavedDrive & { chunked?: false; rowCount?: number });

type DriveChunkRecord = {
  key: string;
  driveId: string;
  seq: number;
  rows: LogRow[];
};

export type SavedDriveSummary = {
  id: string;
  startedAt: string;
  updatedAt: string;
  rowCount: number;
  transport: string;
  ecuPartNumber?: string;
};

const DB_NAME = "xj-scan-logs";
const DB_VERSION = 2;
const STORE = "drives";
const CHUNKS_STORE = "chunks";
const CHUNKS_BY_DRIVE = "byDrive";
const KEEP = 12;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
          const chunks = db.createObjectStore(CHUNKS_STORE, { keyPath: "key" });
          chunks.createIndex(CHUNKS_BY_DRIVE, "driveId", { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

/** Append a chunk of new rows to a drive and update its lightweight metadata record. */
export async function appendDriveChunk(
  meta: Omit<SavedDriveMeta, "chunked">,
  chunkSeq: number,
  newRows: LogRow[],
): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  try {
    const tx = db.transaction([STORE, CHUNKS_STORE], "readwrite");
    const record: SavedDriveMeta = { ...meta, chunked: true };
    tx.objectStore(STORE).put(record);
    if (newRows.length) {
      const chunk: DriveChunkRecord = {
        key: `${meta.id}:${String(chunkSeq).padStart(6, "0")}`,
        driveId: meta.id,
        seq: chunkSeq,
        rows: newRows,
      };
      tx.objectStore(CHUNKS_STORE).put(chunk);
    }
    await done(tx);
    return true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

/** Legacy full-drive save (kept for compatibility). */
export async function saveDrive(drive: SavedDrive): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(drive);
    await done(tx);
    return true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

export async function listDrives(): Promise<SavedDriveSummary[]> {
  const db = await openDb();
  if (!db) return [];
  try {
    const tx = db.transaction(STORE, "readonly");
    const request = tx.objectStore(STORE).getAll();
    const all = await new Promise<StoredDriveRecord[]>((resolve) => {
      request.onsuccess = () => resolve((request.result as StoredDriveRecord[]) ?? []);
      request.onerror = () => resolve([]);
    });
    return all
      .map((drive) => ({
        id: drive.id,
        startedAt: drive.startedAt,
        updatedAt: drive.updatedAt,
        rowCount: drive.chunked ? drive.rowCount : (drive.rows?.length ?? drive.rowCount ?? 0),
        transport: drive.transport,
        ecuPartNumber: drive.ecuPartNumber,
      }))
      .filter((drive) => drive.rowCount > 0)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function loadDrive(id: string): Promise<SavedDrive | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const tx = db.transaction([STORE, CHUNKS_STORE], "readonly");
    const metaReq = tx.objectStore(STORE).get(id);
    const meta = await new Promise<StoredDriveRecord | null>((resolve) => {
      metaReq.onsuccess = () => resolve((metaReq.result as StoredDriveRecord) ?? null);
      metaReq.onerror = () => resolve(null);
    });
    if (!meta) return null;
    if (!meta.chunked) {
      return {
        id: meta.id,
        startedAt: meta.startedAt,
        updatedAt: meta.updatedAt,
        pids: meta.pids ?? [],
        columns: meta.columns ?? [],
        rows: meta.rows ?? [],
        transport: meta.transport,
        ecuPartNumber: meta.ecuPartNumber,
      };
    }
    const idx = tx.objectStore(CHUNKS_STORE).index(CHUNKS_BY_DRIVE);
    const chunksReq = idx.getAll(id);
    const chunks = await new Promise<DriveChunkRecord[]>((resolve) => {
      chunksReq.onsuccess = () => resolve((chunksReq.result as DriveChunkRecord[]) ?? []);
      chunksReq.onerror = () => resolve([]);
    });
    chunks.sort((a, b) => a.seq - b.seq);
    const rows: LogRow[] = [];
    for (const chunk of chunks) {
      if (chunk.rows?.length) rows.push(...chunk.rows);
    }
    return {
      id: meta.id,
      startedAt: meta.startedAt,
      updatedAt: meta.updatedAt,
      pids: meta.pids ?? [],
      columns: meta.columns ?? [],
      rows,
      transport: meta.transport,
      ecuPartNumber: meta.ecuPartNumber,
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/** Keep only the newest KEEP drives, removing both metadata and chunks for pruned drives. */
export async function pruneDrives(): Promise<void> {
  const list = await listDrives();
  const extra = list.slice(KEEP);
  if (!extra.length) return;
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction([STORE, CHUNKS_STORE], "readwrite");
    const driveStore = tx.objectStore(STORE);
    const chunkStore = tx.objectStore(CHUNKS_STORE);
    const chunkIdx = chunkStore.index(CHUNKS_BY_DRIVE);
    for (const drive of extra) {
      driveStore.delete(drive.id);
      const keysReq = chunkIdx.getAllKeys(drive.id);
      keysReq.onsuccess = () => {
        for (const key of (keysReq.result as IDBValidKey[]) ?? []) {
          chunkStore.delete(key);
        }
      };
    }
    await done(tx);
  } catch {
    // ignore
  } finally {
    db.close();
  }
}

export function driveToCsv(drive: Pick<SavedDrive, "columns" | "rows" | "ecuPartNumber">): string {
  const includeEcu = Boolean(drive.ecuPartNumber) && !drive.columns.includes("ECU Part #");
  const header = includeEcu
    ? ["time", "elapsed_s", "ECU Part #", ...drive.columns]
    : ["time", "elapsed_s", ...drive.columns];
  const body = drive.rows.map((row) =>
    includeEcu
      ? [row.t, row.elapsed.toFixed(2), drive.ecuPartNumber ?? "", ...row.cells]
      : [row.t, row.elapsed.toFixed(2), ...row.cells],
  );
  return [header, ...body]
    .map((cells) => cells.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(","))
    .join("\n");
}
