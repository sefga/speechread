import type { StreamTarget as Mp3StreamTarget } from 'mediabunny';
import { createOpfsFileWriter } from './opfs.ts';
import { validateSilences, type AudioRange } from './silence.ts';

export interface Mp3Options {
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
}

/** Целевой постоянный битрейт кодирования MP3 (256 кбит/с). */
export const TARGET_MP3_BITRATE = 256_000;

let encoderRegistered = false;

export function mp3FileName(name: string): string {
  return `${name.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/\.[^.]*$/u, '').trim().slice(0, 140) || 'запись'}.mp3`;
}

export async function createMp3Target(StreamTarget: typeof Mp3StreamTarget) {
  const opfsWriter = await createOpfsFileWriter('mp3');
  if (opfsWriter) {
    let size = 0;
    const target = new StreamTarget(new WritableStream({
      async write({ data, position }) {
        if (position > size) throw new Error('В потоке MP3 пропущены данные.');
        await opfsWriter.writeAt(position, data);
        size = Math.max(size, position + data.byteLength);
      },
    }), { chunked: true, chunkSize: 1024 * 1024 });
    return {
      target,
      file: (name: string) => opfsWriter.finalize(name, 'audio/mpeg'),
      abort: () => opfsWriter.abort(),
    };
  }

  const parts: Blob[] = [];
  let size = 0;
  const target = new StreamTarget(new WritableStream({
    write({ data, position }) {
      if (position > size) throw new Error('В потоке MP3 пропущены данные.');
      const part = new Blob([data]);
      if (position === size) {
        parts.push(part);
      } else {
        // Кодировщик дописывает таблицу перемотки в начало файла после последнего кадра.
        const previous = new Blob(parts);
        parts.splice(0, parts.length, previous.slice(0, position), part, previous.slice(position + part.size));
      }
      size = Math.max(size, position + part.size);
    },
  }), { chunked: true, chunkSize: 1024 * 1024 });
  return {
    target,
    file: async (name: string) => new File(parts, name, { type: 'audio/mpeg' }),
    abort: async () => { parts.length = 0; },
  };
}

export async function convertToMp3(source: Blob, name: string, { signal, onProgress }: Mp3Options = {}): Promise<File> {
  signal?.throwIfAborted();
  if (!source.size) throw new Error('Для MP3 нужен непустой аудиофайл.');
  const [media, encoder] = await Promise.all([import('mediabunny'), import('@mediabunny/mp3-encoder')]);
  signal?.throwIfAborted();
  if (!encoderRegistered) { encoder.registerMp3Encoder(); encoderRegistered = true; }
  const fileName = mp3FileName(name);
  const input = new media.Input({ source: new media.BlobSource(source), formats: media.ALL_FORMATS });
  let conversion: Awaited<ReturnType<typeof media.Conversion.init>> | undefined;
  let mp3: Awaited<ReturnType<typeof createMp3Target>> | undefined;
  let finalized = false;
  const cancel = (): void => { void conversion?.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('В файле не найдена звуковая дорожка.');
    signal?.throwIfAborted();
    if (await input.getFormat() === media.MP3) {
      onProgress?.(1);
      return new File([source], fileName, { type: 'audio/mpeg' });
    }
    mp3 = await createMp3Target(media.StreamTarget);
    const output = new media.Output({ format: new media.Mp3OutputFormat(), target: mp3.target });
    conversion = await media.Conversion.init({
      input, output, tracks: 'primary', video: { discard: true },
      audio: { codec: 'mp3', quality: new media.Quality({ bitrate: TARGET_MP3_BITRATE }) },
    });
    signal?.throwIfAborted();
    if (!conversion.isValid) throw new Error('Браузер не смог декодировать аудио. Попробуйте актуальный Chrome или Edge.');
    conversion.onProgress = progress => onProgress?.(Math.min(1, Math.max(0, progress)));
    await conversion.execute();
    signal?.throwIfAborted();
    const file = await mp3.file(fileName);
    finalized = true;
    if (!file.size) throw new Error('Не удалось создать MP3.');
    return file;
  } catch (cause) {
    signal?.throwIfAborted();
    throw cause;
  } finally {
    signal?.removeEventListener('abort', cancel);
    await conversion?.cancel().catch(() => undefined);
    if (mp3 && !finalized) await mp3.abort().catch(() => undefined);
    input.dispose();
  }
}

