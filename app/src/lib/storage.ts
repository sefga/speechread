import { deleteOpfsFiles, getOpfsKey, isOpfsAvailable, readOpfsFile, writeOpfsBlob } from './opfs.ts';
import type { ReadingDocument } from './sync';
export interface SavedReading { document: ReadingDocument; audio?: Blob; exact: boolean }
export interface EdgeTrimSummary {
  leadingTrimmed: number;
  trailingTrimmed: number;
  originalDuration: number;
  trimmedDuration: number;
  allSilent?: boolean;
}
export interface CaptureRecord {
  activeFile: File;
  rawSource?: File;
  rawMp3?: File;
  trimmedMp3?: File;
  trimEdges: boolean;
  trimSummary?: EdgeTrimSummary;
  customName?: string;
}
export interface SaveCaptureResult {
  fallbackOnly: boolean;
  record: CaptureRecord;
}

type ActiveRole = 'rawSource' | 'rawMp3' | 'trimmedMp3' | 'custom';

interface OpfsCapturePayload {
  opfsRecord: true;
  activeRole: ActiveRole;
  activeKey?: string;
  activeName: string;
  activeType: string;
  activeLastModified: number;
  rawSourceKey?: string;
  rawSourceName?: string;
  rawSourceLastModified?: number;
  rawMp3Key?: string;
  rawMp3Name?: string;
  rawMp3LastModified?: number;
  trimmedMp3Key?: string;
  trimmedMp3Name?: string;
  trimmedMp3LastModified?: number;
  trimEdges: boolean;
  trimSummary?: EdgeTrimSummary;
  customName?: string;
}

// Прежнее имя базы сохраняет доступ к материалам после переименования в speechread.
const DB_NAME = 'text-and-voice';

export function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve,reject)=> {
    const request = indexedDB.open(DB_NAME,1);
    request.onupgradeneeded = () => request.result.createObjectStore('reading');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Хранилище занято другой вкладкой.'));
  });
}

export async function loadReading(): Promise<SavedReading | undefined> {
  const database = await openDatabase();
  return new Promise((resolve,reject)=> {
    const transaction = database.transaction('reading','readonly');
    const request = transaction.objectStore('reading').get('current');
    request.onsuccess = () => resolve(request.result as SavedReading | undefined);
    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => database.close();
    transaction.onabort = () => {database.close();reject(transaction.error);};
  });
}

let readingWrites: Promise<void> = Promise.resolve();

export function saveReading(value: SavedReading): Promise<void> {
  const operation=readingWrites.then(async()=>{
    const database = await openDatabase();
    return new Promise<void>((resolve,reject)=> {
      const transaction = database.transaction('reading','readwrite');
      transaction.objectStore('reading').put(value,'current');
      transaction.oncomplete = () => {database.close();resolve();};
      transaction.onerror = () => {database.close();reject(transaction.error);};
      transaction.onabort = () => {database.close();reject(transaction.error);};
    });
  });
  readingWrites=operation.catch(()=>undefined);
  return operation;
}

function restoreStoredFile(blob: unknown, name: unknown, lastModified: unknown, fallbackName = 'запись.mp3'): File | undefined {
  if (!(blob instanceof Blob)) return undefined;
  const fileName = typeof name === 'string' && name.trim() ? name : fallbackName;
  return new File([blob], fileName, {
    type: blob.type || 'audio/mpeg',
    lastModified: typeof lastModified === 'number' && Number.isFinite(lastModified) ? lastModified : Date.now(),
  });
}

function serializeFile(file?: File): { blob: File; name: string; lastModified: number } | undefined {
  return file ? { blob: file, name: file.name, lastModified: file.lastModified } : undefined;
}

async function getRawLastCapture(): Promise<Record<string, unknown> | undefined> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('reading', 'readonly');
    const request = transaction.objectStore('reading').get('last-capture');
    request.onsuccess = () => resolve(request.result as Record<string, unknown> | undefined);
    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => database.close();
    transaction.onabort = () => { database.close(); reject(transaction.error); };
  });
}

