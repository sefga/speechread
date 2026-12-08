import { deleteOpfsFiles, isOpfsAvailable, readOpfsFile, writeOpfsParts } from './opfs.ts';
import { openDatabase } from './storage.ts';
import { withWebmDuration } from './webm-duration.ts';

export interface CaptureJournal {
  readonly sessionId: string;
  append(chunk: Blob, elapsedMs: number): Promise<void>;
  assembleRaw?: () => Promise<Blob | undefined>;
  settle(): Promise<void>;
  clear(): Promise<void>;
}
export interface RecoveredCapture { file: File; elapsedMs: number; sessionId: string }

interface CaptureMetadata {
  sessionId: string;
  chunkCount: number;
  sealedChunkCount?: number;
  opfsSegments?: string[];
  elapsedMs: number;
  size: number;
  mimeType: string;
  name: string;
  createdAt: number;
}

const METADATA_KEY = 'capture-journal';
const OPFS_SEGMENT_BYTES = 4 * 1024 * 1024;

function chunkRange(sessionId: string, first = 0, last = Number.MAX_SAFE_INTEGER): IDBKeyRange {
  return IDBKeyRange.bound(['capture', sessionId, first], ['capture', sessionId, last]);
}

/** Завершает операцию только после commit; chunks и метаданные меняются атомарно. */
async function writeJournal(action: (store: IDBObjectStore, abort: (error: Error) => void) => void): Promise<void> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    let failure: Error | undefined;
    let transaction: IDBTransaction;
    try { transaction = database.transaction('reading', 'readwrite'); }
    catch (cause) { database.close(); reject(cause); return; }
    transaction.oncomplete = () => { database.close(); resolve(); };
    transaction.onerror = transaction.onabort = () => { database.close(); reject(failure || transaction.error || new Error('Не удалось сохранить журнал записи.')); };
    const abort = (error: Error): void => { failure = error; transaction.abort(); };
    try { action(transaction.objectStore('reading'), abort); }
    catch (cause) { abort(cause instanceof Error ? cause : new Error('Не удалось сохранить журнал записи.')); }
  });
}

async function readIdbChunks(
  store: IDBObjectStore,
  sessionId: string,
  firstIndex: number,
  chunkCount: number,
  onDone: (chunks: Blob[]) => void,
  onError: (error: Error) => void,
): Promise<void> {
  if (firstIndex >= chunkCount) {
    onDone([]);
    return;
  }
  const batchSize = 1000;
  const collected: Blob[] = [];
  const readBatch = (start: number): void => {
    const end = Math.min(start + batchSize, chunkCount);
    const batch = store.getAll(chunkRange(sessionId, start, end - 1));
    batch.onsuccess = () => {
      if (batch.result.length !== end - start) {
        onError(new Error('Сохранились не все фрагменты записи. Журнал повреждён; данные оставлены в браузере.'));
        return;
      }
      collected.push(...batch.result);
      if (end < chunkCount) readBatch(end);
      else onDone(collected);
    };
  };
  readBatch(firstIndex);
}

