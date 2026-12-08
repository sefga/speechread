# Техническое исследование (Phase 0): Профиль качества Opus 320k → MP3 256k

## 1. Проверка параметров `MediaRecorder` и `@mediabunny/mp3-encoder`

- **Факты из кода**:
  - `app/src/lib/recording.ts` (строка 32): сейчас передаёт `audioBitsPerSecond: 128_000` в `new MediaRecorder(new MediaStream(audioTracks), { mimeType, audioBitsPerSecond })`.
  - `app/src/lib/mp3.ts` (строки 82 и 124): сейчас в обоих вызовах `Conversion.init` передаётся дублирующаяся настройка `quality: new media.Quality({ bitrate: 128_000 })`.
  - `app/node_modules/@mediabunny/mp3-encoder/src/lame-bridge.c` (строки 13–25): передаёт `sample_rate` входного трека в `lame_set_in_samplerate` / `lame_set_out_samplerate`, а `bitrate / 1000` в `lame_set_brate` (`VBR` выключен: `lame_set_bWriteVbrTag(gfp, 0)`).
  - `app/node_modules/mediabunny/dist/modules/src/encode.js` (строки 413–419): для `mp3` поддерживаются стандартные битрейты, включая `256_000` (`256 кбит/с`).
- **Решение**:
  - В `recording.ts` определить `export const TARGET_CAPTURE_BITRATE = 320_000;` и передавать его в `MediaRecorder`.
  - В `mp3.ts` определить `export const TARGET_MP3_BITRATE = 256_000;` и использовать единую константу в `convertToMp3` и `removeSilenceToMp3`.
- **Обоснование**: Устраняет дублирование магического числа, сохраняет исходную частоту дискретизации и число каналов, повышает прозрачность промежуточного Opus и качество итогового MP3 при 1 проходе конвертации.
- **Альтернативы (отвергнуты в `/grill-me`)**: Захват сырого PCM (~690 МБ/ч), отказ от MP3 в пользу WebM/Opus, вывод UI-переключателей битрейта.
