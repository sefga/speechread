# Контракты модулей: Профиль качества аудио

- `app/src/lib/recording.ts`:
  - Экспортирует `TARGET_CAPTURE_BITRATE = 320_000`.
  - Передаёт `{ mimeType, audioBitsPerSecond: TARGET_CAPTURE_BITRATE }` в `MediaRecorder`.
- `app/src/lib/mp3.ts`:
  - Экспортирует `TARGET_MP3_BITRATE = 256_000`.
  - Использует `new media.Quality({ bitrate: TARGET_MP3_BITRATE })` в `convertToMp3` и `removeSilenceToMp3`.
  - При `await input.getFormat() === media.MP3` возвращает файл без перекодирования.
