import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BlobSource, Input, MP3 } from 'mediabunny';

function buildWav(
  { leadSec = 0, toneSec, tailSec = 0, sampleRate = 44_100, channels = 1, name = 'голос.wav' }:
  { leadSec?: number; toneSec: number; tailSec?: number; sampleRate?: number; channels?: number; name?: string },
): File {
  const leadFrames = Math.round(leadSec * sampleRate);
  const toneFrames = Math.round(toneSec * sampleRate);
  const totalFrames = leadFrames + toneFrames + Math.round(tailSec * sampleRate);
  const bytes = Buffer.alloc(44 + totalFrames * channels * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * channels * 2, 28);
  bytes.writeUInt16LE(channels * 2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(totalFrames * channels * 2, 40);
  for (let index = 0; index < toneFrames; index++) {
    const sample = Math.round(Math.sin(index * 440 * Math.PI * 2 / sampleRate) * 10_000);
    const frame = leadFrames + index;
    for (let channel = 0; channel < channels; channel++) bytes.writeInt16LE(sample, 44 + (frame * channels + channel) * 2);
  }
  return new File([bytes], name, { type: 'audio/wav' });
}

function toneWav(seconds = 0.5, sampleRate = 44_100, channels = 1): File {
  return buildWav({ toneSec: seconds, sampleRate, channels, name: 'голос.wav' });
}

function paddedWav(leadSec: number, toneSec: number, tailSec: number, sampleRate = 48_000, channels = 2): File {
  return buildWav({ leadSec, toneSec, tailSec, sampleRate, channels, name: 'запись.wav' });
}

test('Экспорт создаёт настоящий MP3, а не переименовывает исходный контейнер', async () => {
  const modulePath = '../src/lib/mp3.ts';
  const converter = await import(modulePath).catch(() => undefined);
  assert.equal(typeof converter?.convertToMp3, 'function', 'В приложении отсутствует конвертация MP3');
  const source = toneWav();
  const result: File = await converter.convertToMp3(source, source.name);
  assert.equal(result.name, 'голос.mp3');
  assert.equal(result.type, 'audio/mpeg');
  assert.ok(result.size > 0);
  assert.notDeepEqual(new Uint8Array(await result.slice(0, 4).arrayBuffer()), new Uint8Array(await source.slice(0, 4).arrayBuffer()));
  const input = new Input({ source: new BlobSource(result), formats: [MP3] });
  try {
    const track = await input.getPrimaryAudioTrack();
    assert.ok(track, 'В MP3 отсутствует звуковая дорожка');
    assert.ok(Math.abs(await input.computeDuration() - 0.5) < 0.1, 'Длительность звука изменилась');
  } finally { input.dispose(); }
});

test('Отменённая конвертация не создаёт файл и не меняет исходник', async () => {
  const modulePath = '../src/lib/mp3.ts';
  const converter = await import(modulePath).catch(() => undefined);
  assert.equal(typeof converter?.convertToMp3, 'function', 'В приложении отсутствует конвертация MP3');
  const source = toneWav();
  const controller = new AbortController(); controller.abort();
  await assert.rejects(converter.convertToMp3(source, source.name, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(source.type, 'audio/wav');
});

test('Потоковый MP3 сохраняет длительность после записи нескольких блоков и обновления заголовка', async () => {
  const { convertToMp3 } = await import('../src/lib/mp3.ts');
  const source = toneWav(70);
  const result = await convertToMp3(source, source.name);
  assert.ok(result.size > 1024 * 1024);
  const input = new Input({ source: new BlobSource(result), formats: [MP3] });
  try {
    assert.ok(Math.abs(await input.computeDuration() - 70) < 0.1);
  } finally { input.dispose(); }
});

test('OPFS StreamTarget пишет MP3 с патчем по смещению 0 и удаляет временный файл при отмене', async () => {
  const originalStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  const files = new Map<string, Uint8Array>();
  const dir = {
    getDirectoryHandle: async () => dir,
    getFileHandle: async (name: string) => ({
      getFile: async () => new File([new Uint8Array(files.get(name) ?? new Uint8Array(0))], name, { type: 'audio/mpeg' }),
      createWritable: async () => {
        let buf = new Uint8Array(0);
        let aborted = false;
        return {
          write: async (chunk: Uint8Array | { type: 'write'; position?: number; data: Uint8Array }) => {
            if (aborted) throw new Error('Aborted');
            const data = chunk instanceof Uint8Array ? chunk : chunk.data;
            const pos = chunk instanceof Uint8Array ? buf.length : (chunk.position ?? buf.length);
            if (pos + data.length > buf.length) {
              const next = new Uint8Array(pos + data.length);
              next.set(buf);
              buf = next;
            }
            buf.set(data, pos);
          },
          close: async () => { if (!aborted) files.set(name, buf); },
          abort: async () => { aborted = true; },
        };
      },
    }),
    removeEntry: async (name: string) => { files.delete(name); },
  };
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => dir } });
  try {
    const { convertToMp3 } = await import('../src/lib/mp3.ts');
    const source = toneWav(1);
    const result = await convertToMp3(source, source.name);
    assert.equal(result.type, 'audio/mpeg');
    assert.equal(files.size, 1);
    const input = new Input({ source: new BlobSource(result), formats: [MP3] });
    try {
      assert.ok(Math.abs(await input.computeDuration() - 1) < 0.15);
    } finally { input.dispose(); }

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(convertToMp3(source, source.name, { signal: controller.signal }), { name: 'AbortError' });
    assert.equal(files.size, 1, 'Отмена не должна оставлять лишний временный файл в OPFS');
  } finally {
    if (originalStorage) Object.defineProperty(navigator, 'storage', originalStorage); else Reflect.deleteProperty(navigator, 'storage');
  }
});

