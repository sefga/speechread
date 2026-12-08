/** Порог слышимости для живого анализа (-48 dBFS, согласовано с EDGE_SILENCE_RMS). */
export const LIVE_SILENCE_RMS = 10 ** (-48 / 20);
/** Минимальная длительность непрерывного звука для подтверждения речи/аудио и сброса тишины. */
export const LIVE_AUDIBLE_CONFIRM_MS = 300;
/** Базовое окно анализа уровня звука в реальном времени. */
export const LIVE_WINDOW_MS = 200;

export type SilenceTimeoutSeconds = 10 | 60 | 180;
export type AutoStopReason = 'silence' | 'timer';
export type StopOrigin = 'manual' | 'ended' | AutoStopReason;

export interface AutoStopPreset<T extends number> {
  value: T | null;
  label: string;
}

export const SILENCE_PRESETS: ReadonlyArray<AutoStopPreset<SilenceTimeoutSeconds>> = [
  { value: null, label: 'Выкл' },
  { value: 10, label: '10 сек' },
  { value: 60, label: '1 мин' },
  { value: 180, label: '3 мин' },
];

export const TIMER_PRESETS: ReadonlyArray<AutoStopPreset<number>> = [
  { value: null, label: 'Выкл' },
  { value: 900, label: '15 мин' },
  { value: 1800, label: '30 мин' },
  { value: 2700, label: '45 мин' },
  { value: 3600, label: '1 ч' },
  { value: 5400, label: '1 ч 30 мин' },
  { value: 7200, label: '2 ч' },
  { value: 10800, label: '3 ч' },
  { value: 14400, label: '4 ч' },
  { value: 21600, label: '6 ч' },
  { value: 28800, label: '8 ч' },
  { value: 43200, label: '12 ч' },
];

function findPresetLabel<T extends number>(
  presets: ReadonlyArray<AutoStopPreset<T>>,
  value: number | null,
  fallbackUnit: (seconds: number) => string,
): string {
  if (value === null) return 'Выкл';
  return presets.find(preset => preset.value === value)?.label ?? fallbackUnit(value);
}

/** Возвращает человекочитаемую подпись выбранного порога тишины. */
export function formatSilenceLabel(seconds: number | null): string {
  return findPresetLabel(SILENCE_PRESETS, seconds, value =>
    value < 60 ? `${value} сек` : `${Math.round(value / 60)} мин`,
  );
}

/** Возвращает человекочитаемую подпись выбранной длительности таймера. */
export function formatTimerLabel(seconds: number | null): string {
  return findPresetLabel(TIMER_PRESETS, seconds, value => {
    const minutes = Math.round(value / 60);
    if (minutes < 60) return `${minutes} мин`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
  });
}

/** Формирует минималистичный заголовок спойлера «Автоостановка». */
export function formatAutoStopSummary(options: {
  silenceSeconds: SilenceTimeoutSeconds | null;
  timerSeconds: number | null;
  remainingTimerSeconds: number | null;
  isRecording: boolean;
  formatRemaining: (seconds: number) => string;
}): string {
  const parts: string[] = [];
  if (options.silenceSeconds !== null) {
    parts.push(`тишина ${formatSilenceLabel(options.silenceSeconds)}`);
  }
  if (options.timerSeconds !== null) {
    parts.push(
      options.isRecording && options.remainingTimerSeconds !== null
        ? `осталось ${options.formatRemaining(options.remainingTimerSeconds)}`
        : `таймер ${formatTimerLabel(options.timerSeconds)}`,
    );
  }
  return parts.length ? `Автоостановка (${parts.join(' · ')})` : 'Автоостановка';
}

export interface SilenceTrackerSnapshot {
  thresholdMs: number | null;
  hasHeardAudio: boolean;
  silentElapsedMs: number;
  triggered: boolean;
}

export interface SilenceTracker {
  setThreshold: (seconds: SilenceTimeoutSeconds | null, nowMs?: number) => void;
  pushRms: (rms: number, windowMs?: number, nowMs?: number) => boolean;
  getSnapshot: (nowMs?: number) => SilenceTrackerSnapshot;
}

