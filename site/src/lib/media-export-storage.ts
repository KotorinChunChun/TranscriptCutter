import { StreamTarget, type StreamTargetChunk } from "mediabunny";

const MEMORY_LIMIT = 256 * 1024 * 1024;
const PAGE_SIZE = 1024 * 1024;

export function exportAbortError(): DOMException { return new DOMException("動画の書き出しを中止しました。", "AbortError"); }
export function checkExportAbort(signal?: AbortSignal): void { if (signal?.aborted) throw exportAbortError(); }

export interface ExportStorage {
  mode: "opfs" | "memory";
  target: StreamTarget;
  bytes: () => number;
  getBlob: (mimeType: string) => Promise<Blob>;
  abort: () => Promise<void>;
  release: () => Promise<void>;
}

type ReleaseFileLease = () => Promise<void>;
const leasedFilePattern = /^leased-cut-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:mp4|m4a|webm)$/i;
const fileLockName = (name: string) => `vtt-dialogue-exports:${name}`;

/** A pending Web Locks callback holds the file lease until explicit release.
 * The browser releases it automatically if the owning tab/worker disappears. */
function acquireFileLease(locks: LockManager, name: string, signal?: AbortSignal): Promise<ReleaseFileLease> {
  let releaseGate!: () => void;
  const gate = new Promise<void>(resolve => { releaseGate = resolve; });
  return new Promise<ReleaseFileLease>((resolve, reject) => {
    const job = locks.request(fileLockName(name), { mode: "exclusive", ...(signal ? { signal } : {}) }, async () => {
      let released = false;
      resolve(async () => {
        if (!released) { released = true; releaseGate(); }
        await job;
      });
      await gate;
    });
    void job.catch(reject);
  });
}

async function removeOrphanedExports(directory: FileSystemDirectoryHandle, locks: LockManager, signal?: AbortSignal): Promise<void> {
  const iterable = directory as FileSystemDirectoryHandle & {
    entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
  };
  if (!iterable.entries) return;
  for await (const [name, entry] of iterable.entries()) {
    checkExportAbort(signal);
    // Legacy/unleased files are deliberately excluded: their owning tabs never
    // promised to hold a lock, so absence of a lease proves nothing about them.
    if (entry.kind !== "file" || !leasedFilePattern.test(name)) continue;
    try {
      await locks.request(fileLockName(name), { mode: "exclusive", ifAvailable: true }, async lock => {
        if (!lock) return;
        checkExportAbort(signal);
        await directory.removeEntry(name).catch(() => {});
      });
    } catch {
      checkExportAbort(signal);
      // Lock access or enumeration cleanup is optional; never guess by file age.
    }
  }
}

