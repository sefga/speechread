# План реализации: Снятие практических ограничений для многочасовых записей

**Спецификация**: [spec.md](./spec.md) | **Исследование**: [research.md](./research.md)  
**Дата**: 2026-12-07

## Технический контекст

- **Стек**: Next.js 16 (`output: 'export'`, `trailingSlash: true`, `basePath`), React 19, TypeScript 5.9, Node.js test runner (`--experimental-strip-types`), `mediabunny` 1.65.2 + `@mediabunny/mp3-encoder` 1.65.2.
- **Контекст**: В коммите `502d9c1` удалена константа `MAX_RECORDING_BYTES` (`150 МБ`), добавлен потоковый `withWebmDuration` и батчевое чтение `capture-journal`. Настоящий план закрывает оставшиеся потолки оперативной памяти, транзакций/монолитных объектов IndexedDB, двойного декодирования длинного аудио при обрезке краёв, отсутствия ручной конвертации восстановленного WebM в MP3, таймаута `12 с` в редакторе статьи и защиты `base64`-публикации.

## Проверка соответствия Конституции

- **Принцип I (Статическая архитектура)**: Сохраняется `output: 'export'`; OPFS, `mediabunny`, Web Audio и `base64`-защита работают полностью на клиенте. ✅ PASS
- **Принцип II (Сохранность данных и совместимость)**: База IndexedDB `text-and-voice` и ключи `current`, `last-capture`, `capture-journal`, `editor-draft` сохраняют совместимость со старыми записями; ошибки квоты откатываются без потери активного аудио. ✅ PASS
- **Принцип III (Изоляция отложенных модулей)**: `alignment.ts`, `auto-sync.ts`, `boundary-sync.ts`, `cloud-sync.ts`, `timing-prompts.ts`, `SynchronizationPanel.tsx` не затрагиваются; `publication.ts` сохраняет все существующие контракты и тесты. ✅ PASS
- **Принцип IV (Русскоязычный интерфейс и обязательная верификация)**: Все новые тексты и ошибки UI на русском языке; запланированы `npm test`, `npm run typecheck`, `npm run build` и браузерная проверка. ✅ PASS

## Архитектурные решения и затрагиваемые файлы

1. **FR-001, FR-002, FR-003 → Потоковый слой OPFS и журнал без накопления в RAM**
   - **Новые / изменяемые файлы**: `app/src/lib/opfs.ts` (новый), `app/src/lib/capture-journal.ts`, `app/src/lib/recording.ts`.
   - **Поток данных**: `MediaRecorder` чанки → `capture-journal` (хвост < 4 МБ в IDB + сегменты по 4 МБ в OPFS; без OPFS — прежний IDB-путь) → `recording.ts` удерживает только `inFlightChunks` и при сбое записи переключается в `fallbackChunks` с объединением префикса на диске → `withWebmDuration` патчит только первые 64 КБ.
   - **Верификация**: `app/tests/capture-journal.test.ts` (проверка OPFS-сегментов, краш-восстановления и совместимости IDB-режима), `app/tests/recording-journal.test.ts` (проверка `assembleRaw` без RAM-накопления и сохранения при ошибке записи).

2. **FR-004 → Оптимизация `detectEdgeSilences` без декода середины**
   - **Файлы**: `app/src/lib/silence.ts`.
   - **Контроль потока**: Чтение начала до уверенного звука (`>= 0.15 с`) → для записей `> 25 с` поиск последнего звука с хвоста расширяющимися окнами (`sink.samples(windowStart, windowEnd)`) с переиспользованием `Float32Array` буферов.
   - **Верификация**: `app/tests/silence.test.ts` (существующие тесты + тест длинной записи с тишиной на краях и контролем, что середина не декодируется повторно при наличии `estimatedDuration > 25 с`, а внутренние паузы сохраняются).

3. **FR-005 → Потоковый вывод MP3 в OPFS**
   - **Файлы**: `app/src/lib/mp3.ts`.
   - **Изменения**: `createMp3Target` использует `createOpfsFileWriter('mp3')` (запись чанков `position` прямо в `FileSystemWritableFileStream`, включая финальный заголовок в `0`) с автоматическим откатом к `Blob[]` в среде без OPFS.
   - **Верификация**: `app/tests/mp3.test.ts` (проверка сборки MP3 через мок OPFS `FileSystemWritableFileStream` с записью по `position = 0` и очисткой при отмене + существующие тесты).

