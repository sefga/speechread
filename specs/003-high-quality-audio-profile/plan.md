# План реализации: Высококачественный профиль Opus 320k → MP3 256k

**Спецификация**: [spec.md](./spec.md) | **Исследование**: [research.md](./research.md)  
**Дата**: 2026-12-08

## Технический контекст

- **Стек**: Next.js 16 (`output: 'export'`), React 19, TypeScript 5.9, Node.js test runner (`--experimental-strip-types`), `mediabunny` 1.65.2 + `@mediabunny/mp3-encoder` 1.65.2.
- **Связанные изменения**: Минимально достаточное обновление параметров кодирования и тестов поверх потоковой OPFS-архитектуры (`002`).

## Проверка соответствия Конституции

- **Принцип I**: Статический экспорт и локальное кодирование сохраняются. ✅ PASS
- **Принцип II**: Формат хранилища `text-and-voice` / OPFS не меняется. ✅ PASS
- **Принцип III**: Отложенные модули синхронизации и `publication.ts` не затрагиваются. ✅ PASS
- **Принцип IV**: Документация на русском языке, запланированы `npm test`, `npm run typecheck`, `npm run build` и браузерная проверка в Chromium. ✅ PASS

## Архитектурные решения и затрагиваемые файлы

1. **FR-001, FR-004 → Захват вкладки на `320 кбит/с` (`Opus`)**
   - **Файл**: `app/src/lib/recording.ts` (`TARGET_CAPTURE_BITRATE = 320_000`).
   - **Проверка**: Новый тест в `app/tests/recording.test.ts`, проверяющий параметры конструктора `MediaRecorder`, + проверка в живом Chromium.

2. **FR-002, FR-003, FR-004 → Кодирование и обрезка в `MP3` на `256 кбит/с`**
   - **Файл**: `app/src/lib/mp3.ts` (`TARGET_MP3_BITRATE = 256_000` в `convertToMp3` и `removeSilenceToMp3`).
   - **Проверка**: Новые проверки в `app/tests/mp3.test.ts` (расчёт битрейта итогового MP3 ~`256 кбит/с` для `convertToMp3` и `removeSilenceToMp3`, сохранение исходной частоты дискретизации).

3. **FR-005, FR-006 → Отсутствие лишних элементов UI и обновление документации**
   - **Файлы**: `app/README.md`, `app/docs/readiness.md`.
   - **Проверка**: Ручная сверка текста и прогон `npm test`, `npm run typecheck`, `npm run build`, плюс проверка в Chromium (`agent-browser`).

## Что остаётся неизменным

- Все UI-компоненты (`AudioCapture.tsx`, `Reader.tsx`, `Publish.tsx`), `opfs.ts`, `capture-journal.ts`, `storage.ts`, `silence.ts`, `sync.ts`, `publication.ts` и отложенные модули синхронизации.