async function putLastCapture(payload: Record<string, unknown>): Promise<void> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('reading', 'readwrite');
    transaction.objectStore('reading').put(payload, 'last-capture');
    transaction.oncomplete = () => { database.close(); resolve(); };
    transaction.onerror = () => { database.close(); reject(transaction.error); };
    transaction.onabort = () => { database.close(); reject(transaction.error); };
  });
}

function collectOpfsKeys(payload?: Record<string, unknown>): string[] {
  if (!payload || payload.opfsRecord !== true) return [];
  return [payload.activeKey, payload.rawSourceKey, payload.rawMp3Key, payload.trimmedMp3Key]
    .filter((item): item is string => typeof item === 'string' && item.length > 0);
}

export async function saveCapturedAudio(file: File): Promise<void> {
  await saveCaptureRecord({ activeFile: file, trimEdges: true });
}

export async function saveCaptureRecord(record: CaptureRecord): Promise<SaveCaptureResult> {
  const previousKeys = await getRawLastCapture().then(collectOpfsKeys).catch(() => []);
  const opfsAvailable = await isOpfsAvailable();

  if (opfsAvailable) {
    const createdKeys: string[] = [];
    const ensureStored = async (file: File | undefined, prefix: string): Promise<{ key: string; file: File } | undefined> => {
      if (!file) return undefined;
      const existing = getOpfsKey(file);
      if (existing) return { key: existing, file };
      const key = `${prefix}-${crypto.randomUUID()}.bin`;
      const stored = (await writeOpfsBlob(key, file)) ?? file;
      createdKeys.push(key);
      return { key, file: stored };
    };

    const activeRole: ActiveRole = record.activeFile === record.trimmedMp3
      ? 'trimmedMp3'
      : record.activeFile === record.rawMp3
      ? 'rawMp3'
      : record.activeFile === record.rawSource
      ? 'rawSource'
      : 'custom';

    let activeEntry: { key: string; file: File } | undefined;
    try {
      const activePrefix = activeRole === 'rawSource' ? 'record-raw' : 'record-mp3';
      activeEntry = await ensureStored(record.activeFile, activePrefix);
      const rawSourceEntry = activeRole === 'rawSource' ? activeEntry : await ensureStored(record.rawSource, 'record-raw');
      const rawMp3Entry = activeRole === 'rawMp3' ? activeEntry : await ensureStored(record.rawMp3, 'record-mp3');
      const trimmedMp3Entry = activeRole === 'trimmedMp3' ? activeEntry : await ensureStored(record.trimmedMp3, 'record-mp3');

      const payload: OpfsCapturePayload = {
        opfsRecord: true,
        activeRole,
        ...(activeRole === 'custom' && activeEntry ? { activeKey: activeEntry.key } : {}),
        activeName: record.activeFile.name,
        activeType: record.activeFile.type || 'audio/mpeg',
        activeLastModified: record.activeFile.lastModified,
        ...(rawSourceEntry && record.rawSource ? { rawSourceKey: rawSourceEntry.key, rawSourceName: record.rawSource.name, rawSourceLastModified: record.rawSource.lastModified } : {}),
        ...(rawMp3Entry && record.rawMp3 ? { rawMp3Key: rawMp3Entry.key, rawMp3Name: record.rawMp3.name, rawMp3LastModified: record.rawMp3.lastModified } : {}),
        ...(trimmedMp3Entry && record.trimmedMp3 ? { trimmedMp3Key: trimmedMp3Entry.key, trimmedMp3Name: record.trimmedMp3.name, trimmedMp3LastModified: record.trimmedMp3.lastModified } : {}),
        trimEdges: record.trimEdges,
        ...(record.trimSummary ? { trimSummary: record.trimSummary } : {}),
        ...(record.customName !== undefined ? { customName: record.customName } : {}),
      };
      await putLastCapture(payload as unknown as Record<string, unknown>);
      const kept = new Set(collectOpfsKeys(payload as unknown as Record<string, unknown>));
      await deleteOpfsFiles(previousKeys.filter(key => !kept.has(key)));
      return {
        fallbackOnly: false,
        record: {
          ...record,
          activeFile: activeEntry!.file,
          rawSource: rawSourceEntry?.file,
          rawMp3: rawMp3Entry?.file,
          trimmedMp3: trimmedMp3Entry?.file,
        },
      };
    } catch {
      const secondaryCreated = createdKeys.filter(key => key !== activeEntry?.key);
      await deleteOpfsFiles(secondaryCreated);
      try {
        activeEntry ??= await ensureStored(record.activeFile, activeRole === 'rawSource' ? 'record-raw' : 'record-mp3');
        const minimalPayload: OpfsCapturePayload = {
          opfsRecord: true,
          activeRole,
          ...(activeRole === 'custom' ? { activeKey: activeEntry!.key } : {}),
          ...(activeRole === 'rawSource' ? { rawSourceKey: activeEntry!.key, rawSourceName: record.activeFile.name, rawSourceLastModified: record.activeFile.lastModified } : {}),
          ...(activeRole === 'rawMp3' ? { rawMp3Key: activeEntry!.key, rawMp3Name: record.activeFile.name, rawMp3LastModified: record.activeFile.lastModified } : {}),
          ...(activeRole === 'trimmedMp3' ? { trimmedMp3Key: activeEntry!.key, trimmedMp3Name: record.activeFile.name, trimmedMp3LastModified: record.activeFile.lastModified } : {}),
          activeName: record.activeFile.name,
          activeType: record.activeFile.type || 'audio/mpeg',
          activeLastModified: record.activeFile.lastModified,
          trimEdges: record.trimEdges,
          ...(record.trimSummary ? { trimSummary: record.trimSummary } : {}),
          ...(record.customName !== undefined ? { customName: record.customName } : {}),
        };
        await putLastCapture(minimalPayload as unknown as Record<string, unknown>);
        const kept = new Set(collectOpfsKeys(minimalPayload as unknown as Record<string, unknown>));
        await deleteOpfsFiles(previousKeys.filter(key => !kept.has(key)));
        const fallbackFile = activeEntry!.file;
        return {
          fallbackOnly: true,
          record: {
            activeFile: fallbackFile,
            ...(activeRole === 'rawSource' ? { rawSource: fallbackFile } : {}),
            ...(activeRole === 'rawMp3' ? { rawMp3: fallbackFile } : {}),
            ...(activeRole === 'trimmedMp3' ? { trimmedMp3: fallbackFile } : {}),
            trimEdges: record.trimEdges,
            trimSummary: record.trimSummary,
            customName: record.customName,
          },
        };
      } catch {
        await deleteOpfsFiles(createdKeys);
        await putLastCapture({
          audio: record.activeFile,
          name: record.activeFile.name,
          lastModified: record.activeFile.lastModified,
          trimEdges: record.trimEdges,
          ...(record.trimSummary ? { trimSummary: record.trimSummary } : {}),
          ...(record.customName !== undefined ? { customName: record.customName } : {}),
        });
        await deleteOpfsFiles(previousKeys);
        return {
          fallbackOnly: true,
          record: {
            activeFile: record.activeFile,
            trimEdges: record.trimEdges,
            trimSummary: record.trimSummary,
            customName: record.customName,
          },
        };
      }
    }
  }

  const fullPayload: Record<string, unknown> = {
    audio: record.activeFile,
    name: record.activeFile.name,
    lastModified: record.activeFile.lastModified,
    trimEdges: record.trimEdges,
    ...(record.trimSummary ? { trimSummary: record.trimSummary } : {}),
    ...(record.customName !== undefined ? { customName: record.customName } : {}),
    ...(record.rawSource ? { rawSource: serializeFile(record.rawSource) } : {}),
    ...(record.rawMp3 ? { rawMp3: serializeFile(record.rawMp3) } : {}),
    ...(record.trimmedMp3 ? { trimmedMp3: serializeFile(record.trimmedMp3) } : {}),
  };
  try {
    await putLastCapture(fullPayload);
    await deleteOpfsFiles(previousKeys);
    return { fallbackOnly: false, record };
  } catch {
    await putLastCapture({
      audio: record.activeFile,
      name: record.activeFile.name,
      lastModified: record.activeFile.lastModified,
      trimEdges: record.trimEdges,
      ...(record.trimSummary ? { trimSummary: record.trimSummary } : {}),
      ...(record.customName !== undefined ? { customName: record.customName } : {}),
    });
    await deleteOpfsFiles(previousKeys);
    return {
      fallbackOnly: true,
      record: {
        activeFile: record.activeFile,
        trimEdges: record.trimEdges,
        trimSummary: record.trimSummary,
        customName: record.customName,
      },
    };
  }
}

