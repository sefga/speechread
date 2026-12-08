# IMPLEMENTATION GATE: Профиль качества Opus 320 кбит/с → MP3 256 кбит/с

**Статус**: `DONE` (реализовано и проверено: 127/127 тестов, `typecheck`, `next build`, Chromium E2E)  
**Спецификация**: [spec.md](./spec.md) | **План**: [plan.md](./plan.md) | **Задачи**: [tasks.md](./tasks.md)

## 1. Краткая суть и требования (`FR-001`–`FR-006`)

- **FR-001**: Захват `MediaRecorder` в `app/src/lib/recording.ts` переводится на `TARGET_CAPTURE_BITRATE = 320_000` (`Opus 320 кбит/с`).
- **FR-002 — FR-004**: Кодирование и обрезка в `app/src/lib/mp3.ts` переводятся на единую константу `TARGET_MP3_BITRATE = 256_000` (`MP3 256 кбит/с`), сохраняются исходная частота дискретизации, каналы и пропуск повторного сжатия для готового MP3.
- **FR-005 — FR-006**: Интерфейс не усложняется новыми контролами; обновляется документация (`app/README.md`, `app/docs/readiness.md`).

## 2. Отчёт `speckit-analyze`

- **Покрытие требований задачами**: 6/6 `FR` (`100%`) и 4/4 `SC` (`100%`) покрыты задачами `T001`–`T007`.
- **Нарушения Конституции**: 0.
- **Критичные противоречия**: 0.
- **Чеклист качества**: `checklists/requirements.md` пройден (`[x]`); ревьюерский чеклист `checklists/audio-quality.md` содержит 4 непроставленных пункта `[ ]`.

## 3. Scope Lock (разрешённые к изменению файлы)

- `app/src/lib/recording.ts`
- `app/src/lib/mp3.ts`
- `app/tests/recording.test.ts`
- `app/tests/mp3.test.ts`
- `app/README.md`
- `app/docs/readiness.md`

## 4. План верификации

- `cd app && npm test`
- `cd app && npm run typecheck`
- `cd app && npm run build`
- Проверка реального `MediaRecorder(..., { audioBitsPerSecond: 320_000 })` и подготовки MP3 в собранном `app/out/` в Chromium.