async function assertMp3Profile(file: File, expectedDuration: number, sampleRate: number, channels: number): Promise<void> {
  const input = new Input({ source: new BlobSource(file), formats: [MP3] });
  try {
    const track = await input.getPrimaryAudioTrack();
    assert.ok(track);
    assert.equal(track.sampleRate, sampleRate);
    assert.equal(track.numberOfChannels, channels);
    const duration = await input.computeDuration();
    assert.ok(Math.abs(duration - expectedDuration) < 0.15);
    const estimatedBitrate = Math.round((file.size * 8) / duration);
    assert.ok(estimatedBitrate >= 220_000 && estimatedBitrate <= 290_000, `Ожидался битрейт около 256 кбит/с, получено ${estimatedBitrate}`);
    const stats = await track.computePacketStats();
    assert.ok(stats.averageBitrate >= 220_000 && stats.averageBitrate <= 290_000, `Ожидался пакетный битрейт около 256 кбит/с, получено ${stats.averageBitrate}`);
  } finally { input.dispose(); }
}

test('convertToMp3 кодирует с битрейтом ~256 кбит/с, сохраняет частоту и не перекодирует готовый MP3', async () => {
  const { TARGET_MP3_BITRATE, convertToMp3 } = await import('../src/lib/mp3.ts');
  assert.equal(TARGET_MP3_BITRATE, 256_000);
  const source = toneWav(2, 48_000, 2);
  const result = await convertToMp3(source, source.name);
  await assertMp3Profile(result, 2, 48_000, 2);

  const passthrough = await convertToMp3(result, 'копия.webm');
  assert.equal(passthrough.name, 'копия.mp3');
  assert.equal(passthrough.type, 'audio/mpeg');
  assert.deepEqual(new Uint8Array(await passthrough.arrayBuffer()), new Uint8Array(await result.arrayBuffer()));
});

test('removeSilenceToMp3 сохраняет битрейт ~256 кбит/с и частоту дискретизации 48 кГц', async () => {
  const { removeSilenceToMp3 } = await import('../src/lib/mp3.ts');
  const source = paddedWav(1, 2, 1, 48_000, 2);
  const trimmed = await removeSilenceToMp3(source, source.name, [{ start: 0, end: 1 }, { start: 3, end: 4 }], 4);
  await assertMp3Profile(trimmed, 2, 48_000, 2);
});
