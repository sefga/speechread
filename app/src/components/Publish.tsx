'use client';
import { useEffect, useRef, useState } from 'react';
import { createEmbedCode, createStandalonePublication, MAX_STANDALONE_HTML_AUDIO_BYTES, publicationAudioName } from '../lib/publication';
import type { ReadingDocument } from '../lib/sync';
import Icon from './Icons';
import { convertToMp3 } from '../lib/mp3';
import { downloadFile } from '../lib/download';

export default function Publish({ document, audio, exact, onImport }: {
  document: ReadingDocument; audio?: Blob; exact: boolean; onImport: () => void;
}) {
  const [address, setAddress] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const cachedMp3 = useRef<{ source: Blob; file: File } | null>(null);
  const conversion = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; conversion.current?.abort(); }; }, []);
  let code = '', addressError = '';
  if (address.trim()) {
    try { code = createEmbedCode(address); }
    catch (cause) { addressError = cause instanceof Error ? cause.message : 'Проверьте адрес страницы.'; }
  }

  async function download(kind: 'page' | 'audio'): Promise<void> {
    if (!audio || busy) return;
    if (kind === 'page' && audio.type === 'audio/mpeg' && audio.size > MAX_STANDALONE_HTML_AUDIO_BYTES) {
      setError('Аудиофайл больше 200 МБ слишком велик для встраивания в один HTML-файл. Нажмите «Скачать только аудио».');
      return;
    }
    setError(''); setBusy(true); setStatus('Подготавливаем MP3…');
    const controller = new AbortController(); conversion.current = controller;
    try {
      const mp3 = cachedMp3.current?.source === audio
        ? cachedMp3.current.file
        : await convertToMp3(audio, document.audioName || 'article-audio', {
          signal: controller.signal,
          onProgress: value => { if (mounted.current) setStatus(`Подготавливаем MP3 · ${Math.round(value * 100)}%`); },
        });
      controller.signal.throwIfAborted();
      cachedMp3.current = { source: audio, file: mp3 };
      if (kind === 'audio') {
        downloadFile(mp3, publicationAudioName(mp3.name));
        setStatus('MP3 подготовлен для скачивания.');
      } else {
        const html = await createStandalonePublication(document, exact, mp3, {
          signal: controller.signal,
          onProgress: value => { if (mounted.current) setStatus(`Встраиваем аудио в страницу · ${Math.round(value * 100)}%`); },
        });
        controller.signal.throwIfAborted();
        downloadFile(html, 'article.html');
        setStatus('Готово: один HTML-файл содержит статью и аудио.');
      }
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted) { setStatus(''); setError(cause instanceof Error ? cause.message : 'Не удалось подготовить файл.'); }
    } finally { if (mounted.current) { setBusy(false); conversion.current = null; } }
  }

  async function copyCode(): Promise<void> {
    try { await navigator.clipboard.writeText(code); setCopied(true); setError(''); }
    catch { setError('Выделите код ниже и скопируйте вручную: Ctrl+C.'); }
  }

  return <div className="publish-panel">
    <div className="publication-note"><strong>Выберите, что сохранить</strong><p>Автономная статья — один HTML-файл со встроенным звуком, текстом и оглавлением. Его можно открыть в браузере и передать читателю.</p></div>
    {audio ? <>
      <p className="small-note">Материал: «{document.title}».</p>
      <div className="publication-files"><button disabled={busy} onClick={() => void download('page')}><Icon name="book" size={18}/><span>Скачать HTML-статью<small>Один файл: текст + аудио</small></span></button><button disabled={busy} onClick={() => void download('audio')}><Icon name="volume" size={18}/><span>Скачать только аудио<small>MP3 для обычных плееров</small></span></button></div>
      <p className="small-note">HTML-файл увеличится примерно на треть от размера MP3 (встраивание в HTML поддерживается до 200 МБ MP3; отдельный MP3 скачивается без ограничений).</p>
      <details className="embed-form"><summary>Код для вставки на сайт</summary><p className="small-note">После загрузки HTML на свой сайт укажите его адрес.</p><form onSubmit={event => { event.preventDefault(); if (code) void copyCode(); }}><label htmlFor="publication-address">Адрес страницы<input id="publication-address" type="url" value={address} onChange={event => { setAddress(event.target.value); setCopied(false); }} placeholder="https://ваш-сайт.ru/article.html" aria-invalid={Boolean(addressError)} required/></label>{addressError && <p className="form-error" role="alert">{addressError}</p>}{code && <label>Код для HTML-блока<textarea aria-label="Код вставки" value={code} readOnly rows={4} onFocus={event => event.target.select()}/></label>}<button className="primary-button" type="submit" disabled={!code}>{copied ? 'Код скопирован ✓' : 'Скопировать код вставки'}</button></form></details>
    </> : <div className="publication-empty"><p>Чтобы сохранить статью со встроенным звуком, прикрепите аудиозапись в редакторе.</p><button className="text-action" onClick={onImport}>Прикрепить аудио <Icon name="arrow" size={16}/></button></div>}
    {status && <p className="publication-status" role="status">{status}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
