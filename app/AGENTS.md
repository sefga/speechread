<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Правила проекта speechread

- **Архитектура**: клиентское веб-приложение на Next.js 16 (`output: 'export'`, `trailingSlash: true`). Серверного бэкенда, базы данных и облачной авторизации нет.
- **Точка входа**: читалка (`src/components/Reader.tsx`) открывается сразу на главной странице `/` (а также доступна по `/reader/`).
- **Хранение данных**: текущий материал, черновик редактора и журнал аудиозахвата хранятся локально в IndexedDB (`text-and-voice`), позиция и закладка — в `localStorage`.
- **Единые стили**: оформление приложения и экспортируемого `article.html` задаётся в `src/lib/reader-styles.ts` (`APP_STYLES`).
- **Ключевые модули**:
  - `src/lib/sync.ts` — разбор Markdown-текста, валидация и оценка таймкодов слов.
  - `src/lib/auto-sync.ts`, `src/lib/alignment.ts`, `src/lib/boundary-sync.ts`, `src/lib/cloud-sync.ts`, `src/lib/timing-prompts.ts` — синхронизация текста и аудио (локальный Whisper, OpenAI/Gemini API, промпты и JSON).
  - `src/lib/recording.ts`, `src/lib/capture-journal.ts`, `src/lib/mp3.ts`, `src/lib/silence.ts` — захват аудио вкладки браузера, журналирование фрагментов, кодирование в MP3 и обработка длинных пауз.
  - `src/lib/editor-draft.ts`, `src/lib/publication.ts` — автосохранение черновиков и экспорт автономного `article.html` со встроенным MP3.
- **Обязательная проверка перед завершением изменений** (из директории `app/`):
  - `npm test` (модульные тесты Node.js `tests/*.test.ts`)
  - `npm run typecheck` (`tsc --noEmit`)
  - `npm run build` (проверка статического экспорта в `out/`)
