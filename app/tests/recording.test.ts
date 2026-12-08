import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TARGET_CAPTURE_BITRATE, recordAudioStream } from '../src/lib/recording.ts';

test('Захват без звука освобождает все дорожки и сообщает, как выбрать источник', () => {
  let stopped = 0;
  const stream = {
    getAudioTracks: () => [],
    getTracks: () => [{ stop: () => { stopped++; } }],
  } as unknown as MediaStream;
  assert.throws(() => recordAudioStream(stream, () => undefined), /Поделиться аудио вкладки/u);
  assert.equal(stopped, 1);
});

test('Отсутствие кодека освобождает источник до начала записи', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  let stopped = 0;
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: { isTypeSupported: () => false } });
  const track = { readyState: 'live', stop: () => { stopped++; } };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
  try {
    assert.throws(() => recordAudioStream(stream, () => undefined), /WebM не поддерживается/u);
    assert.equal(stopped, 1);
  } finally {
    if (original) Object.defineProperty(globalThis, 'MediaRecorder', original);
    else Reflect.deleteProperty(globalThis, 'MediaRecorder');
  }
});

test('Захват потока задаёт целевой битрейт Opus 320 кбит/с', async () => {
  assert.equal(TARGET_CAPTURE_BITRATE, 320_000);
  const originalRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  const originalStream = Object.getOwnPropertyDescriptor(globalThis, 'MediaStream');
  let capturedOptions: MediaRecorderOptions | undefined;

  class FakeRecorder {
    static isTypeSupported(type: string): boolean { return type === 'audio/webm;codecs=opus'; }
    state: RecordingState = 'inactive';
    ondataavailable: ((event: BlobEvent) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(_stream: MediaStream, options?: MediaRecorderOptions) { capturedOptions = options; }
    start(): void { this.state = 'recording'; }
    stop(): void { this.state = 'inactive'; queueMicrotask(() => this.onstop?.()); }
    requestData(): void {}
  }

  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: FakeRecorder });
  Object.defineProperty(globalThis, 'MediaStream', { configurable: true, value: class {} });
  const track = { readyState: 'live', stop: () => {}, addEventListener: () => {}, removeEventListener: () => {} };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
  try {
    const recording = recordAudioStream(stream, () => undefined);
    assert.ok(recording.stream);
    assert.deepEqual(capturedOptions, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 320_000 });
    recording.cancel();
    await assert.rejects(recording.result, { name: 'AbortError' });
  } finally {
    for (const [name, descriptor] of [['MediaRecorder', originalRecorder], ['MediaStream', originalStream]] as const) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
