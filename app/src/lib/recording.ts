import { withWebmDuration } from './webm-duration.ts';

/** Целевой битрейт захвата аудио вкладки в Opus (320 кбит/с). */
export const TARGET_CAPTURE_BITRATE = 320_000;

export type RecordingChunkHandler = (chunk: Blob, elapsedMs: number) => void | Promise<void>;
export interface RecordingOptions {
  assembleRaw?: () => Promise<Blob | undefined>;
}
export interface AudioRecording {
  result: Promise<{ file: File; warning?: string; partial?: boolean }>;
  stream: MediaStream;
  flush: () => void;
  stop: () => void;
  cancel: () => void;
}

export function recordAudioStream(
  stream: MediaStream,
  onTime: (seconds: number) => void,
  onChunk?: RecordingChunkHandler,
  options?: RecordingOptions,
): AudioRecording {
  const release = (): void => stream.getTracks().forEach(track => track.stop());
  const audioTracks = stream.getAudioTracks().filter(track => track.readyState === 'live');
  if (!audioTracks.length) {
    release();
    throw new Error('Звук не передан. Выберите вкладку Chrome/Edge и включите «Поделиться аудио вкладки».');
  }
  const mimeType = ['audio/webm;codecs=opus', 'audio/webm'].find(type => MediaRecorder.isTypeSupported(type));
  if (!mimeType) {
    release();
    throw new Error('Запись WebM не поддерживается. Откройте читалку в актуальном Chrome или Edge.');
  }
  const audioStream = new MediaStream(audioTracks);
  let recorder: MediaRecorder;
  try { recorder = new MediaRecorder(audioStream, { mimeType, audioBitsPerSecond: TARGET_CAPTURE_BITRATE }); }
  catch (cause) { release(); throw cause; }
  const fallbackChunks: Blob[] = [];
  const inFlightChunks = new Set<Blob>();
  const streamToJournal = Boolean(onChunk && options?.assembleRaw);
  let hasData = false;
  let cancelled = false;
  let failure: Error | undefined;
  let endedAt = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let persistence = Promise.resolve();
  let persistenceFailed = false;
  const startedAt = performance.now();
  const stop = (): void => {
    if (recorder.state !== 'inactive') { endedAt = performance.now(); recorder.stop(); }
  };
  const cleanup = (): void => {
    clearInterval(timer);
    stream.getTracks().forEach(track => track.removeEventListener('ended', stop));
    release();
  };
  const result = new Promise<{ file: File; warning?: string; partial?: boolean }>((resolve, reject) => {
    recorder.ondataavailable = event => {
      const chunk = event.data;
      if (!chunk.size) return;
      hasData = true;
      const elapsedMs = (endedAt || performance.now()) - startedAt;
      if (!streamToJournal || persistenceFailed || !onChunk) {
        fallbackChunks.push(chunk);
        if (onChunk && !persistenceFailed) {
          // Ошибка IndexedDB не останавливает MediaRecorder: исходник остаётся для скачивания.
          persistence = persistence.then(() => onChunk(chunk, elapsedMs)).then(() => undefined).catch(() => { persistenceFailed = true; });
        }
        return;
      }
      // В режиме потокового журнала удерживаем в памяти только неподтверждённые фрагменты.
      inFlightChunks.add(chunk);
      persistence = persistence.then(async () => {
        if (persistenceFailed) {
          inFlightChunks.delete(chunk);
          fallbackChunks.push(chunk);
          return;
        }
        try {
          await onChunk(chunk, elapsedMs);
          inFlightChunks.delete(chunk);
        } catch {
          persistenceFailed = true;
          inFlightChunks.delete(chunk);
          fallbackChunks.push(chunk);
        }
      });
    };
    recorder.onerror = () => { failure = new Error('Браузер прервал запись звука. Попробуйте выбрать вкладку заново.'); stop(); };
    recorder.onstop = async () => {
      const durationMs = (endedAt || performance.now()) - startedAt;
      cleanup();
      await persistence;
      if (cancelled) { reject(new DOMException('Запись отменена.', 'AbortError')); return; }
      if (failure && !hasData) { reject(failure); return; }
      if (!hasData || (durationMs < 250 && !failure)) { reject(new Error('Запись слишком короткая. Запишите хотя бы секунду звука.')); return; }
      try {
        let assembled: Blob | undefined;
        if (streamToJournal && options?.assembleRaw) {
          try {
            assembled = await options.assembleRaw();
          } catch {
            persistenceFailed = true;
          }
        }
        const parts: Blob[] = [];
        if (assembled?.size) parts.push(assembled);
        if (fallbackChunks.length) parts.push(...fallbackChunks);
        fallbackChunks.length = 0;
        if (!parts.length) {
          reject(failure || new Error('Не удалось собрать записанное аудио.'));
          return;
        }
        const blob = parts.length === 1 && parts[0].type === mimeType ? parts[0] : new Blob(parts, { type: mimeType });
        const fixed = await withWebmDuration(blob, durationMs);
        if (cancelled) { reject(new DOMException('Запись отменена.', 'AbortError')); return; }
        const warning = [
          failure?.message,
          failure ? 'Доступен частичный исходник. Скачайте его вручную.' : undefined,
          persistenceFailed ? 'Не удалось сохранить промежуточную запись в браузере. Скачайте исходник вручную.' : undefined,
        ].filter(Boolean).join(' ') || undefined;
        resolve({ file: new File([fixed], `запись-${new Date().toISOString().replace(/[:.]/gu, '-')}.webm`, { type: mimeType }), warning, ...(failure ? { partial: true } : {}) });
      } catch (cause) { reject(cause); }
    };
    stream.getTracks().forEach(track => track.addEventListener('ended', stop, { once: true }));
    try {
      recorder.start(1000);
      timer = setInterval(() => onTime((performance.now() - startedAt) / 1000), 1000);
    } catch (cause) { cleanup(); reject(cause); }
  });
  return {
    result, stream: audioStream, stop,
    flush: () => { if (recorder.state === 'recording') { try { recorder.requestData(); } catch { /* Между проверкой и вызовом источник мог завершиться. */ } } },
    cancel: () => { cancelled = true; stop(); },
  };
}

export async function captureTabAudio(
  onTime: (seconds: number) => void,
  onChunk?: RecordingChunkHandler,
  options?: RecordingOptions,
): Promise<AudioRecording> {
  if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === 'undefined') {
    throw new Error('Запись вкладки доступна в Chrome/Edge на компьютере через HTTPS или localhost.');
  }
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: true });
  const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
  if (surface && surface !== 'browser') {
    stream.getTracks().forEach(track => track.stop());
    throw new Error('Выберите отдельную вкладку браузера вместо всего экрана или окна.');
  }
  return recordAudioStream(stream, onTime, onChunk, options);
}
