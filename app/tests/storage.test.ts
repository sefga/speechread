import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCaptureRecord, saveCaptureRecord } from '../src/lib/storage.ts';
import { registerOpfsKey } from '../src/lib/opfs.ts';

const originalIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
const originalStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');

function fakeIdb() {
  const values = new Map<string, unknown>();
  const database = {
    close: () => {},
    transaction: (_storeName: string) => {
      let pending = 0, failed = false;
      const pendingWrites: { key: string; value: unknown }[] = [];
      const tx = {
        error: null as DOMException | null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore: () => ({
          get: (key: string) => req(() => values.get(key)),
          put: (value: unknown, key: string) => req(() => { pendingWrites.push({ key, value }); return key; }),
        }),
      };
      function finish() {
        queueMicrotask(() => {
          if (pending || failed) return;
          for (const item of pendingWrites) values.set(item.key, item.value);
          tx.oncomplete?.();
        });
      }
      function req(fn: () => unknown) {
        const result = { result: undefined as unknown, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
        pending++;
        queueMicrotask(() => {
          if (failed) return;
          try { result.result = fn(); result.onsuccess?.(); }
          catch (cause) { failed = true; tx.error = cause as DOMException; result.onerror?.(); tx.onerror?.(); }
          pending--; finish();
        });
        return result;
      }
      finish();
      return tx;
    },
  };
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open: () => {
      const request = { result: database, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  } });
  return values;
}

function fakeOpfs() {
  const files = new Map<string, Uint8Array>();
  let failOnPrefix: RegExp | undefined;
  const dir = {
    getDirectoryHandle: async () => dir,
    getFileHandle: async (name: string, options?: { create?: boolean }) => {
      if (!options?.create && !files.has(name)) throw new DOMException('Не найдено', 'NotFoundError');
      if (options?.create && !files.has(name)) files.set(name, new Uint8Array(0));
      return {
        getFile: async () => new File([new Uint8Array(files.get(name) ?? new Uint8Array(0))], name),
        createWritable: async () => {
          const chunks: Uint8Array[] = [];
          let aborted = false;
          return {
            write: async (data: Uint8Array) => {
              if (aborted) throw new Error('Aborted');
              if (failOnPrefix?.test(name)) throw new DOMException('Нет места', 'QuotaExceededError');
              chunks.push(new Uint8Array(data));
            },
            close: async () => {
              if (aborted) return;
              const total = chunks.reduce((sum, item) => sum + item.length, 0);
              const out = new Uint8Array(total);
              let offset = 0;
              for (const item of chunks) { out.set(item, offset); offset += item.length; }
              files.set(name, out);
            },
            abort: async () => { aborted = true; },
          };
        },
      };
    },
    removeEntry: async (name: string) => { files.delete(name); },
  };
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => dir } });
  return { files, setFailOnPrefix: (pattern?: RegExp) => { failOnPrefix = pattern; } };
}

afterEach(() => {
  if (originalIdb) Object.defineProperty(globalThis, 'indexedDB', originalIdb); else Reflect.deleteProperty(globalThis, 'indexedDB');
  if (originalStorage) Object.defineProperty(navigator, 'storage', originalStorage); else Reflect.deleteProperty(navigator, 'storage');
});

test('OPFS сохраняет rawSource и активный MP3 раздельно без дублирования, переиспользует WeakMap-ключи и очищает старые файлы', async () => {
  const idb = fakeIdb();
  const opfs = fakeOpfs();
  const rawSource = new File(['webm-source'], 'исходник.webm', { type: 'audio/webm' });
  const trimmedMp3 = new File(['mp3-data'], 'готовый.mp3', { type: 'audio/mpeg' });
  opfs.files.set('existing-mp3.bin', new TextEncoder().encode('mp3-data'));
  registerOpfsKey(trimmedMp3, 'existing-mp3.bin');

  const first = await saveCaptureRecord({
    activeFile: trimmedMp3,
    rawSource,
    trimmedMp3,
    trimEdges: true,
    customName: 'лекция',
  });
  assert.equal(first.fallbackOnly, false);
  assert.ok(first.record.rawSource);
  assert.notEqual(first.record.rawSource, rawSource, 'rawSource должен возвращаться как ссылка на сохранённый OPFS-файл');
  assert.equal(opfs.files.size, 2, 'Должны храниться только 1 MP3 и 1 WebM без дубля activeFile');
  const stored = idb.get('last-capture') as Record<string, unknown>;
  assert.equal(stored.opfsRecord, true);

  const loaded = await loadCaptureRecord();
  assert.ok(loaded);
  assert.equal(await loaded.activeFile.text(), 'mp3-data');
  assert.equal(await loaded.rawSource?.text(), 'webm-source');
  assert.equal(loaded.activeFile, loaded.trimmedMp3);
  assert.equal(loaded.customName, 'лекция');

  const nextMp3 = new File(['new-mp3'], 'новая.mp3', { type: 'audio/mpeg' });
  await saveCaptureRecord({ activeFile: nextMp3, trimmedMp3: nextMp3, trimEdges: true });
  assert.equal(opfs.files.size, 1, 'Устаревшие OPFS-файлы предыдущей записи должны удалиться');
  assert.equal(await (await loadCaptureRecord())?.activeFile.text(), 'new-mp3');
});

test('При нехватке места в OPFS сохраняется только activeFile с флагом fallbackOnly', async () => {
  fakeIdb();
  const opfs = fakeOpfs();
  const activeMp3 = new File(['active-mp3'], 'итог.mp3', { type: 'audio/mpeg' });
  const rawSource = new File(['raw-webm'], 'исходник.webm', { type: 'audio/webm' });
  opfs.setFailOnPrefix(/^record-raw-/u);

  const res = await saveCaptureRecord({
    activeFile: activeMp3,
    rawSource,
    trimmedMp3: activeMp3,
    trimEdges: true,
  });
  assert.equal(res.fallbackOnly, true);
  assert.equal(opfs.files.size, 1);
  const loaded = await loadCaptureRecord();
  assert.equal(await loaded?.activeFile.text(), 'active-mp3');
  assert.equal(loaded?.rawSource, undefined);
});

test('Обратная совместимость: чтение legacy Blob-формата last-capture из IndexedDB', async () => {
  const idb = fakeIdb();
  idb.set('last-capture', {
    audio: new Blob(['старый-mp3'], { type: 'audio/mpeg' }),
    name: 'архив.mp3',
    lastModified: 123456,
    trimEdges: false,
    rawSource: { blob: new Blob(['старый-webm'], { type: 'audio/webm' }), name: 'архив.webm', lastModified: 123400 },
  });
  const loaded = await loadCaptureRecord();
  assert.ok(loaded);
  assert.equal(loaded.activeFile.name, 'архив.mp3');
  assert.equal(await loaded.activeFile.text(), 'старый-mp3');
  assert.equal(loaded.trimEdges, false);
  assert.equal(await loaded.rawSource?.text(), 'старый-webm');
});