/** Отслеживает продолжительную тишину только после первого подтверждённого звука. */
export function createSilenceTracker(
  initialThresholdSeconds: SilenceTimeoutSeconds | null = null,
  initialNowMs = 0,
): SilenceTracker {
  let thresholdMs = initialThresholdSeconds === null ? null : initialThresholdSeconds * 1000;
  let hasHeardAudio = false;
  let inSpeech = false;
  let audibleStreakMs = 0;
  let silentSinceMs: number | null = null;
  let triggered = false;
  void initialNowMs;

  return {
    setThreshold(seconds, nowMs = performance.now()): void {
      const nextMs = seconds === null ? null : seconds * 1000;
      if (nextMs === thresholdMs) return;
      thresholdMs = nextMs;
      if (nextMs === null) {
        silentSinceMs = null;
        return;
      }
      // При включении или смене порога на уже замолчавшей записи считаем от момента изменения.
      if (hasHeardAudio && !inSpeech) {
        silentSinceMs = nowMs;
      }
    },

    pushRms(rms, windowMs = LIVE_WINDOW_MS, nowMs = performance.now()): boolean {
      if (triggered) return false;
      const safeWindow = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : LIVE_WINDOW_MS;
      if (Number.isFinite(rms) && rms >= LIVE_SILENCE_RMS) {
        audibleStreakMs += safeWindow;
        if (audibleStreakMs >= LIVE_AUDIBLE_CONFIRM_MS) {
          hasHeardAudio = true;
          inSpeech = true;
          silentSinceMs = null;
        }
        return false;
      }
      audibleStreakMs = 0;
      inSpeech = false;
      if (!hasHeardAudio || thresholdMs === null) return false;
      silentSinceMs ??= nowMs;
      if (nowMs - silentSinceMs >= thresholdMs) {
        triggered = true;
        return true;
      }
      return false;
    },

    getSnapshot(nowMs = performance.now()): SilenceTrackerSnapshot {
      return {
        thresholdMs,
        hasHeardAudio,
        silentElapsedMs: silentSinceMs === null ? 0 : Math.max(0, nowMs - silentSinceMs),
        triggered,
      };
    },
  };
}

export interface AutoStopControllerOptions {
  silenceSeconds: SilenceTimeoutSeconds | null;
  timerSeconds: number | null;
  nowMs?: number;
  onTrigger: (reason: AutoStopReason) => void;
}

export interface AutoStopController {
  setSilenceSeconds: (seconds: SilenceTimeoutSeconds | null, nowMs?: number) => void;
  setTimerSeconds: (seconds: number | null, nowMs?: number) => void;
  pushRms: (rms: number, windowMs?: number, nowMs?: number) => AutoStopReason | null;
  tick: (nowMs?: number) => AutoStopReason | null;
  getRemainingTimerSeconds: (nowMs?: number) => number | null;
  getSilenceSnapshot: (nowMs?: number) => SilenceTrackerSnapshot;
  disarm: () => void;
  isDisarmed: () => boolean;
}

/** Координирует тишину и таймер по принципу «кто сработает первым» с защитой от двойного stop(). */
export function createAutoStopController(options: AutoStopControllerOptions): AutoStopController {
  const startNow = options.nowMs ?? performance.now();
  const silenceTracker = createSilenceTracker(options.silenceSeconds, startNow);
  let deadlineMs: number | null = options.timerSeconds === null ? null : startNow + options.timerSeconds * 1000;
  let disarmed = false;

  const fire = (reason: AutoStopReason): AutoStopReason => {
    disarmed = true;
    options.onTrigger(reason);
    return reason;
  };

  const checkTimer = (nowMs: number): AutoStopReason | null => {
    if (disarmed || deadlineMs === null) return null;
    return nowMs >= deadlineMs ? fire('timer') : null;
  };

  return {
    setSilenceSeconds(seconds, nowMs = performance.now()): void {
      if (disarmed) return;
      silenceTracker.setThreshold(seconds, nowMs);
    },

    setTimerSeconds(seconds, nowMs = performance.now()): void {
      if (disarmed) return;
      deadlineMs = seconds === null ? null : nowMs + seconds * 1000;
    },

    pushRms(rms, windowMs = LIVE_WINDOW_MS, nowMs = performance.now()): AutoStopReason | null {
      if (disarmed) return null;
      const timerHit = checkTimer(nowMs);
      if (timerHit) return timerHit;
      return silenceTracker.pushRms(rms, windowMs, nowMs) ? fire('silence') : null;
    },

    tick(nowMs = performance.now()): AutoStopReason | null {
      return checkTimer(nowMs);
    },

    getRemainingTimerSeconds(nowMs = performance.now()): number | null {
      if (disarmed || deadlineMs === null) return null;
      return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
    },

    getSilenceSnapshot(nowMs = performance.now()): SilenceTrackerSnapshot {
      return silenceTracker.getSnapshot(nowMs);
    },

    disarm(): void {
      disarmed = true;
    },

    isDisarmed(): boolean {
      return disarmed;
    },
  };
}

const WORKLET_PROCESSOR_NAME = 'speechread-silence-monitor';
const WORKLET_SOURCE = `
class SpeechreadSilenceMonitor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._sumSq = 0;
    this._frames = 0;
    this._targetFrames = Math.max(128, Math.round(sampleRate * 0.2));
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length || !input[0]) return true;
    const frameCount = input[0].length;
    for (let i = 0; i < frameCount; i++) {
      let peak = 0;
      for (let ch = 0; ch < input.length; ch++) {
        const channel = input[ch];
        if (!channel) continue;
        const abs = Math.abs(channel[i]);
        if (abs > peak) peak = abs;
      }
      this._sumSq += peak * peak;
    }
    this._frames += frameCount;
    if (this._frames >= this._targetFrames) {
      const rms = Math.sqrt(this._sumSq / this._frames);
      const windowMs = (this._frames / sampleRate) * 1000;
      this.port.postMessage({ rms, windowMs });
      this._sumSq = 0;
      this._frames = 0;
    }
    return true;
  }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', SpeechreadSilenceMonitor);
`;

