# Модель данных: Главный экран записи и опциональная статья

## 1. Сводка обрезки краёв (`EdgeTrimSummary`, `app/src/lib/storage.ts`)
- `leadingTrimmed: number` — длительность удалённой тишины в начале (сек, `>= 0`).
- `trailingTrimmed: number` — длительность удалённой тишины в конце (сек, `>= 0`).
- `originalDuration: number` — полная длительность записи до обрезки (сек, `> 0`).
- `trimmedDuration: number` — итоговая длительность после обрезки (сек, `>= 0`).
- `allSilent?: boolean` — флаг отсутствия слышимой речи (`audibleSeconds < 0.15`), при котором обрезка не применялась.

## 2. Результат анализа краёв (`EdgeSilenceResult`, `app/src/lib/silence.ts`)
- `ranges: AudioRange[]` — 0, 1 или 2 интервала обрезки (`start === 0` для начала и/или `end === duration` для конца).
- `duration: number` — фактическая длительность аудиопотока.
- `leadingTrimmed: number`
- `trailingTrimmed: number`
- `allSilent: boolean`

## 3. Запись захвата в IndexedDB (`CaptureRecord`, ключ `'last-capture'` в базе `'text-and-voice'`)
Сохраняет обратную совместимость с `loadCapturedAudio()`:
- `audio` / `activeFile: File` — текущий активный MP3 (или WebM при сбое/отмене).
- `rawSource?: File` — исходный захваченный WebM для обратимого переключения обрезки.
- `rawMp3?: File` — закэшированный необрезанный MP3.
- `trimmedMp3?: File` — закэшированный обрезанный MP3.
- `trimEdges: boolean` — состояние галочки «Обрезать тишину в начале и в конце» (по умолчанию `true`).
- `trimSummary?: EdgeTrimSummary`
- `customName?: string` — пользовательское базовое имя скачиваемого файла.

## 4. Состояние статьи (`Reader.tsx`, `ReadingDocument`)
- `view: 'capture' | 'article'` — всегда инициализируется как `'capture'`, пока пользователь явно не нажмёт «Создать статью» (исключение: query `?publish=1`).
- `hasUserArticle: boolean` — `true` только если в IndexedDB загружена реальная пользовательская статья (`saved.document.text.trim() !== DEMO_TEXT.trim()`) либо пользователь сохранил статью в текущей сессии; `DEMO_TEXT` не отображается.
- `audioBlob?: Blob` — в редакторе и при сохранении статьи аудио опционально; при отсутствии аудио длительность оценки времени чтения рассчитывается по словам (`words.length / 2.6`).