/** Создаёт последовательный журнал с потоковой выгрузкой сегментов в OPFS и резервом в IndexedDB. */
export function createCaptureJournal(): CaptureJournal {
  const sessionId = crypto.randomUUID();
  const createdAt = Date.now();
  const name = `незавершённая-запись-${new Date(createdAt).toISOString().replace(/[:.]/gu, '-')}.webm`;
  let queue = Promise.resolve();
  let chunkCount = 0, sealedChunkCount = 0, size = 0, previousElapsed = 0, pendingBytes = 0;
  let mimeType = 'audio/webm';
  let closed = false;
  let opfsReady: boolean | undefined;
  const opfsSegments: string[] = [];
  const pendingChunks: Blob[] = [];

  return {
    sessionId,
    append(chunk, elapsedMs) {
      if (closed) return Promise.reject(new Error('Журнал записи уже закрыт.'));
      if (!chunk.size) return queue;
      queue = queue.then(async () => {
        if (closed) throw new Error('Журнал записи уже закрыт.');
        if (!Number.isFinite(elapsedMs) || elapsedMs <= 0 || elapsedMs < previousElapsed) {
          throw new Error('Некорректный фрагмент промежуточной записи.');
        }
        opfsReady ??= await isOpfsAvailable();
        const nextMime = chunkCount === 0 ? (chunk.type || 'audio/webm') : mimeType;

        if (opfsReady && pendingBytes + chunk.size >= OPFS_SEGMENT_BYTES) {
          const segmentKey = `capture-${sessionId}-${opfsSegments.length}.webm`;
          const segmentParts = [...pendingChunks, chunk];
          await writeOpfsParts(segmentKey, segmentParts);
          const nextSealed = chunkCount + 1;
          const nextSegments = [...opfsSegments, segmentKey];
          const metadata: CaptureMetadata = {
            sessionId,
            chunkCount: chunkCount + 1,
            sealedChunkCount: nextSealed,
            opfsSegments: nextSegments,
            elapsedMs,
            size: size + chunk.size,
            mimeType: nextMime,
            name,
            createdAt,
          };
          try {
            await writeJournal((store, abort) => {
              const request = store.get(METADATA_KEY);
              request.onsuccess = () => {
                const current = request.result as Partial<CaptureMetadata> | undefined;
                if ((current && (current.sessionId !== sessionId || current.chunkCount !== chunkCount)) || (!current && chunkCount > 0)) {
                  abort(new Error('В браузере есть другая незавершённая запись. Сначала прикрепите или скачайте её.')); return;
                }
                if (sealedChunkCount < chunkCount) {
                  store.delete(chunkRange(sessionId, sealedChunkCount, chunkCount - 1));
                }
                store.put(metadata, METADATA_KEY);
              };
            });
          } catch (cause) {
            await deleteOpfsFiles([segmentKey]);
            throw cause;
          }
          opfsSegments.push(segmentKey);
          pendingChunks.length = 0;
          pendingBytes = 0;
          sealedChunkCount = nextSealed;
          chunkCount++; size += chunk.size; previousElapsed = elapsedMs; mimeType = nextMime;
          return;
        }

        const metadata: CaptureMetadata = {
          sessionId,
          chunkCount: chunkCount + 1,
          ...(sealedChunkCount > 0 ? { sealedChunkCount } : {}),
          ...(opfsSegments.length ? { opfsSegments: [...opfsSegments] } : {}),
          elapsedMs,
          size: size + chunk.size,
          mimeType: nextMime,
          name,
          createdAt,
        };
        await writeJournal((store, abort) => {
          const request = store.get(METADATA_KEY);
          request.onsuccess = () => {
            const current = request.result as Partial<CaptureMetadata> | undefined;
            if ((current && (current.sessionId !== sessionId || current.chunkCount !== chunkCount)) || (!current && chunkCount > 0)) {
              abort(new Error('В браузере есть другая незавершённая запись. Сначала прикрепите или скачайте её.')); return;
            }
            store.put(chunk, ['capture', sessionId, chunkCount]);
            store.put(metadata, METADATA_KEY);
          };
        });
        if (opfsReady) {
          pendingChunks.push(chunk);
          pendingBytes += chunk.size;
        }
        chunkCount++; size += chunk.size; previousElapsed = elapsedMs; mimeType = nextMime;
      });
      // Обработчик нужен и при pagehide, когда вызывающая страница уже не может показать ошибку.
      void queue.catch(() => undefined);
      return queue;
    },
    async assembleRaw() {
      await queue.catch(() => undefined);
      if (!chunkCount || !size) return undefined;
      if (opfsReady) {
        const segmentFiles = await Promise.all(opfsSegments.map(key => readOpfsFile(key, key, mimeType)));
        if (segmentFiles.some(file => !file)) {
          throw new Error('Сохранились не все фрагменты записи в хранилище браузера.');
        }
        const parts: Blob[] = [...(segmentFiles as File[]), ...pendingChunks];
        const total = parts.reduce((sum, item) => sum + item.size, 0);
        if (total !== size) throw new Error('Сохранились не все фрагменты записи.');
        return new Blob(parts, { type: mimeType });
      }
      const database = await openDatabase();
      const idbChunks = await new Promise<Blob[]>((resolve, reject) => {
        let collected: Blob[] | undefined, failure: Error | undefined;
        let transaction: IDBTransaction;
        try { transaction = database.transaction('reading', 'readonly'); }
        catch (cause) { database.close(); reject(cause); return; }
        transaction.oncomplete = () => { database.close(); resolve(collected ?? []); };
        transaction.onerror = transaction.onabort = () => { database.close(); reject(failure || transaction.error || new Error('Не удалось прочитать сохранённую запись.')); };
        void readIdbChunks(
          transaction.objectStore('reading'),
          sessionId,
          0,
          chunkCount,
          items => { collected = items; },
          error => { failure = error; transaction.abort(); },
        );
      });
      if (idbChunks.length !== chunkCount || idbChunks.reduce((sum, item) => sum + item.size, 0) !== size) {
        throw new Error('Сохранились не все фрагменты записи.');
      }
      return new Blob(idbChunks, { type: mimeType });
    },
    settle: () => queue,
    async clear() {
      closed = true;
      await queue.catch(() => undefined);
      pendingChunks.length = 0;
      pendingBytes = 0;
      await clearCaptureJournal(sessionId);
    },
  };
}

