const OPFS_DIR = 'speechread-v1';
const blobKeys = new WeakMap<Blob, string>();

export interface OpfsFileWriter {
  readonly key: string;
  writeAt: (position: number, data: Uint8Array<ArrayBuffer>) => Promise<void>;
  finalize: (fileName: string, type: string) => Promise<File>;
  abort: () => Promise<void>;
}

export function registerOpfsKey(blob: Blob, key: string): void {
  blobKeys.set(blob, key);
}

export function getOpfsKey(blob: Blob): string | undefined {
  return blobKeys.get(blob);
}

async function openOpfsDir(): Promise<FileSystemDirectoryHandle | undefined> {
  try {
    const getDirectory = globalThis.navigator?.storage?.getDirectory;
    if (typeof getDirectory !== 'function') return undefined;
    const root = await getDirectory.call(globalThis.navigator.storage);
    return await root.getDirectoryHandle(OPFS_DIR, { create: true });
  } catch {
    return undefined;
  }
}

export async function isOpfsAvailable(): Promise<boolean> {
  return Boolean(await openOpfsDir());
}

/** Пишет готовый Blob в OPFS потоково без загрузки полного содержимого в RAM. */
export async function writeOpfsBlob(key: string, blob: Blob): Promise<File | undefined> {
  const dir = await openOpfsDir();
  if (!dir) return undefined;
  const handle = await dir.getFileHandle(key, { create: true });
  const writable = await handle.createWritable();
  try {
    if (typeof blob.stream === 'function') {
      const reader = blob.stream().getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value?.byteLength) await writable.write(value as Uint8Array<ArrayBuffer>);
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      await writable.write(new Uint8Array(await blob.arrayBuffer()));
    }
    await writable.close();
  } catch (cause) {
    await writable.abort().catch(() => undefined);
    await dir.removeEntry(key).catch(() => undefined);
    throw cause;
  }
  const diskFile = await handle.getFile();
  const name = blob instanceof File && blob.name ? blob.name : key;
  const lastModified = blob instanceof File ? blob.lastModified : diskFile.lastModified;
  const result = new File([diskFile], name, { type: blob.type || diskFile.type, lastModified });
  registerOpfsKey(result, key);
  return result;
}

/** Запечатывает небольшой набор фрагментов в один OPFS-сегмент. */
export async function writeOpfsParts(key: string, parts: readonly Blob[]): Promise<boolean> {
  const dir = await openOpfsDir();
  if (!dir) return false;
  const handle = await dir.getFileHandle(key, { create: true });
  const writable = await handle.createWritable();
  try {
    for (const part of parts) {
      if (!part.size) continue;
      await writable.write(new Uint8Array(await part.arrayBuffer()));
    }
    await writable.close();
    return true;
  } catch (cause) {
    await writable.abort().catch(() => undefined);
    await dir.removeEntry(key).catch(() => undefined);
    throw cause;
  }
}

/** Создаёт потоковый приёмник OPFS с поддержкой записи по произвольному смещению. */
export async function createOpfsFileWriter(prefix: string): Promise<OpfsFileWriter | undefined> {
  const dir = await openOpfsDir();
  if (!dir) return undefined;
  const key = `${prefix}-${crypto.randomUUID()}.bin`;
  const handle = await dir.getFileHandle(key, { create: true });
  const writable = await handle.createWritable();
  let finished = false;
  return {
    key,
    async writeAt(position, data) {
      await writable.write({ type: 'write', position, data });
    },
    async finalize(fileName, type) {
      await writable.close();
      finished = true;
      const diskFile = await handle.getFile();
      const file = new File([diskFile], fileName, { type });
      registerOpfsKey(file, key);
      return file;
    },
    async abort() {
      if (finished) return;
      finished = true;
      await writable.abort().catch(() => undefined);
      await dir.removeEntry(key).catch(() => undefined);
    },
  };
}

export async function readOpfsFile(key: string, fileName: string, type: string, lastModified?: number): Promise<File | undefined> {
  const dir = await openOpfsDir();
  if (!dir) return undefined;
  try {
    const handle = await dir.getFileHandle(key);
    const diskFile = await handle.getFile();
    const file = new File([diskFile], fileName, {
      type: type || diskFile.type,
      lastModified: typeof lastModified === 'number' && Number.isFinite(lastModified) ? lastModified : diskFile.lastModified,
    });
    registerOpfsKey(file, key);
    return file;
  } catch {
    return undefined;
  }
}

export async function deleteOpfsFiles(keys: readonly (string | undefined)[]): Promise<void> {
  const unique = [...new Set(keys.filter((item): item is string => Boolean(item)))];
  if (!unique.length) return;
  const dir = await openOpfsDir();
  if (!dir) return;
  await Promise.all(unique.map(key => dir.removeEntry(key).catch(() => undefined)));
}
