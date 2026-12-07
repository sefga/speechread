# План реализации: Главный экран записи звука вкладки с обрезкой краёв

**Спецификация**: [spec.md](./spec.md)  
**Дата**: 2026-12-07

## Технический контекст

- Стек: Next.js 16 (App Router, `output: 'export'`, `trailingSlash: true`), React 19, TypeScript 5.9, Node.js test runner (`--experimental-strip-types`), `mediabunny` + `@mediabunny/mp3-encoder`.
- Текущее состояние рабочей копии:
  - Уже присутствуют предзадачные незакоммиченные правки потокового MP3/журнала захвата и черновики правок этапа 1 (`silence.ts`, `mp3.ts`, `sync.ts`, `storage.ts`, `AudioCapture.tsx`, `Publish.tsx`).
  - Необходимо довести и синхронизировать реализацию с полной спецификацией (`Reader.tsx`, `reader-styles.ts`, тесты, документация) строго по этапам Spec Kit после прохождения Human Gate.

## Проверка соответствия Конституции

- **Принцип I (Статическая архитектура)**: Сохраняется `output: 'export'`, все вычисления (обрезка краёв, кодирование MP3, автоопределение заголовков) выполняются локально в браузере. ✅ PASS
- **Принцип II (Сохранность данных)**: Журнал захвата (`capture-journal`), `last-capture` (с fallback при квоте) и `editor-draft` сохраняют совместимость со старой базой `text-and-voice`. ✅ PASS
- **Принцип III (Изоляция отложенного кода)**: Модули синхронизации слов (`SynchronizationPanel.tsx`, `auto-sync.ts`, `alignment.ts`, `boundary-sync.ts`, `cloud-sync.ts`, `timing-prompts.ts`) и `publication.ts` не удаляются и не ломают существующие тесты. ✅ PASS
- **Принцип IV (Русский язык и верификация)**: Все новые тексты UI на русском, запланированы `npm test`, `npm run typecheck`, `npm run build` и браузерный прогон. ✅ PASS

## Архитектурные решения и затрагиваемые файлы

1. **FR-005, FR-006 → Анализ и обрезка тишины только по краям**
   - Файлы: `app/src/lib/silence.ts` (`detectEdgeSilences`), `app/src/lib/mp3.ts` (`mp3FileName`, коррекция pre-skip при `cuts[0].start === 0`).
   - Проверка: модульный тест в `app/tests/silence.test.ts` (проверка обрезки начала и конца при сохранении внутренней паузы >= 1.5 с, проверка полностью тихого файла и точности длительности MP3).

2. **FR-007, FR-009 → Совместимое сохранение исходника и обрезанной версии в IndexedDB**
   - Файлы: `app/src/lib/storage.ts` (`saveCaptureRecord`, `loadCaptureRecord`, `EdgeTrimSummary`, `CaptureRecord`).
   - Проверка: `npm run typecheck` и браузерный сценарий перезагрузки/переключения галочки.

3. **FR-003, FR-004, FR-007, FR-008, FR-009 → Двухшаговый экран записи и сохранения MP3**
   - Файлы: `app/src/components/AudioCapture.tsx`, `app/src/lib/reader-styles.ts`.
   - Проверка: визуальное разделение карточек 1 и 2, разнос «Остановить и сохранить» и «Отменить запись», работа галочки по умолчанию, поля имени файла, плеера и кнопки «Скачать MP3».

4. **FR-001, FR-002, FR-010, FR-013, FR-014 → Главный экран в `Reader.tsx` и скрытие синхронизации**
   - Файлы: `app/src/components/Reader.tsx`, `app/src/components/Publish.tsx`, `app/src/lib/reader-styles.ts`.
   - Проверка: на `/` открывается только экран записи (даже если в БД есть прошлая статья); `DEMO_TEXT` не отображается; кнопка «Создать статью» в шапке открывает чистый режим статьи без UI синхронизации и слежения за текстом; в редакторе можно создать статью без аудио или прикрепить последнюю запись вкладки в 1 клик.

5. **FR-011, FR-012 → Автоопределение заголовков и живая подсказка в редакторе**
   - Файлы: `app/src/lib/sync.ts` (`parseText` + `isAutoHeading`), `app/src/components/Reader.tsx`.
   - Проверка: модульные тесты в `app/tests/sync.test.ts` и живой список разделов в редакторе.

6. **Документация и регрессионная верификация**
   - Файлы: `README.md`, `app/README.md`, `app/docs/readiness.md`.
   - Проверка: `npm test`, `npm run typecheck`, `npm run build` и браузерная проверка в Playwright/Chromium на 1440px и 390px.

## Что остаётся неизменным

- `app/src/lib/alignment.ts`, `auto-sync.ts`, `boundary-sync.ts`, `cloud-sync.ts`, `timing-prompts.ts`, `SynchronizationPanel.tsx`, `publication.ts`, `capture-journal.ts`, `editor-draft.ts`, `recording.ts` и все их тесты.

## Стратегия тестирования и риски отката

- **Тестирование**: дополнить `app/tests/silence.test.ts` и `app/tests/sync.test.ts`, прогнать полный пакет `npm test`, `npm run typecheck`, `npm run build` и проверить оба режима (запись/сохранение + создание статьи без синхронизации) в живом браузере на локальном сервере сборки `out/`.
- **Риски**:
  - Если `parseText` изменит разбор существующих тестовых строк в `publication.test.ts` — уже учтено правилом `index < rawBlocks.length - 1` (одиночный абзац без точки не становится заголовком).
  - Если браузерные CSS конфликтуют между `[hidden]` на `.capture-workspace` и `display: grid` — явно задать `.capture-workspace[hidden]{display:none}` в `reader-styles.ts`.
