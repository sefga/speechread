'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icons';
import Modal from './Modal';
import Publish from './Publish';
import AudioCapture from './AudioCapture';
import { DEMO_TEXT, estimateCues, formatDuration, parseText, type ReadingDocument } from '../lib/sync';
import { loadReading, saveReading, type SavedReading } from '../lib/storage';
import { parseMaterialFiles } from '../lib/import-files';
import { cacheEditorDraft, clearEditorDraft, loadEditorDraft, saveEditorDraft, type EditorDraft } from '../lib/editor-draft';

const emptyDocument: ReadingDocument = { title: '', text: '', cues: [], duration: 1, position: 0 };

function isUserReading(saved?: SavedReading): saved is SavedReading {
  return Boolean(saved && saved.document.text.trim() && saved.document.text.trim() !== DEMO_TEXT.trim());
}

export default function Reader() {
  const [view, setView] = useState<'capture' | 'article'>('capture');
  const [hasUserArticle, setHasUserArticle] = useState(false);
  const [document, setDocument] = useState<ReadingDocument>(emptyDocument);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [fontSize, setFontSize] = useState(22);
  const [exact, setExact] = useState(false);
  const [ready, setReady] = useState(false);
  const [canSave, setCanSave] = useState(false);
  const [readingSaved, setReadingSaved] = useState(false);
  const [audioUrl, setAudioUrl] = useState('');
  const [audioBlob, setAudioBlob] = useState<Blob>();
  const [capturedFile, setCapturedFile] = useState<File>();
  const [dialog, setDialog] = useState<'import' | 'settings' | 'publish' | ''>('');
  const [draftText, setDraftText] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftAudio, setDraftAudio] = useState<File>();
  const [draftClearedAudio, setDraftClearedAudio] = useState(false);
  const [draftId, setDraftId] = useState('');
  const [draftUsesCurrentAudio, setDraftUsesCurrentAudio] = useState(false);
  const [draftAudioIdentity, setDraftAudioIdentity] = useState<string>();
  const [draftReady, setDraftReady] = useState(false);
  const [draftDirty, setDraftDirty] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [readingText, setReadingText] = useState(false);
  const [playerCollapsed, setPlayerCollapsed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [bookmark, setBookmark] = useState<number | null>(null);
  const [readPercent, setReadPercent] = useState(0);
  const [section, setSection] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const article = useRef<HTMLElement>(null);
  const positionRef = useRef(0);
  const restorePosition = useRef(0);
  const textImportGeneration = useRef(0);
  const draftInitialized = useRef(false);
  const draftTimestamp = useRef(0);
  const latestDraft = useRef<EditorDraft | null>(null);
  const draftMedia = useRef<{ id: string; audio?: File; timing?: File } | undefined>(undefined);
  const pendingDraftMedia = useRef<{ id: string; audio?: File; timing?: File; promise: Promise<void> } | undefined>(undefined);
  const draftSaveGeneration = useRef(0);
  const readingSaveGeneration = useRef(0);
  const latestReading = useRef<SavedReading | null>(null);
  const currentAudioIdentity = audioBlob ? `${document.audioName ?? ''}|${audioBlob.size}|${document.duration}` : '';
  const useCurrentArticle = draftUsesCurrentAudio && hasUserArticle;
  const editorAudio = draftClearedAudio ? undefined : draftAudio ?? (useCurrentArticle && draftAudioIdentity === currentAudioIdentity ? audioBlob : undefined);
  const editorAudioName = draftClearedAudio ? undefined : draftAudio?.name ?? (useCurrentArticle && draftAudioIdentity === currentAudioIdentity && audioBlob ? document.audioName : undefined);
  const editorDraft = useMemo<EditorDraft>(() => {
    draftTimestamp.current = Math.max(Date.now(), draftTimestamp.current + 1);
    return { id: draftId, title: draftTitle, text: draftText, autoSync: false, usesCurrentAudio: draftUsesCurrentAudio, audioIdentity: draftAudioIdentity, audioName: editorAudioName, updatedAt: draftTimestamp.current };
  }, [draftId, draftTitle, draftText, draftUsesCurrentAudio, draftAudioIdentity, editorAudioName]);
  latestDraft.current = draftDirty && draftId ? editorDraft : null;

  const { blocks, words } = useMemo(() => parseText(document.text), [document.text]);
  const headings = blocks.map((block, index) => ({ block, index })).filter(({ block }) => block.kind === 'heading');
  const previewHeadings = useMemo(() => parseText(draftText).blocks.filter(block => block.kind === 'heading'), [draftText]);
  const audioPercent = document.duration ? Math.min(100, Math.round(position / document.duration * 100)) : 0;

  const handleCaptureUpdate = useCallback((file: File | undefined) => {
    setCapturedFile(file);
  }, []);

  function setReading(value: SavedReading): void {
    latestReading.current = value;
    setDocument(value.document);
    setAudioBlob(value.audio);
    setExact(value.exact);
  }

  useEffect(() => {
    if (window.innerWidth <= 760) setFontSize(17);
    if (new URLSearchParams(window.location.search).get('publish') === '1') {
      setView('article');
      setDialog('publish');
    }
    let cancelled = false;
    loadReading().then(saved => {
      if (cancelled) return;
      if (!isUserReading(saved)) {
        setHasUserArticle(false);
        latestReading.current = null;
        setCanSave(true);
        return;
      }
      setHasUserArticle(true);
      setReading(saved);
      let current = saved.document.position;
      let mark: string | null = null;
      try {
        const savedPosition = localStorage.getItem('reader-position');
        if (savedPosition !== null) current = Number(savedPosition);
        mark = localStorage.getItem('reader-bookmark');
      } catch { setNotice('Позиция и закладка не сохраняются: localStorage недоступен.'); }
      const restored = Math.min(saved.document.duration, Math.max(0, Number.isFinite(current) ? current : saved.document.position));
      restorePosition.current = restored;
      setPosition(restored);
      if (mark !== null && Number.isFinite(Number(mark))) setBookmark(Number(mark));
      setCanSave(true);
    }).catch(() => {
      if (!cancelled) setNotice('Хранилище недоступно. Запись и чтение работают, но данные не сохранятся.');
    }).finally(() => {
      if (!cancelled) setReady(true);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadEditorDraft().then(saved => {
      if (cancelled) return;
      if (saved && saved.draft.text.trim() !== DEMO_TEXT.trim()) {
        const value = saved.draft;
        draftTimestamp.current = Math.max(draftTimestamp.current, value.updatedAt);
        draftInitialized.current = true;
        draftMedia.current = { id: value.id, audio: saved.audio, timing: saved.timing };
        setDraftId(value.id); setDraftTitle(value.title); setDraftText(value.text);
        setDraftUsesCurrentAudio(value.usesCurrentAudio); setDraftAudioIdentity(value.audioIdentity);
        setDraftAudio(saved.audio); setDraftClearedAudio(false); setDraftDirty(true); setDraftSaved(true);
      }
    }).catch(() => { if (!cancelled) setNotice('Не удалось восстановить черновик статьи.'); })
      .finally(() => { if (!cancelled) setDraftReady(true); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!draftReady || !draftDirty || !editorDraft.id) return;
    const attempt = ++draftSaveGeneration.current;
    setDraftSaved(false); cacheEditorDraft(editorDraft);
    const desired = { id: draftId, audio: draftAudio };
    const sameMedia = (value?: { id: string; audio?: File }): boolean => Boolean(value && value.id === desired.id && value.audio === desired.audio);
    const mediaChanged = !sameMedia(draftMedia.current) || Boolean(pendingDraftMedia.current && !sameMedia(pendingDraftMedia.current));
    const persist = (): void => {
      let pending = pendingDraftMedia.current;
      let created = false;
      if (pending ? !sameMedia(pending) : !sameMedia(draftMedia.current)) {
        const promise = saveEditorDraft(editorDraft, { audio: draftAudio });
        pending = { ...desired, promise }; pendingDraftMedia.current = pending;
        created = true;
        const operation = pending;
        void promise.then(() => { draftMedia.current = desired; }).catch(() => undefined).finally(() => { if (pendingDraftMedia.current === operation) pendingDraftMedia.current = undefined; });
      }
      const operation = pending && sameMedia(pending) ? created ? pending.promise : pending.promise.then(() => saveEditorDraft(editorDraft)) : saveEditorDraft(editorDraft);
      operation.then(() => { if (attempt === draftSaveGeneration.current && sameMedia(draftMedia.current)) setDraftSaved(true); })
        .catch(() => { if (attempt === draftSaveGeneration.current) setNotice('Черновик не удалось полностью сохранить.'); });
    };
    if (mediaChanged) {
      persist();
      return;
    }
    const timer = window.setTimeout(() => persist(), 200);
    return () => window.clearTimeout(timer);
  }, [draftReady, draftDirty, editorDraft, draftId, draftAudio]);

  useEffect(() => {
    if (!ready || !draftReady || !draftDirty || !useCurrentArticle || !hasUserArticle) return;
    const content = draftText.trim();
    const nextWords = parseText(content).words;
    if (!nextWords.length || nextWords.length > 30_000 || new TextEncoder().encode(content).byteLength > 2_000_000) return;
    const title = draftTitle.trim() || 'Без названия';
    if (document.title === title && document.text === content) return;
    const textChanged = document.text !== content;
    setReading({
      document: {
        ...document,
        title,
        text: content,
        position: positionRef.current,
        cues: textChanged ? estimateCues(nextWords, document.duration) : document.cues,
        alignment: textChanged ? undefined : document.alignment,
      },
      audio: audioBlob,
      exact: textChanged ? false : exact,
    });
  }, [ready, draftReady, draftDirty, useCurrentArticle, hasUserArticle, draftTitle, draftText, document, audioBlob, exact]);

  useEffect(() => {
    const flush = (): void => {
      const value = latestDraft.current;
      if (value) { cacheEditorDraft(value); void saveEditorDraft(value).catch(() => undefined); }
      const reading = latestReading.current;
      if (reading) void saveReading(reading).catch(() => undefined);
    };
    const hidden = (): void => { if (window.document.visibilityState === 'hidden') flush(); };
    window.addEventListener('blur', flush); window.addEventListener('pagehide', flush); window.document.addEventListener('visibilitychange', hidden);
    return () => { flush(); window.removeEventListener('blur', flush); window.removeEventListener('pagehide', flush); window.document.removeEventListener('visibilitychange', hidden); };
  }, []);

  useEffect(() => {
    if (!audioBlob) { setAudioUrl(''); return; }
    const url = URL.createObjectURL(audioBlob);
    setAudioUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [audioBlob]);

  useEffect(() => {
    positionRef.current = position;
    if (latestReading.current) latestReading.current = { ...latestReading.current, document: { ...latestReading.current.document, position } };
    if (!ready || !canSave || !hasUserArticle) return;
    try { localStorage.setItem('reader-position', String(position)); } catch { /* Хранилище может быть отключено. */ }
  }, [position, ready, canSave, hasUserArticle]);

  useEffect(() => {
    if (!ready || !canSave || !hasUserArticle) return;
    const attempt = ++readingSaveGeneration.current;
    setReadingSaved(false);
    const timer = window.setTimeout(() => {
      saveReading({ document: { ...document, position: positionRef.current }, audio: audioBlob, exact })
        .then(() => { if (attempt === readingSaveGeneration.current) setReadingSaved(true); })
        .catch(() => setNotice('Не удалось сохранить материал. Возможно, закончилось место в браузере.'));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [document, audioBlob, exact, ready, canSave, hasUserArticle]);

  useEffect(() => { if (audio.current) audio.current.playbackRate = rate; }, [rate, audioUrl]);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; textImportGeneration.current++; }; }, []);

  useEffect(() => {
    if (view !== 'article' || !hasUserArticle) return;
    const update = () => {
      const element = article.current;
      if (!element) return;
      const top = element.getBoundingClientRect().top + window.scrollY;
      const total = Math.max(1, element.offsetHeight - window.innerHeight + 230);
      setReadPercent(Math.min(100, Math.max(0, Math.round((window.scrollY - top + 150) / total * 100))));
      let current = 0;
      element.querySelectorAll('[data-section]').forEach(node => { if (node.getBoundingClientRect().top < 190) current = Number(node.getAttribute('data-section')); });
      setSection(current);
    };
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
    return () => { window.removeEventListener('scroll', update); window.removeEventListener('resize', update); };
  }, [view, hasUserArticle, document.text, fontSize]);

  function pause(): void {
    audio.current?.pause();
    setPlaying(false);
  }

  async function togglePlayback(): Promise<void> {
    setError('');
    if (playing) { pause(); return; }
    if (audioUrl && audio.current) {
      if (position >= document.duration) audio.current.currentTime = 0;
      try { await audio.current.play(); } catch { setError('Не удалось воспроизвести файл. Попробуйте MP3 или WAV.'); }
    }
  }

  async function listen(): Promise<void> {
    setPlayerCollapsed(false);
    if (!playing) await togglePlayback();
  }

  function seek(time: number): void {
    const next = Math.min(document.duration, Math.max(0, time));
    setPosition(next);
    if (audioUrl && audio.current) audio.current.currentTime = next;
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const element = event.target as HTMLElement;
      if (view !== 'article' || !audioUrl || dialog || (playerCollapsed && !playing) || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.repeat || element.closest('input,textarea,select,button,a,summary,[contenteditable="true"],[role="textbox"],[role="button"]')) return;
      if (event.code === 'Space') { event.preventDefault(); void togglePlayback(); }
      if (event.code === 'ArrowLeft') { event.preventDefault(); seek(positionRef.current - 15); }
      if (event.code === 'ArrowRight') { event.preventDefault(); seek(positionRef.current + 15); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  function initializeDraft(forceNew = false): void {
    if (!forceNew && draftInitialized.current) return;
    draftInitialized.current = true;
    setDraftId(crypto.randomUUID());
    setDraftDirty(true);
    const editExisting = !forceNew && hasUserArticle;
    setDraftText(editExisting ? document.text : '');
    setDraftTitle(editExisting ? document.title : '');
    setDraftAudio(undefined);
    setDraftClearedAudio(false);
    setDraftUsesCurrentAudio(editExisting);
    setDraftAudioIdentity(editExisting && audioBlob ? currentAudioIdentity : undefined);
  }

  function openImport(forceNew = false): void {
    if (!ready || !draftReady) { setNotice('Восстанавливаем данные. Попробуйте через мгновение.'); return; }
    initializeDraft(forceNew);
    textImportGeneration.current++;
    pause(); setReadingText(false); setDragging(false); setError(''); setDialog('import');
  }

  function openArticleTab(): void {
    setView('article');
    if (!hasUserArticle) openImport(true);
  }

  function openNewArticle(): void {
    openImport(true);
  }

  function closeEditor(): void {
    if (busy) return;
    const value = latestDraft.current;
    if (value) { cacheEditorDraft(value); void saveEditorDraft(value).catch(() => undefined); }
    textImportGeneration.current++; setReadingText(false); setDialog(''); setError('');
  }

  async function addMaterialFiles(files: File[]): Promise<void> {
    if (busy || !files.length) return;
    let attempt: number | undefined;
    try {
      const selected = parseMaterialFiles(files);
      if (selected.audio && capturing) throw new Error('Дождитесь окончания записи вкладки перед прикреплением аудио.');
      if (selected.audio) { setDraftAudio(selected.audio); setDraftClearedAudio(false); setDraftUsesCurrentAudio(false); }
      setError('');
      if (selected.text) {
        attempt = ++textImportGeneration.current;
        setReadingText(true); setDraftTitle(selected.text.name.replace(/\.[^.]+$/u, '').slice(0, 150));
        const text = await selected.text.text();
        if (attempt === textImportGeneration.current) setDraftText(text);
      }
    } catch (cause) {
      if (attempt === undefined || attempt === textImportGeneration.current) setError(cause instanceof Error ? cause.message : 'Не удалось прочитать файл.');
    } finally {
      if (attempt === textImportGeneration.current) setReadingText(false);
    }
  }

  async function importDocument(): Promise<void> {
    if (busy || readingText) return;
    const content = parseText(draftText);
    if (!content.words.length) { setError('Добавьте текст статьи.'); return; }
    if (content.words.length > 30_000) { setError('Выберите статью до 30 000 слов.'); return; }
    const source = editorAudio;
    setBusy(true); setError('');
    const url = source ? URL.createObjectURL(source) : '';
    const probe = source ? new Audio() : null;
    try {
      const sameAudio = Boolean(source && source === audioBlob);
      const duration = !source
        ? Math.max(1, content.words.length / 2.6)
        : sameAudio
        ? document.duration
        : await new Promise<number>((resolve, reject) => {
          let settled = false;
          const finish = (fn: () => void): void => {
            if (settled) return;
            settled = true;
            probe!.onloadedmetadata = null;
            probe!.onerror = null;
            fn();
          };
          probe!.onloadedmetadata = () => finish(() => {
            Number.isFinite(probe!.duration) && probe!.duration > 0
              ? resolve(probe!.duration)
              : reject(new Error('Неподдерживаемый аудиофайл.'));
          });
          probe!.onerror = () => finish(() => reject(new Error('Этот аудиофайл не поддерживается. Попробуйте MP3 или WAV.')));
          probe!.src = url;
        });
      const keepCues = sameAudio && draftText.trim() === document.text.trim();
      const cues = keepCues ? document.cues : estimateCues(content.words, duration);
      const nextPosition = sameAudio ? positionRef.current : 0;
      const nextDocument: ReadingDocument = {
        title: draftTitle.trim() || content.blocks[0]?.text.slice(0, 90) || 'Моя статья',
        text: draftText.trim(),
        cues,
        duration,
        position: nextPosition,
        audioName: source ? editorAudioName : undefined,
      };
      restorePosition.current = nextPosition; setPosition(nextPosition);
      setHasUserArticle(true);
      setReading({ document: nextDocument, audio: source, exact: false });
      await saveReading({ document: nextDocument, audio: source, exact: false });
      if (!sameAudio) setBookmark(null);
      setPlayerCollapsed(true); setCanSave(true); setView('article'); setDialog('');
      setNotice('Статья сохранена в этом браузере.');
      latestDraft.current = null; draftInitialized.current = false; setDraftDirty(false); draftSaveGeneration.current++;
      await clearEditorDraft(draftId).catch(() => setNotice('Статья сохранена. Резервный черновик пока остался в браузере.'));
      try { localStorage.setItem('reader-position', String(nextPosition)); if (!sameAudio) localStorage.removeItem('reader-bookmark'); } catch { /* Игнорируем ошибку localStorage. */ }
      window.scrollTo({ top: 0, behavior: 'instant' });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось сохранить статью.');
    } finally {
      if (probe) { probe.removeAttribute('src'); probe.load(); }
      if (url) URL.revokeObjectURL(url);
      setBusy(false);
    }
  }

  function addBookmark(): void {
    setBookmark(position);
    try { localStorage.setItem('reader-bookmark', String(position)); setNotice(`Закладка сохранена: ${formatDuration(position)}.`); } catch { setNotice('Закладка доступна до закрытия страницы.'); }
  }

  const appClass = view === 'capture'
    ? 'reader-app capture-mode'
    : `reader-app${!audioUrl ? ' without-audio' : playerCollapsed ? playing ? ' player-collapsed' : ' reading-only' : ''}`;

  return <div className={appClass}>
    <header className="reader-topbar">
      <button type="button" className="reader-brand" onClick={() => { pause(); setView('capture'); }} aria-label="speechread — запись звука вкладки">
        <Icon name="book" size={24}/><span>speechread</span>
      </button>
      <div className="reader-top-actions">
        {view === 'capture' ? (
          <button type="button" className="upload-button article-nav-button" onClick={openArticleTab} disabled={!ready || !draftReady}>
            <span>Создать статью</span>
          </button>
        ) : (
          <>
            <button type="button" className="upload-button" onClick={() => { pause(); setView('capture'); }}>
              <span>← Запись звука</span>
            </button>
            {hasUserArticle && (
              <button type="button" className="upload-button publish-button" onClick={() => { pause(); setError(''); setDialog('publish'); }} aria-label="Сохранить статью">
                <Icon name="arrow" size={17}/><span>Сохранить HTML</span>
              </button>
            )}
            <button type="button" className="upload-button" onClick={() => openImport(false)} disabled={!ready || !draftReady}>
              <Icon name="upload" size={17}/><span>{hasUserArticle ? 'Изменить статью' : 'Создать статью'}</span>
            </button>
            {hasUserArticle && (
              <button type="button" className="upload-button" onClick={openNewArticle} disabled={!ready || !draftReady}>
                <span>Новая статья</span>
              </button>
            )}
          </>
        )}
      </div>
    </header>

    <main className="capture-page-main" hidden={view !== 'capture'}>
      <AudioCapture onCapture={handleCaptureUpdate} onActiveChange={setCapturing}/>
    </main>

    {view === 'article' && (
      hasUserArticle ? <>
        <nav className="reading-nav" aria-label="Разделы статьи">
          <span className="reading-percent" title="Прогресс чтения">{readPercent}%</span>
          <div className="section-links">
            {headings.length ? headings.map(({ block, index }) => (
              <a href={`#section-${index}`} key={index} className={section === index ? 'is-active' : ''}>{block.text}</a>
            )) : <a href="#article-top" className="is-active">Начало статьи</a>}
          </div>
          <div className="reading-line"><span style={{ width: `${readPercent}%` }}/></div>
        </nav>
        <main id="article-top" className="reader-main">
          <div className="article-eyebrow"><span className="live-dot"/>ВАША СТАТЬЯ<span>{audioUrl ? 'ТЕКСТ + АУДИО' : 'ТОЛЬКО ТЕКСТ'}</span></div>
          <div className="article-title-row"><h1>{document.title}</h1><button className="icon-button" onClick={() => setDialog('settings')} aria-label="Настройки чтения"><Icon name="settings"/></button></div>
          <div className="article-meta"><span>{words.length} слов</span><span>·</span><span>{Math.max(1, Math.ceil(document.duration / 60))} мин</span><span>·</span><span>{readingSaved ? 'Автоматически сохранено на устройстве' : 'Автоматически сохраняем…'}</span></div>
          {audioUrl && (
            <div className="reader-callout">
              <span className="callout-icon"><Icon name="volume"/></span>
              <div>
                <strong>Озвучка прикреплена</strong>
                <p>Можно слушать запись с плеером или сохранить автономную HTML-страницу статьи.</p>
                <div className="listening-actions">
                  <button className="upload-button" aria-controls="audio-player-controls" aria-expanded={!playerCollapsed} onClick={() => void listen()}>{playing ? 'Открыть плеер' : 'Слушать'}</button>
                  <button className="text-action" onClick={() => { pause(); setError(''); setDialog('publish'); }}>Скачать HTML или MP3</button>
                </div>
              </div>
            </div>
          )}
          <article ref={article} className="reading-article" style={{ fontSize: `${fontSize}px` }} aria-label="Текст статьи">
            {blocks.map((block, index) => (
              block.kind === 'heading'
                ? <h2 id={`section-${index}`} data-section={index} key={index}>{block.text}</h2>
                : <p key={index}>{block.text}</p>
            ))}
          </article>
          <div className="article-end"><span>Вы дочитали до конца</span><button onClick={() => { if (audioUrl) seek(0); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Вернуться к началу ↑</button></div>
        </main>
      </> : (
        <main className="reader-main article-empty-main">
          <div className="capture-card article-empty-card">
            <h1>Статья ещё не создана</h1>
            <p className="muted">Создание статьи — необязательная функция. Вы можете оформить текст с разделами для оглавления и при желании прикрепить запись вкладки.</p>
            <div className="article-empty-actions">
              <button type="button" className="primary-button" onClick={openNewArticle}>Создать статью</button>
              <button type="button" className="upload-button" onClick={() => setView('capture')}>← Вернуться к записи звука</button>
            </div>
          </div>
        </main>
      )
    )}

    {view === 'article' && audioUrl && <footer className="audio-player" id="audio-player-controls" aria-label="Аудиоплеер" hidden={playerCollapsed}>
      <div className="audio-player-inner">
        <div className="player-track"><span className="track-cover"><Icon name="book" size={22}/></span><div><strong>{document.title}</strong><span>{document.audioName || 'Запись'}</span></div></div>
        <div className="player-controls"><button className="skip-button" aria-label="Назад на 15 секунд" onClick={() => seek(position - 15)}><Icon name="back" size={25}/></button><button className="play-button" aria-label={playing ? 'Пауза' : 'Воспроизвести'} onClick={() => void togglePlayback()} disabled={!ready}><Icon name={playing ? 'pause' : 'play'} size={24}/></button><button className="skip-button" aria-label="Вперёд на 15 секунд" onClick={() => seek(position + 15)}><Icon name="forward" size={25}/></button></div>
        <div className="player-options"><label className="speed-select"><span className="sr-only">Скорость воспроизведения</span><select value={rate} onChange={e => { pause(); setRate(Number(e.target.value)); }}>{[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map(value => <option key={value} value={value}>{value}×</option>)}</select></label><button className={`icon-button ${bookmark !== null ? 'bookmarked' : ''}`} onClick={addBookmark} aria-label="Поставить закладку"><Icon name="bookmark"/></button><button className="icon-button" onClick={() => setPlayerCollapsed(true)} aria-label="Свернуть плеер" aria-controls="audio-player-controls" aria-expanded="true"><Icon name="close" size={18}/></button></div>
        <div className="player-timeline"><span>{formatDuration(position)}</span><input aria-label="Позиция аудио" type="range" min="0" max={document.duration} step="0.05" value={position} onChange={e => seek(Number(e.target.value))} style={{ '--progress': `${audioPercent}%` } as React.CSSProperties}/><span>{formatDuration(document.duration)}</span><span className="audio-percent">{audioPercent}%</span></div>
      </div>
    </footer>}
    {view === 'article' && audioUrl && playerCollapsed && playing && <div className="audio-mini-player" role="group" aria-label="Свёрнутый плеер"><button className="icon-button" aria-label="Пауза" onClick={() => void togglePlayback()}><Icon name="pause" size={18}/></button><button className="show-player" onClick={() => setPlayerCollapsed(false)} aria-controls="audio-player-controls" aria-expanded="false">Показать плеер <span>{formatDuration(position)}</span></button></div>}
    {audioUrl && <audio ref={audio} src={audioUrl} preload="metadata" onLoadedMetadata={() => { if (audio.current) { audio.current.currentTime = restorePosition.current; audio.current.playbackRate = rate; } }} onTimeUpdate={() => { if (audio.current) setPosition(audio.current.currentTime); }} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onError={() => { setPlaying(false); setError('Не удалось воспроизвести аудио. Выберите поддерживаемый файл.'); }}/>}

    {notice && <div className="toast" role="status">{notice}<button aria-label="Скрыть уведомление" onClick={() => setNotice('')}><Icon name="close" size={16}/></button></div>}
    {error && !dialog && <div className="toast error" role="alert">{error}<button aria-label="Закрыть ошибку" onClick={() => setError('')}><Icon name="close" size={16}/></button></div>}
    {capturing && view !== 'capture' && <div className="capture-status-bar" role="status">Идёт запись звука <button type="button" className="upload-button" onClick={() => setView('capture')}>К записи</button></div>}

    <Modal title={useCurrentArticle ? 'Изменить статью' : 'Создать статью'} open={dialog === 'import'} dismissOnBackdrop={false} closeDisabled={busy} onClose={closeEditor}
      footer={<button className="primary-button" form="material-editor-form" disabled={busy || readingText} type="submit">{busy ? 'Сохраняем статью…' : readingText ? 'Читаем текст…' : useCurrentArticle ? 'Готово' : 'Создать статью'}<Icon name="arrow" size={18}/></button>}>
      <form id="material-editor-form" className={`import-form${dragging ? ' is-dragging' : ''}`} onSubmit={e => { e.preventDefault(); void importDocument(); }}
        onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDragging(true); } }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={event => { event.preventDefault(); setDragging(false); void addMaterialFiles(Array.from(event.dataTransfer.files)); }}>
        <p className="small-note draft-status" role="status">{useCurrentArticle ? 'Текст и название статьи меняются сразу. ' : ''}{draftSaved ? 'Черновик автоматически сохранён в браузере.' : 'Автоматически сохраняем черновик…'}</p>
        <label>Название<input value={draftTitle} onChange={e => setDraftTitle(e.target.value)} placeholder="Название статьи" maxLength={150} readOnly={busy}/></label>
        <div className="heading-help-box">
          <strong>Как выделить заголовки для навигации:</strong>
          <p className="small-note">Отделите короткую строку без точки в конце пустыми строками (например, <code>Введение</code>) или начните строку с символа <code>#</code> (например, <code># Глава 1</code>).</p>
          <p className="small-note heading-preview">
            {previewHeadings.length
              ? <>Разделы в оглавлении ({previewHeadings.length}): <strong>{previewHeadings.map(item => item.text).join(' · ')}</strong></>
              : 'Разделы оглавления пока не найдены.'}
          </p>
        </div>
        <div className="file-drop" role="group" aria-label="Текстовый файл">
          <label className="file-label" htmlFor="material-text">Текстовый файл <span>Перетащите TXT или Markdown · до 2 МБ</span></label>
          <input id="material-text" type="file" aria-label="Выбрать текстовый файл" accept=".txt,.md,.markdown,text/plain,text/markdown" onChange={event => { void addMaterialFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }} disabled={busy}/>
        </div>
        <label>Текст статьи<textarea aria-label="Текст статьи" value={draftText} onChange={e => { textImportGeneration.current++; setReadingText(false); setDraftText(e.target.value); }} rows={7} placeholder="Вставьте текст статьи. Короткие строки между пустыми строками или со знаком # станут разделами." required readOnly={busy}/></label>
        <div className="file-drop" role="group" aria-label="Аудиофайл">
          <label className="file-label" htmlFor="material-audio">Аудиозапись (необязательно) <span>Можно прикрепить запись вкладки или файл MP3, WAV, M4A, OGG, WebM</span></label>
          {capturedFile && draftAudio !== capturedFile && (
            <button type="button" className="upload-button attach-capture-button" disabled={busy || capturing} onClick={() => { setDraftAudio(capturedFile); setDraftClearedAudio(false); setDraftUsesCurrentAudio(false); }}>
              Прикрепить последнюю запись вкладки ({capturedFile.name})
            </button>
          )}
          <input id="material-audio" type="file" aria-label="Выбрать аудиофайл" accept="audio/*,.m4a,.webm,.weba,.mp4" onChange={event => { void addMaterialFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }} disabled={busy || capturing}/>
          {editorAudio && (
            <div className="selected-audio-row">
              <p className="small-note selected-audio" role="status">Аудио: {editorAudioName || 'запись'}</p>
              <button type="button" className="text-action" disabled={busy} onClick={() => { setDraftAudio(undefined); setDraftClearedAudio(true); }}>Убрать аудио</button>
            </div>
          )}
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
      </form>
    </Modal>

    {dialog && dialog !== 'import' && <Modal title={dialog === 'publish' ? 'Сохранить статью' : 'Настройки чтения'} onClose={() => { setDialog(''); setError(''); }}>
      {dialog === 'publish'
        ? <Publish document={document} audio={audioBlob} exact={exact} onImport={() => openImport(false)}/>
        : <div className="settings-panel">
            <label>Размер текста <strong>{fontSize} px</strong><input type="range" min="16" max="30" value={fontSize} onChange={e => setFontSize(Number(e.target.value))}/></label>
            {audioUrl && bookmark !== null && <button className="setting-row" onClick={() => { seek(bookmark); setDialog(''); }}>Перейти к закладке <span>{formatDuration(bookmark)}</span></button>}
            {audioUrl && <p className="muted">Пробел — пауза. Стрелки ← и → — перемотка на 15 секунд.</p>}
          </div>}
    </Modal>}
  </div>;
}