async function createOpfsStorage(extension: string, signal?: AbortSignal): Promise<ExportStorage> {
  const root = await navigator.storage.getDirectory();
  const directory = await root.getDirectoryHandle("vtt-dialogue-exports", { create: true });
  const id = crypto.randomUUID();
  let name = `cut-${id}.${extension}`;
  let releaseLease: ReleaseFileLease | undefined;
  const locks = typeof navigator.locks?.request === "function" ? navigator.locks : undefined;
  if (locks) {
    const leasedName = `leased-cut-${id}.${extension}`;
    try { releaseLease = await acquireFileLease(locks, leasedName, signal); name = leasedName; }
    catch { checkExportAbort(signal); /* An unavailable lock manager uses an unpurgeable filename. */ }
  }
  let handle: FileSystemFileHandle | undefined;
  let fileStream: FileSystemWritableFileStream;
  try {
    if (locks && releaseLease) await removeOrphanedExports(directory, locks, signal);
    checkExportAbort(signal);
    handle = await directory.getFileHandle(name, { create: true });
    fileStream = await handle.createWritable();
    checkExportAbort(signal);
  } catch (error) {
    if (fileStream!) await fileStream.abort().catch(() => {});
    if (handle) await directory.removeEntry(name).catch(() => {});
    await releaseLease?.();
    throw error;
  }
  let canceled = false, closed = false, released = false, size = 0;
  const abortFile = async () => {
    canceled = true;
    if (!closed) { closed = true; await fileStream.abort().catch(() => {}); }
  };
  const writable = new WritableStream<StreamTargetChunk>({
    async write(chunk) {
      checkExportAbort(signal);
      if (canceled) throw exportAbortError();
      // Own the exact byte view: this also avoids Safari writes accidentally
      // including bytes outside a TypedArray view's offset and length.
      const data = new Uint8Array(chunk.data);
      await fileStream.write({ type: "write", position: chunk.position, data });
      size = Math.max(size, chunk.position + data.byteLength);
    },
    async close() {
      if (closed) return;
      if (canceled || signal?.aborted) return abortFile();
      await fileStream.close(); closed = true;
    },
    async abort() { await abortFile(); },
  });
  const release = async () => {
    if (released) return;
    released = true;
    try {
      if (!closed) await abortFile();
      await directory.removeEntry(name).catch(() => {});
    } finally { await releaseLease?.(); }
  };
  return {
    mode: "opfs", target: new StreamTarget(writable, { chunked: true, chunkSize: PAGE_SIZE }), bytes: () => size,
    getBlob: async mimeType => { const file = await handle!.getFile(); return file.slice(0, file.size, mimeType); },
    abort: abortFile, release,
  };
}

function createMemoryStorage(signal?: AbortSignal): ExportStorage {
  let size = 0, canceled = false;
  const pages = new Map<number, Uint8Array>();
  const writable = new WritableStream<StreamTargetChunk>({
    write(chunk) {
      checkExportAbort(signal);
      if (canceled) throw exportAbortError();
      const end = chunk.position + chunk.data.byteLength;
      if (end > MEMORY_LIMIT) throw new Error("一時保存領域を使用できず、メモリ内の出力が 256 MiB を超えました。ブラウザーの保存領域を空けるか、Chrome / Edge の通常ウィンドウで開いてください。");
      let offset = 0;
      while (offset < chunk.data.byteLength) {
        const position = chunk.position + offset, pageIndex = Math.floor(position / PAGE_SIZE), inPage = position % PAGE_SIZE;
        let page = pages.get(pageIndex);
        if (!page) { page = new Uint8Array(PAGE_SIZE); pages.set(pageIndex, page); }
        const length = Math.min(chunk.data.byteLength - offset, PAGE_SIZE - inPage);
        page.set(chunk.data.subarray(offset, offset + length), inPage); offset += length;
      }
      size = Math.max(size, end);
    },
    abort() { canceled = true; pages.clear(); },
  });
  const release = async () => { pages.clear(); };
  return {
    mode: "memory", target: new StreamTarget(writable, { chunked: true, chunkSize: PAGE_SIZE }), bytes: () => size,
    getBlob: async mimeType => {
      const parts: BlobPart[] = [];
      for (let start = 0; start < size; start += PAGE_SIZE) {
        const page = pages.get(Math.floor(start / PAGE_SIZE)) ?? new Uint8Array(PAGE_SIZE);
        parts.push(size - start >= PAGE_SIZE ? page.buffer as ArrayBuffer : page.slice(0, size - start).buffer);
      }
      const blob = new Blob(parts, { type: mimeType }); pages.clear(); return blob;
    },
    abort: async () => { canceled = true; pages.clear(); }, release,
  };
}

export async function createExportStorage(extension: string, signal?: AbortSignal): Promise<ExportStorage> {
  checkExportAbort(signal);
  if (typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function") {
    try { return await createOpfsStorage(extension, signal); }
    catch (error) { if (signal?.aborted || error instanceof DOMException && error.name === "AbortError") throw exportAbortError(); }
  }
  checkExportAbort(signal);
  return createMemoryStorage(signal);
}
