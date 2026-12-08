# Задачи реализации: Высококачественный профиль Opus 320k → MP3 256k

**Спецификация**: [spec.md](./spec.md) | **План**: [plan.md](./plan.md)  
**Дата**: 2026-12-08

## Phase 1: Foundational & US1 (Обновление профиля битрейтов)

- [X] T001 [P] [US1] Задать `TARGET_CAPTURE_BITRATE = 320_000` и передать его в `MediaRecorder` в `app/src/lib/recording.ts` (`FR-001`, `FR-004`)
- [X] T002 [P] [US1] Вынести `TARGET_MP3_BITRATE = 256_000` и применить в `convertToMp3` и `removeSilenceToMp3` (без изменения пропуска готового MP3) в `app/src/lib/mp3.ts` (`FR-002`, `FR-003`, `FR-004`)

## Phase 2: US1 & US2 (Тесты профиля качества)

- [X] T003 [P] [US1] Добавить тест проверки `audioBitsPerSecond: 320_000` и сохранения `TARGET_CAPTURE_BITRATE` в `app/tests/recording.test.ts` (`SC-001`)
- [X] T004 [P] [US1] Добавить тест проверки целевого битрейта ~`256 кбит/с` и сохранения частоты дискретизации для `convertToMp3` и `removeSilenceToMp3` в `app/tests/mp3.test.ts` (`SC-002`)

## Phase 3: US2 & Polish (Документация и верификация)

- [X] T005 [P] [US2] Обновить описание битрейта (`Opus 320 кбит/с → MP3 256 кбит/с`) в `app/README.md` и `app/docs/readiness.md` (`FR-006`)
- [X] T006 Выполнить `npm test`, `npm run typecheck` и `npm run build` в `app/` (`SC-004`)
- [X] T007 Выполнить живую проверку `app/out/` в Chromium: поддержка `MediaRecorder` на `320_000` бит/с, подготовка MP3 на `256_000` бит/с и отсутствие лишних контролов в UI (`FR-005`, `SC-003`)
