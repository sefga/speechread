# Модель данных: Профиль качества аудио

Изменения схем хранения в IndexedDB и OPFS не требуются. Вводятся программные константы профиля:
- `TARGET_CAPTURE_BITRATE = 320_000` (`app/src/lib/recording.ts`) — целевой битрейт захвата `MediaRecorder` (`audio/webm;codecs=opus` / `audio/webm`), бит/с.
- `TARGET_MP3_BITRATE = 256_000` (`app/src/lib/mp3.ts`) — целевой CBR-битрейт кодирования MP3 через `@mediabunny/mp3-encoder`, бит/с.
