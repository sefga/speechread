# Контракты интерфейсов и хранилища: Многочасовые записи

## 1. Контракт `recordAudioStream` и `CaptureJournal`

- `recordAudioStream(stream, onTime, onChunk?, options?)`:
  - `options.assembleRaw?: () => Promise<Blob | undefined>` — опциональный сборщик сохранённых на диске фрагментов.
  - Инвариант: При отказе `onChunk` в середине записи уже сохранённые на диске фрагменты и последующие фрагменты из `fallbackChunks` объединяются без потерь и без пробелов; при отсутствии `options.assembleRaw` поведение идентично прежней версии.
- `CaptureJournal`:
  - Добавляется `assembleRaw?: () => Promise<Blob | undefined>` — возвращает потоковый `Blob` без загрузки содержимого фрагментов в RAM (в OPFS-режиме из `opfsSegments` + хвоста IDB).

## 2. Контракт `detectEdgeSilences` (`app/src/lib/silence.ts`)

- Сигнатура и тип результата `(source: Blob, options?: SilenceOptions) => Promise<EdgeSilenceResult>` остаются полностью совместимыми.
- Инварианты:
  - Сохраняются все пороги: `EDGE_SILENCE_RMS = 10 ** (-48 / 20)`, `EDGE_TRIM_PAD_SECONDS = 0.08`, `MIN_EDGE_TRIM_SECONDS = 0.2`, `audibleSeconds < 0.15 -> allSilent`.
  - Внутренние паузы речи не затрагиваются.
  - При `duration > 25 с` и раннем подтверждении речи на старте середина аудиофайла между `firstAudible` и хвостовым окном не декодируется.

## 3. Контракт `saveCaptureRecord` (`app/src/lib/storage.ts`)

- `saveCaptureRecord(record: CaptureRecord): Promise<{ fallbackOnly: boolean }>`
- Инварианты:
  - Никогда не дублирует в хранилище `activeFile`, если он совпадает по ссылке с `rawSource`, `rawMp3` или `trimmedMp3`.
  - При переполнении квоты на полном наборе удаляет лишние резервные копии и пытается сохранить хотя бы `activeFile`, возвращая `{ fallbackOnly: true }`.
  - Удаляет старые неиспользуемые OPFS-файлы предыдущего `last-capture`.

## 4. Контракт UI восстановления MP3 и смежных границ

- **Блок сохранения (`AudioCapture.tsx`)**:
  - Когда активный файл имеет тип `audio/webm*` (после сбоя/перезагрузки `unfinished` или отмены MP3), отображаются: кнопка скачивания WebM, кнопка **«Подготовить MP3»**, разблокированный чекбокс «Обрезать тишину в начале и в конце» и поле «Название файла».
  - Нажатие **«Подготовить MP3»** запускает обрезку/кодирование MP3, обновляет `capture`, очищает `capture-journal` при наличии `recoveryId` и скачивает готовый MP3.
- **Редактор статьи (`Reader.tsx`)**:
  - При выборе аудиофайла метаданные ожидаются без фиксированного таймаута `12000` мс; закрытие диалога или смена файла корректно освобождают `<audio>` и отменяют ожидание.
- **Публикация (`Publish.tsx` / `publication.ts`)**:
  - `createStandalonePublication` при `audio.size > 200_000_000` бросает `Error` с указанием скачать отдельный MP3; «Скачать только аудио» работает без ограничений размера.
