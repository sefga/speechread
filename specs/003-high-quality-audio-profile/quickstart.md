# Руководство по проверке (Quickstart): Профиль качества 320k → 256k

```powershell
Set-Location .\app
npm test
npm run typecheck
npm run build
```

1. **Модульные тесты (`recording.test.ts`, `mp3.test.ts`)**:
   - Проверка передачи `audioBitsPerSecond: 320_000` в `MediaRecorder`.
   - Проверка `convertToMp3` и `removeSilenceToMp3` на выходе с битрейтом ~`256 кбит/с` и сохранением частоты дискретизации.
2. **Браузерная проверка (`app/out/` в Chromium)**:
   - Проверить создание реального `MediaRecorder` с `{ mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 320_000 }`, последующую конвертацию через «Подготовить MP3» и отсутствие новых элементов выбора битрейта в интерфейсе.