export async function loadCapturedAudio(): Promise<File | undefined> {
  const record = await loadCaptureRecord();
  return record?.activeFile;
}

function readSerializedFile(entry: unknown, fallbackName: string): File | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const item = entry as { blob?: unknown; name?: unknown; lastModified?: unknown };
  return restoreStoredFile(item.blob, item.name, item.lastModified, fallbackName);
}

export async function loadCaptureRecord(): Promise<CaptureRecord | undefined> {
  const value = await getRawLastCapture();
  if (!value) return undefined;

  if (value.opfsRecord === true) {
    const payload = value as unknown as OpfsCapturePayload;
    const rawSource = payload.rawSourceKey
      ? await readOpfsFile(payload.rawSourceKey, payload.rawSourceName || 'запись.webm', 'audio/webm', payload.rawSourceLastModified)
      : undefined;
    const rawMp3 = payload.rawMp3Key
      ? await readOpfsFile(payload.rawMp3Key, payload.rawMp3Name || 'запись.mp3', 'audio/mpeg', payload.rawMp3LastModified)
      : undefined;
    const trimmedMp3 = payload.trimmedMp3Key
      ? await readOpfsFile(payload.trimmedMp3Key, payload.trimmedMp3Name || 'запись.mp3', 'audio/mpeg', payload.trimmedMp3LastModified)
      : undefined;
    const activeFromRole = payload.activeRole === 'rawSource'
      ? rawSource
      : payload.activeRole === 'rawMp3'
      ? rawMp3
      : payload.activeRole === 'trimmedMp3'
      ? trimmedMp3
      : payload.activeKey
      ? await readOpfsFile(payload.activeKey, payload.activeName || 'запись.mp3', payload.activeType || 'audio/mpeg', payload.activeLastModified)
      : undefined;
    if (!activeFromRole) throw new Error('Не удалось восстановить последнюю запись.');
    const trimSummary = payload.trimSummary && typeof payload.trimSummary === 'object' ? payload.trimSummary : undefined;
    return {
      activeFile: activeFromRole,
      rawSource,
      rawMp3,
      trimmedMp3,
      trimEdges: typeof payload.trimEdges === 'boolean' ? payload.trimEdges : true,
      trimSummary,
      customName: typeof payload.customName === 'string' ? payload.customName : undefined,
    };
  }

  const activeFile = restoreStoredFile(value.audio, value.name, value.lastModified);
  if (!activeFile) throw new Error('Не удалось восстановить последнюю запись.');
  const rawSource = readSerializedFile(value.rawSource, 'запись.webm');
  const rawMp3 = readSerializedFile(value.rawMp3, 'запись.mp3');
  const trimmedMp3 = readSerializedFile(value.trimmedMp3, 'запись.mp3');
  const trimSummary = value.trimSummary && typeof value.trimSummary === 'object' ? value.trimSummary as EdgeTrimSummary : undefined;
  return {
    activeFile,
    rawSource,
    rawMp3,
    trimmedMp3,
    trimEdges: typeof value.trimEdges === 'boolean' ? value.trimEdges : true,
    trimSummary,
    customName: typeof value.customName === 'string' ? value.customName : undefined,
  };
}