4. **FR-006 → Раздельное хранение файлов `CaptureRecord` и каскад при нехватке места**
   - **Файлы**: `app/src/lib/storage.ts`.
   - **Изменения**: `saveCaptureRecord` хранит бинарные файлы по отдельным OPFS-слотам без дублирования активного файла и без повторного копирования уже лежащих в OPFS файлов (`WeakMap`), удаляет устаревшие OPFS-файлы, откатывается до единственного `activeFile` при ошибке квоты и возвращает `{ fallbackOnly?: boolean }`; `loadCaptureRecord` читает и OPFS-ссылки, и старые IDB-записи.
   - **Верификация**: `app/tests/storage.test.ts` (новый тест на OPFS-сохранение/чтение, удаление старых файлов, обратную совместимость старого формата IDB и каскадный откат при `QuotaExceededError`).

5. **FR-007, FR-008, FR-009 → Кнопка «Подготовить MP3» и отображение часов в UI**
   - **Файлы**: `app/src/components/AudioCapture.tsx`, `app/src/lib/sync.ts` (только добавление/экспорт `formatDuration` без изменения `formatTime`), `app/src/lib/reader-styles.ts` (при необходимости выравнивание группы кнопок в шаге 2).
   - **Управление состоянием**: Выделить общую функцию `prepareMp3FromSource(source, ...)`; пока активный файл — WebM (`unfinished` или отменённая конвертация), чекбокс обрезки доступен для настройки без автозапуска, а рядом с кнопкой скачивания WebM отображается кнопка **«Подготовить MP3»**; после успешного MP3 временный журнал очищается, и запись переходит в завершённое состояние. Длительности `>= 3600 с` в таймере, сводке обрезки и плеере статьи форматируются как `Ч:ММ:СС`.
   - **Верификация**: TypeScript (`npm run typecheck`), тесты `sync.test.ts` и браузерная проверка в Playwright / `agent-browser` (восстановленная/отменённая WebM-запись с кнопкой «Подготовить MP3», переключение галочки, отсутствие автоконвертации на загрузке).

6. **FR-010, FR-011, FR-012 → Таймаут в статье, порог `base64`-HTML и документация**
   - **Файлы**: `app/src/components/Reader.tsx`, `app/src/lib/publication.ts`, `app/src/components/Publish.tsx`, `app/docs/readiness.md`, `app/docs/editor-recovery.md`.
   - **Изменения**:
     - В `Reader.tsx` убрать фиксированный таймаут `12000` мс на `onloadedmetadata` при загрузке аудио в редакторе статьи, добавив безопасный abort/cleanup при закрытии модалки.
     - В `publication.ts` (`MAX_STANDALONE_HTML_AUDIO_BYTES = 200_000_000`) и `Publish.tsx` блокировать `base64`-встраивание MP3 > 200 МБ понятным сообщением с предложением скачать отдельный MP3.
     - В `app/docs/readiness.md` и `app/docs/editor-recovery.md` убрать упоминание предела `150 МБ` и хранения целиком в RAM, актуализировать описание потокового OPFS/IndexedDB.
   - **Верификация**: `app/tests/publication.test.ts` (тест отклонения MP3 > 200 МБ для standalone HTML), `npm test`, `npm run typecheck`, `npm run build` и браузерный прогон.

## Что остаётся неизменным

- `app/src/lib/alignment.ts`, `auto-sync.ts`, `boundary-sync.ts`, `cloud-sync.ts`, `timing-prompts.ts`, `SynchronizationPanel.tsx`, `import-files.ts`, `editor-draft.ts`, `webm-duration.ts`, `parseText` и `formatTime` в `sync.ts`, `140` символов ограничения имени файла и лимиты текста `2 МБ` / `30 000` слов.

## Стратегия тестирования и риски отката

- **Тестирование**: Расширить `capture-journal.test.ts`, `recording-journal.test.ts`, `silence.test.ts`, `mp3.test.ts`, `publication.test.ts` и добавить `storage.test.ts`, затем прогнать `npm test`, `npm run typecheck`, `npm run build` и проверить собранное приложение в живом браузере (включая сценарии длинного/восстановленного WebM, кнопки «Подготовить MP3» и вёрстку 1440px / 390px).
- **Риски и смягчение**:
  - Если в конкретной среде пользователя OPFS недоступен (например, сторонний iframe или нестандартная политика браузера) — каждый модуль мгновенно и прозрачно откатывается на существующий IndexedDB/Blob путь.
  - Для `detectEdgeSilences` на контейнерах без `estimatedDuration` или длительностью `<= 25 с` сохраняется линейный проход, что гарантирует отсутствие регрессий на коротких или нестандартных файлах.