export interface LiveSilenceMonitorHandle {
  dispose: () => void;
}

export interface LiveSilenceMonitorOptions {
  audioContext?: AudioContext;
  onSample: (rms: number, windowMs: number, nowMs: number) => void;
  onUnavailable?: () => void;
}

type AudioContextConstructor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextConstructor | undefined {
  return (globalThis as { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor }).AudioContext
    ?? (globalThis as { webkitAudioContext?: AudioContextConstructor }).webkitAudioContext;
}

/** Создаёт AudioContext синхронно в обработчике клика, чтобы избежать статуса suspended. */
export function createPrewarmedAudioContext(): AudioContext | undefined {
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return undefined;
  try {
    const ctx = new Ctor();
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    return ctx;
  } catch {
    return undefined;
  }
}

/** Подключает пассивный анализ уровня звука к живому MediaStream без вывода звука в колонки. */
export function attachLiveSilenceMonitor(
  stream: MediaStream,
  options: LiveSilenceMonitorOptions,
): LiveSilenceMonitorHandle {
  let ctx = options.audioContext;
  if (!ctx) {
    ctx = createPrewarmedAudioContext();
  }
  if (!ctx) {
    options.onUnavailable?.();
    return { dispose: () => undefined };
  }
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }

  let disposed = false;
  let source: MediaStreamAudioSourceNode | undefined;
  let zeroGain: GainNode | undefined;
  let workletNode: AudioWorkletNode | undefined;
  let analyserNode: AnalyserNode | undefined;
  let fallbackTimer: ReturnType<typeof setInterval> | undefined;
  let unavailableNotified = false;

  const notifyUnavailable = (): void => {
    if (unavailableNotified || disposed) return;
    unavailableNotified = true;
    options.onUnavailable?.();
  };

  const cleanupGraph = (): void => {
    if (fallbackTimer !== undefined) {
      clearInterval(fallbackTimer);
      fallbackTimer = undefined;
    }
    if (workletNode) {
      workletNode.port.onmessage = null;
      try { workletNode.disconnect(); } catch { /* Игнорируем повторное отключение. */ }
      workletNode = undefined;
    }
    if (analyserNode) {
      try { analyserNode.disconnect(); } catch { /* Игнорируем повторное отключение. */ }
      analyserNode = undefined;
    }
    if (source) {
      try { source.disconnect(); } catch { /* Игнорируем повторное отключение. */ }
      source = undefined;
    }
    if (zeroGain) {
      try { zeroGain.disconnect(); } catch { /* Игнорируем повторное отключение. */ }
      zeroGain = undefined;
    }
    if (ctx) {
      const targetCtx = ctx;
      ctx = undefined;
      if (targetCtx.state !== 'closed') {
        void targetCtx.close().catch(() => undefined);
      }
    }
  };

  const startAnalyserFallback = (): void => {
    if (disposed || !ctx || !source || !zeroGain) return;
    try {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyserNode = analyser;
      source.connect(analyser);
      analyser.connect(zeroGain);
      const samples = new Float32Array(analyser.fftSize);
      let lastAt = performance.now();
      fallbackTimer = setInterval(() => {
        if (disposed) return;
        const now = performance.now();
        const dt = Math.max(20, Math.min(2000, now - lastAt));
        lastAt = now;
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) {
          sum += samples[i] * samples[i];
        }
        options.onSample(Math.sqrt(sum / samples.length), dt, now);
      }, LIVE_WINDOW_MS);
    } catch {
      notifyUnavailable();
      cleanupGraph();
    }
  };

  try {
    source = ctx.createMediaStreamSource(stream);
    zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;
    zeroGain.connect(ctx.destination);
  } catch {
    notifyUnavailable();
    cleanupGraph();
    return { dispose: () => undefined };
  }

  const canUseWorklet = Boolean(
    ctx.audioWorklet
    && typeof AudioWorkletNode !== 'undefined'
    && typeof Blob !== 'undefined'
    && typeof URL?.createObjectURL === 'function',
  );

  if (!canUseWorklet) {
    startAnalyserFallback();
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        cleanupGraph();
      },
    };
  }

  const blobUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
  void ctx.audioWorklet.addModule(blobUrl)
    .then(() => {
      if (disposed || !ctx || !source || !zeroGain) return;
      const node = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME);
      workletNode = node;
      node.port.onmessage = (event: MessageEvent<{ rms?: number; windowMs?: number }>) => {
        if (disposed) return;
        const rms = typeof event.data?.rms === 'number' ? event.data.rms : 0;
        const windowMs = typeof event.data?.windowMs === 'number' ? event.data.windowMs : LIVE_WINDOW_MS;
        options.onSample(rms, windowMs, performance.now());
      };
      source.connect(node);
      node.connect(zeroGain);
    })
    .catch(() => {
      startAnalyserFallback();
    })
    .finally(() => {
      URL.revokeObjectURL(blobUrl);
    });

  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cleanupGraph();
    },
  };
}
