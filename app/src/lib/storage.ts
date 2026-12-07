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

export async function saveCapturedAudio(file: File): Promise<void> {
  await putLastCapture({ audio: file, name: file.name, lastModified: file.lastModified });
}

export async function saveCaptureRecord(record: CaptureRecord): Promise<void> {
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
  } catch {
    // Если место ограничено, сохраняем хотя бы активный файл и настройки.
    await putLastCapture({
      audio: record.activeFile,
      name: record.activeFile.name,
      lastModified: record.activeFile.lastModified,
      trimEdges: record.trimEdges,
      ...(record.trimSummary ? { trimSummary: record.trimSummary } : {}),
      ...(record.customName !== undefined ? { customName: record.customName } : {}),
    });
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
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('reading', 'readonly');
    const request = transaction.objectStore('reading').get('last-capture');
    request.onsuccess = () => {
      const value = request.result as Record<string, unknown> | undefined;
      if (!value) { resolve(undefined); return; }
      const activeFile = restoreStoredFile(value.audio, value.name, value.lastModified);
      if (!activeFile) { reject(new Error('Не удалось восстановить последнюю запись.')); return; }
      const rawSource = readSerializedFile(value.rawSource, 'запись.webm');
      const rawMp3 = readSerializedFile(value.rawMp3, 'запись.mp3');
      const trimmedMp3 = readSerializedFile(value.trimmedMp3, 'запись.mp3');
      const trimSummary = value.trimSummary && typeof value.trimSummary === 'object' ? value.trimSummary as EdgeTrimSummary : undefined;
      resolve({
        activeFile,
        rawSource,
        rawMp3,
        trimmedMp3,
        trimEdges: typeof value.trimEdges === 'boolean' ? value.trimEdges : true,
        trimSummary,
        customName: typeof value.customName === 'string' ? value.customName : undefined,
      });
    };
    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => database.close();
    transaction.onabort = () => { database.close(); reject(transaction.error); };
  });
}
