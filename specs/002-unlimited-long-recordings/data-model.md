# Модель данных: Потоковое хранилище и восстановление длинных записей

## 1. Метаданные потокового журнала (`CaptureMetadata`, ключ `'capture-journal'` в БД `'text-and-voice'`)

Обратно совместимы с прежними записями (`opfsSegments` и `sealedChunkCount` опциональны):
- `sessionId: string` — идентификатор активной сессии захвата.
- `chunkCount: number` — общее число принятых непустых фрагментов (`> 0`).
- `sealedChunkCount?: number` — число первых фрагментов (`0..sealedChunkCount-1`), уже сброшенных в OPFS-сегменты (по умолчанию `0`).
- `opfsSegments?: string[]` — упорядоченный список имён OPFS-файлов в директории `speechread-v1/` (каждый ~4 МБ).
- `elapsedMs: number` — длительность к моменту последнего записанного фрагмента (`> 0`).
- `size: number` — суммарный размер всех фрагментов в байтах (`> 0`, safe integer).
- `mimeType: string` — MIME-тип контейнера (`audio/webm*`).
- `name: string` — имя восстанавливаемого WebM-файла.
- `createdAt: number` — время старта сессии.

## 2. Хранение завершённой записи (`CaptureRecord` / `'last-capture'` в `'text-and-voice'`)

Логическая модель `CaptureRecord` (`app/src/lib/storage.ts`) не меняется для вызывающих компонентов:
- `activeFile: File`
- `rawSource?: File`
- `rawMp3?: File`
- `trimmedMp3?: File`
- `trimEdges: boolean`
- `trimSummary?: EdgeTrimSummary`
- `customName?: string`

Физическое представление в `'last-capture'` поддерживает два формата чтения (`loadCaptureRecord`):
1. **Новый OPFS-формат (`opfsRecord: true`)** — хранит только лёгкие строковые ключи на файлы в OPFS:
   - `activeRole: 'rawSource' | 'rawMp3' | 'trimmedMp3' | 'custom'`
   - `activeKey?: string`, `activeName: string`, `activeType: string`, `activeLastModified: number`
   - `rawSourceKey?: string`, `rawSourceName?: string`, `rawSourceLastModified?: number`
   - `rawMp3Key?: string`, `rawMp3Name?: string`, `rawMp3LastModified?: number`
   - `trimmedMp3Key?: string`, `trimmedMp3Name?: string`, `trimmedMp3LastModified?: number`
   - `trimEdges`, `trimSummary`, `customName`
2. **Резервный / legacy IndexedDB-формат** — прежняя структура с `audio`, `rawSource`, `rawMp3`, `trimmedMp3` как `Blob`.

**Результат сохранения (`SaveCaptureResult`)**:
- `fallbackOnly: boolean` — `true`, если из-за нехватки места не удалось сохранить дополнительные копии (`rawSource` / кэш) и сохранён только активный файл.

## 3. Состояние подготовки MP3 в `AudioCapture`

- Вторичное действие **«Подготовить MP3»** доступно в карточке 2 всякий раз, когда:
  - `capture !== null`,
  - запись/конвертация не активна (`!active && !switching`),
  - активный файл является WebM (`capture.activeFile.type !== 'audio/mpeg'`).
- Чекбокс «Обрезать тишину в начале и в конце» остаётся активным даже для `unfinished`-записи; переключение галочки при отсутствии готового MP3 обновляет `trimEdges` и сохраняет настройку (для завершённых записей в `last-capture`), не запуская автоконвертацию до нажатия «Подготовить MP3».

## 4. Защита публикации автономного HTML (`publication.ts`)

- Константа `MAX_STANDALONE_HTML_AUDIO_BYTES = 200_000_000` (200 МБ).
- Превышение порога отклоняет только встраивание `base64` в единый HTML-файл, не ограничивая кнопку «Скачать только аудио».
