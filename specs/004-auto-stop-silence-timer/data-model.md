# Модель данных: Автоостановка по тишине и таймеру

Изменения схем хранения IndexedDB (`text-and-voice`) и OPFS (`last-capture`, `capture-journal`) не требуются: настройки автостопа живут только в памяти текущей сессии вкладки и сбрасываются при перезагрузке страницы (`FR-009`).

## Сущности в памяти (`app/src/lib/auto-stop.ts`)

1. **`SilenceTimeoutSeconds`**: `60 | 120 | 300 | null`
   - Пресеты: `Выкл` (`null`, по умолчанию), `1 мин` (`60`), `2 мин` (`120`), `5 мин` (`300`).
2. **`TIMER_PRESETS`**: `ReadonlyArray<{ value: number | null; label: string }>`
   - Варианты в секундах: `null` (`Выкл`, по умолчанию), `900` (`15 мин`), `1800` (`30 мин`), `2700` (`45 мин`), `3600` (`1 ч`), `5400` (`1 ч 30 мин`), `7200` (`2 ч`), `10800` (`3 ч`), `14400` (`4 ч`), `21600` (`6 ч`), `28800` (`8 ч`), `43200` (`12 ч`).
3. **`AutoStopReason` / `StopOrigin`**:
   - `AutoStopReason = 'silence' | 'timer'`
   - `StopOrigin = 'manual' | 'ended' | 'silence' | 'timer'`
4. **`SilenceTrackerState`** (внутреннее состояние `createSilenceTracker`):
   - `thresholdMs: number | null` — активный порог тишины в мс.
   - `hasHeardAudio: boolean` — был ли уже зафиксирован устойчивый звук (`>= 300 мс` при `RMS >= 10 ** (-48 / 20)`).
   - `audibleStreakMs: number` — накопленная подряд длительность слышимых окон до подтверждения.
   - `silentSinceMs: number | null` — метка `performance.now()` начала текущей непрерывной тишины (задаётся только после `hasHeardAudio === true` и активного порога).
   - `triggered: boolean` — сработала ли автоостановка.
5. **`DeadlineTimerState`** (внутреннее состояние таймера в `createAutoStopController`):
   - `durationSeconds: number | null` — выбранная длительность таймера.
   - `deadlineMs: number | null` — целевая метка `performance.now()` (`startedOrChangedAt + durationSeconds * 1000`).
   - `triggered: boolean` — сработал ли таймер.

## Переходы состояний

- `idle` (спойлер закрыт, `silence = null`, `timer = null`) → при открытии спойлера пользователь может задать любое сочетание пресетов.
- Начало записи (`phase: 'requesting' -> 'recording'`):
  - Инициализируются `SilenceTracker` (с текущим `silenceSeconds`) и `DeadlineTimer` (отсчёт начинается именно при входе в `'recording'`, после выбора вкладки).
- Во время `'recording'`:
  - Смена `silenceSeconds`: `setSilenceSeconds(next, now)` — если `hasHeardAudio` уже `true` и порог включён/изменён, `silentSinceMs` переустанавливается на `now`.
  - Смена `timerSeconds`: `setTimerSeconds(next, now)` — если `next !== null`, `deadlineMs = now + next * 1000`; если `null`, `deadlineMs = null`.
  - Любое первое условие (`silence` или `timer`) однократно вызывает `onTrigger(reason)` → `AudioCapture` переводит фазу в `'saving'`, помечает `stopOrigin = reason`, вызывает `recording.stop()`.
  - При `reason === 'timer'` выбор таймера сбрасывается в `null` (`Выкл`); `silenceSeconds` сохраняется в текущей открытой вкладке.