function isMetadata(value: unknown): value is CaptureMetadata {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Partial<CaptureMetadata>;
  const validSealed = item.sealedChunkCount === undefined
    || (typeof item.sealedChunkCount === 'number' && Number.isSafeInteger(item.sealedChunkCount) && item.sealedChunkCount >= 0 && typeof item.chunkCount === 'number' && item.sealedChunkCount <= item.chunkCount);
  const validSegments = item.opfsSegments === undefined
    || (Array.isArray(item.opfsSegments) && item.opfsSegments.every(segment => typeof segment === 'string' && segment.length > 0 && segment.length < 200));
  return typeof item.sessionId === 'string' && item.sessionId.length > 0 && item.sessionId.length < 100
    && typeof item.chunkCount === 'number' && Number.isSafeInteger(item.chunkCount) && item.chunkCount > 0
    && validSealed && validSegments
    && typeof item.elapsedMs === 'number' && Number.isFinite(item.elapsedMs) && item.elapsedMs > 0
    && typeof item.size === 'number' && Number.isSafeInteger(item.size) && item.size > 0
    && typeof item.mimeType === 'string' && item.mimeType.startsWith('audio/webm')
    && typeof item.name === 'string' && typeof item.createdAt === 'number' && Number.isFinite(item.createdAt);
}

/** Собирает файл при восстановлении без загрузки OPFS-сегментов в RAM и исправляет длительность. */
export async function loadCaptureJournal(): Promise<RecoveredCapture | undefined> {
  const database = await openDatabase();
  const saved = await new Promise<{ metadata: CaptureMetadata; chunks: Blob[] } | undefined>((resolve, reject) => {
    let metadata: CaptureMetadata | undefined, chunks: Blob[] | undefined, failure: Error | undefined;
    let transaction: IDBTransaction;
    try { transaction = database.transaction('reading', 'readonly'); }
    catch (cause) { database.close(); reject(cause); return; }
    transaction.oncomplete = () => { database.close(); resolve(metadata && chunks ? { metadata, chunks } : undefined); };
    transaction.onerror = transaction.onabort = () => { database.close(); reject(failure || transaction.error || new Error('Не удалось прочитать незавершённую запись.')); };
    const store = transaction.objectStore('reading');
    const request = store.get(METADATA_KEY);
    request.onsuccess = () => {
      if (request.result === undefined) return;
      if (!isMetadata(request.result)) {
        failure = new Error('Журнал незавершённой записи повреждён.'); transaction.abort(); return;
      }
      metadata = request.result;
      const sealed = metadata.sealedChunkCount ?? 0;
      void readIdbChunks(
        store,
        metadata.sessionId,
        sealed,
        metadata.chunkCount,
        items => { chunks = items; },
        error => { failure = error; transaction.abort(); },
      );
    };
  });
  if (!saved) return undefined;
  const { metadata, chunks } = saved;
  const sealed = metadata.sealedChunkCount ?? 0;
  const segmentKeys = metadata.opfsSegments ?? [];
  if (sealed > 0 && !segmentKeys.length) {
    throw new Error('Сохранились не все фрагменты записи. Журнал повреждён; данные оставлены в браузере.');
  }
  const opfsFiles = segmentKeys.length
    ? await Promise.all(segmentKeys.map(key => readOpfsFile(key, key, metadata.mimeType)))
    : [];
  if (opfsFiles.some(file => !file)) {
    throw new Error('Сохранились не все фрагменты записи. Журнал повреждён; данные оставлены в браузере.');
  }
  const tailExpected = metadata.chunkCount - sealed;
  if (chunks.length !== tailExpected || chunks.some(chunk => !(chunk instanceof Blob) || !chunk.size)) {
    throw new Error('Сохранились не все фрагменты записи. Журнал повреждён; данные оставлены в браузере.');
  }
  const parts: Blob[] = [...(opfsFiles as File[]), ...chunks];
  if (parts.reduce((sum, chunk) => sum + chunk.size, 0) !== metadata.size) {
    throw new Error('Сохранились не все фрагменты записи. Журнал повреждён; данные оставлены в браузере.');
  }
  const fixed = await withWebmDuration(new Blob(parts, { type: metadata.mimeType }), metadata.elapsedMs);
  return { sessionId: metadata.sessionId, elapsedMs: metadata.elapsedMs, file: new File([fixed], metadata.name, { type: metadata.mimeType, lastModified: metadata.createdAt }) };
}

/** Удаляет только указанную сессию (и её OPFS-сегменты), сохраняя last-capture и журнал другой вкладки. */
export async function clearCaptureJournal(sessionId: string): Promise<void> {
  let segmentsToDelete: string[] = [];
  await writeJournal(store => {
    store.delete(chunkRange(sessionId));
    const request = store.get(METADATA_KEY);
    request.onsuccess = () => {
      const current = request.result as Partial<CaptureMetadata> | undefined;
      if (current?.sessionId === sessionId) {
        if (Array.isArray(current.opfsSegments)) {
          segmentsToDelete = current.opfsSegments.filter((item): item is string => typeof item === 'string');
        }
        store.delete(METADATA_KEY);
      }
    };
  });
  await deleteOpfsFiles(segmentsToDelete);
}
