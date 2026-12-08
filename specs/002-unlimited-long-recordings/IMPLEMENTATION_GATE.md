# IMPLEMENTATION GATE: Снятие практических ограничений для многочасовых записей

**Статус**: `DONE` (реализация, converge и верификация завершены)  
**Спецификация**: [spec.md](./spec.md) | **План**: [plan.md](./plan.md) | **Задачи**: [tasks.md](./tasks.md)

## 1. Краткая суть задачи и требования (`FR-001`–`FR-012`)

- **FR-001 — FR-003 (Потоковая запись и журнал)**: Захват и журналирование фрагментов работают потоково через OPFS (`4 МБ` сегменты + микро-хвост в IndexedDB, с резервом в чистый IndexedDB), без удержания полного растущего `Blob[]` в RAM вкладки, с патчем длительности 64 КБ заголовка WebM и немедленным предупреждением при нехватке места.
- **FR-004 — FR-005 (Быстрая обрезка краёв и потоковый MP3)**: `detectEdgeSilences` сканирует только начало до уверенной речи и хвост расширяющимися окнами с конца (без декода многочасовой середины); `mp3.ts` пишет выходные блоки прямо в OPFS `FileSystemWritableFileStream` (с резервом `Blob[]` в тестах).
- **FR-006 — FR-009 (Раздельное хранение, кнопка «Подготовить MP3» и часы)**: `saveCaptureRecord` хранит файлы раздельно в OPFS без дублирования `activeFile`, очищает старые файлы и откатывается на `activeFile` при квоте; в `AudioCapture.tsx` для любого активного WebM (после сбоя или отмены MP3) доступна кнопка **«Подготовить MP3»** и разблокированная галочка обрезки (без автостарта при загрузке); длительности `>= 1 ч` выводятся как `Ч:ММ:СС`.
- **FR-010 — FR-012 (Смежные границы и документация)**: Снят таймаут `12 с` чтения метаданных аудио в `Reader.tsx`, добавлена защита `base64`-встраивания > `200 МБ` в `publication.ts`/`Publish.tsx` (без ограничения на скачивание отдельного MP3), обновлены `app/docs/readiness.md`, `app/docs/editor-recovery.md` и `app/README.md`.

## 2. Отчёт `speckit-analyze` (согласованность артефактов)

- **Покрытие требований задачами**: 12/12 `FR` (`100%`) и 6/6 `SC` (`100%`) покрыты задачами `T001`–`T020`; несопоставленных задач нет.
- **Нарушения Конституции (`.specify/memory/constitution.md`)**: 0 (сохраняются `output: 'export'`, БД `text-and-voice` и ключи совместимости, отложенные модули синхронизации не затронуты, русский язык и полный набор проверок).
- **Критичные противоречия**: 0.
- **Статус чеклиста требований**: Создан `checklists/long-recording-quality.md` (8 пунктов качества требований `CHK001`–`CHK008` в статусе `[ ]` для ревью).

## 3. Scope Lock (разрешённые к изменению файлы)

- `app/src/lib/opfs.ts` *(новый)*
- `app/src/lib/capture-journal.ts`
- `app/src/lib/recording.ts`
- `app/src/lib/silence.ts`
- `app/src/lib/mp3.ts`
- `app/src/lib/storage.ts`
- `app/src/lib/sync.ts`
- `app/src/lib/publication.ts`
- `app/src/lib/reader-styles.ts`
- `app/src/components/AudioCapture.tsx`
- `app/src/components/Reader.tsx`
- `app/src/components/Publish.tsx`
- `app/tests/capture-journal.test.ts`
- `app/tests/recording-journal.test.ts`
- `app/tests/silence.test.ts`
- `app/tests/mp3.test.ts`
- `app/tests/storage.test.ts` *(новый)*
- `app/tests/publication.test.ts`
- `app/tests/sync.test.ts`
- `app/docs/readiness.md`
- `app/docs/editor-recovery.md`
- `app/README.md`

## 4. Задачи к выполнению (`T001`–`T020`)

- `T001` (Setup): `app/src/lib/opfs.ts`.
- `T002`–`T007` (Foundational): потоковый `capture-journal.ts`, `recording.ts` (`assembleRaw`), оптимизация `detectEdgeSilences` в `silence.ts`, потоковый вывод `mp3.ts`, раздельное OPFS-хранение в `storage.ts`, `formatDuration` в `sync.ts`.
- `T008`–`T012` (Tests US1/US2): расширение `capture-journal.test.ts`, `recording-journal.test.ts`, `silence.test.ts`, `mp3.test.ts` + новый `storage.test.ts`.
- `T013`–`T014` (UI US3): `AudioCapture.tsx` (кнопка «Подготовить MP3», чекбокс без автозапуска, `fallbackOnly` предупреждение, `formatDuration`) + `reader-styles.ts`.
- `T015`–`T018` (US4 & Docs): `Reader.tsx` (без 12 с таймаута), `publication.ts` / `Publish.tsx` (порог 200 МБ для `base64`), тесты в `sync.test.ts` и `publication.test.ts`, документация.
- `T019`–`T020` (Verify): `npm test`, `npm run typecheck`, `npm run build` и браузерная проверка `app/out/` (1440px и 390px).

## 5. План верификации

- `cd app && npm test`
- `cd app && npm run typecheck`
- `cd app && npm run build`
- Живая проверка собранного `app/out/` в браузере (1440px и 390px): сценарий восстановленного WebM без автозапуска, кнопка «Подготовить MP3», отсутствие ошибок консоли и горизонтального скролла.