export async function removeSilenceToMp3(source: Blob, name: string, ranges: AudioRange[], duration: number, { signal, onProgress }: Mp3Options = {}): Promise<File> {
  signal?.throwIfAborted();
  const cuts = validateSilences(ranges, duration);
  if (!cuts.length) return convertToMp3(source, name, { signal, onProgress });
  if (!source.size) throw new Error('Для MP3 нужен непустой аудиофайл.');
  const [media, encoder] = await Promise.all([import('mediabunny'), import('@mediabunny/mp3-encoder')]);
  signal?.throwIfAborted();
  if (!encoderRegistered) {encoder.registerMp3Encoder();encoderRegistered = true;}
  const input = new media.Input({ source: new media.BlobSource(source), formats: media.ALL_FORMATS });
  const mp3 = await createMp3Target(media.StreamTarget);
  const output = new media.Output({ format: new media.Mp3OutputFormat(), target: mp3.target });
  let conversion: Awaited<ReturnType<typeof media.Conversion.init>> | undefined;
  let finalized = false;
  let cutIndex = 0, writtenFrames = 0, sampleRate = 0;
  const cancel = (): void => { void conversion?.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    conversion = await media.Conversion.init({
      input, output, tracks: 'primary', video: { discard: true },
      audio: {
        codec: 'mp3', quality: new media.Quality({ bitrate: TARGET_MP3_BITRATE }), forceTranscode: true,
        process: sample => {
          signal?.throwIfAborted();
          if (sampleRate && sampleRate !== sample.sampleRate) throw new Error('Частота дискретизации меняется внутри записи.');
          sampleRate = sample.sampleRate;
          const start = sample.timestamp, end = start + sample.duration;
          while (cutIndex < cuts.length && cuts[cutIndex].end <= start) cutIndex++;
          const kept: { start: number; end: number }[] = [];
          let cursor = cuts[0]?.start === 0 && start < 0 ? 0 : start, index = cutIndex;
          while (index < cuts.length && cuts[index].start < end) {
            if (cuts[index].start > cursor) kept.push({start:cursor,end:Math.min(end,cuts[index].start)});
            cursor = Math.max(cursor,cuts[index].end);index++;
          }
          if (cursor < end) kept.push({start:cursor,end});
          return kept.flatMap(part => {
            const from = Math.max(0,Math.ceil((part.start - start) * sample.sampleRate - 1e-7));
            const to = Math.min(sample.numberOfFrames,Math.floor((part.end - start) * sample.sampleRate + 1e-7));
            if (to <= from) return [];
            const trimmed = sample.trim(from,to);
            trimmed.setTimestamp(writtenFrames / sample.sampleRate);
            writtenFrames += trimmed.numberOfFrames;
            return [trimmed];
          });
        },
      },
    });
    signal?.throwIfAborted();
    if (!conversion.isValid) throw new Error('Браузер не смог обработать аудио. Попробуйте актуальный Chrome или Edge.');
    conversion.onProgress = value => onProgress?.(Math.min(1, Math.max(0, value)));
    await conversion.execute();
    signal?.throwIfAborted();
    const file = await mp3.file(mp3FileName(name));
    finalized = true;
    if (!file.size || !writtenFrames) throw new Error('После удаления пауз не осталось аудио. Исходная запись сохранена.');
    return file;
  } catch (cause) {
    signal?.throwIfAborted();
    throw cause;
  } finally {
    signal?.removeEventListener('abort', cancel);
    await conversion?.cancel().catch(() => undefined);
    if (!finalized) await mp3.abort().catch(() => undefined);
    input.dispose();
  }
}
