# Контракты модулей: Автоостановка по тишине и таймеру

## 1. `app/src/lib/auto-stop.ts`

- Константы и форматы:
  - `LIVE_SILENCE_RMS = 10 ** (-48 / 20)`
  - `LIVE_AUDIBLE_CONFIRM_MS = 300`
  - `LIVE_WINDOW_MS = 200`
  - `SILENCE_PRESETS`: `Выкл (null)`, `1 мин (60)`, `2 мин (120)`, `5 мин (300)`
  - `TIMER_PRESETS`: `Выкл (null)`, `15 мин` .. `12 ч`
  - `formatSilenceLabel(seconds)` и `formatTimerLabel(seconds)` — человекочитаемые русскоязычные подписи.
- `createSilenceTracker(initialThresholdSeconds, nowMs?)`:
  - `setThreshold(seconds: SilenceTimeoutSeconds | null, nowMs?: number): void`
  - `pushRms(rms: number, windowMs?: number, nowMs?: number): boolean` — возвращает `true` ровно один раз при первом достижении непрерывной тишиной заданного порога после подтверждённого звука.
  - `getSnapshot(nowMs?: number): { thresholdMs: number | null; hasHeardAudio: boolean; silentElapsedMs: number; triggered: boolean }`
- `createAutoStopController(options)`:
  - Принимает `{ silenceSeconds, timerSeconds, nowMs?, onTrigger(reason: AutoStopReason): void }`.
  - Методы: `setSilenceSeconds(seconds, nowMs?)`, `setTimerSeconds(seconds, nowMs?)`, `pushRms(rms, windowMs?, nowMs?)`, `tick(nowMs?)`, `getRemainingTimerSeconds(nowMs?)`, `disarm()`, `isDisarmed()`.
  - Гарантирует однократный вызов `onTrigger` максимум один раз (при срабатывании тишины, таймера или до `disarm()`).
- `attachLiveSilenceMonitor(stream, options)`:
  - Создаёт (или принимает заранее созданный) `AudioContext`, подключает `MediaStreamAudioSourceNode` → `AudioWorkletNode` (при недоступности или ошибке `AudioWorklet` — `AnalyserNode`) → `GainNode(0)` → `destination`.
  - Передаёт измеренный `rms` и длительность окна в `onSample(rms, windowMs)`.
  - При невозможности анализа звука вызывает `onUnavailable()` один раз, не бросает исключение, возвращает `{ dispose(): void }`.

## 2. `app/src/lib/recording.ts`

- Интерфейс `AudioRecording`:
  - Добавляется поле `stream: MediaStream` (ссылка на аудиопоток `audioStream`, переданный в `MediaRecorder`).
  - Все прежние поля (`result`, `flush`, `stop`, `cancel`) и поведение без параметров/колбэков полностью сохраняются.

## 3. `app/src/components/AudioCapture.tsx` и `app/src/lib/reader-styles.ts`

- В карточке 1 (`Запись звука вкладки`) под `.capture-controls-row` рендерится свёрнутый по умолчанию `<details className="autostop-disclosure">`:
  - `<summary className="autostop-summary">`: без активных условий — строго `Автоостановка`; при наличии активного условия — `Автоостановка (...)` с показом оставшегося времени таймера во время записи.
  - Внутри: кнопки пресетов тишины (`Выкл`, `1 мин`, `2 мин`, `5 мин`) и одна строка `<select>` для таймера (`Выкл`, `15 мин`–`12 ч`).
  - При остановке по `silence` или `timer` выполняется стандартная цепочка сохранения/MP3/скачивания с явным русскоязычным пояснением причины остановки.
