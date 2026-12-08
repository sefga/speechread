'use client';
import { useEffect, useRef, useState } from 'react';
import { captureTabAudio, type AudioRecording } from '../lib/recording';
import { formatDuration } from '../lib/sync';
import { convertToMp3, mp3FileName, removeSilenceToMp3 } from '../lib/mp3';
import { detectEdgeSilences } from '../lib/silence';
import { loadCaptureRecord, saveCaptureRecord, type CaptureRecord, type EdgeTrimSummary } from '../lib/storage';
import { downloadFile } from '../lib/download';
import { createCaptureJournal, loadCaptureJournal, clearCaptureJournal, type CaptureJournal } from '../lib/capture-journal';
import {
  SILENCE_PRESETS,
  TIMER_PRESETS,
  attachLiveSilenceMonitor,
  createAutoStopController,
  createPrewarmedAudioContext,
  formatAutoStopSummary,
  formatSilenceLabel,
  formatTimerLabel,
  type AutoStopController,
  type AutoStopReason,
  type LiveSilenceMonitorHandle,
  type SilenceTimeoutSeconds,
  type StopOrigin,
} from '../lib/auto-stop';
import Icon from './Icons';

interface CaptureState {
  activeFile: File;
  rawSource?: File;
  rawMp3?: File;
  trimmedMp3?: File;
  trimSummary?: EdgeTrimSummary;
}

type ActivePhase = 'idle' | 'requesting' | 'recording' | 'saving' | 'analyzing' | 'finishing';

function sanitizeCustomBaseName(value: string): string {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/\.[^.]*$/u, '').trim().slice(0, 140);
}

function buildDownloadName(customName: string, file: File): string {
  const custom = sanitizeCustomBaseName(customName);
  if (!custom) return file.name;
  return file.type === 'audio/mpeg' ? `${custom}.mp3` : `${custom}.webm`;
}

function withDownloadName(file: File, name: string): File {
  return file.name === name ? file : new File([file], name, { type: file.type, lastModified: file.lastModified });
}

function formatEdgeSeconds(seconds: number): string {
  const rounded = Math.round(seconds * 10) / 10;
  return `${rounded.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} с`;
}

function formatTrimSummary(summary: EdgeTrimSummary | undefined, trimEnabled: boolean): string {
  if (!summary) return trimEnabled ? 'Запись готова.' : 'Полная запись без обрезки.';
  if (!trimEnabled) return `Полная запись без обрезки (${formatDuration(summary.originalDuration)}).`;
  if (summary.allSilent) return 'Звук в записи не распознан — оставлен исходный файл без обрезки.';
  const parts: string[] = [];
  if (summary.leadingTrimmed > 0) parts.push(`${formatEdgeSeconds(summary.leadingTrimmed)} в начале`);
  if (summary.trailingTrimmed > 0) parts.push(`${formatEdgeSeconds(summary.trailingTrimmed)} в конце`);
  if (!parts.length) return `Тишина по краям не найдена (${formatDuration(summary.originalDuration)}).`;
  return `Обрезана тишина: ${parts.join(' и ')} (было ${formatDuration(summary.originalDuration)} → стало ${formatDuration(summary.trimmedDuration)}).`;
}

async function encodeCaptureToMp3(
  source: File,
  baseName: string,
  shouldTrim: boolean,
  signal: AbortSignal,
  onPhase: (next: 'analyzing' | 'finishing') => void,
  onProgress: (value: number) => void,
): Promise<CaptureState> {
  if (shouldTrim) {
    onPhase('analyzing');
    onProgress(0);
    const edge = await detectEdgeSilences(source, { signal, onProgress });
    const removed = edge.leadingTrimmed + edge.trailingTrimmed;
    const trimSummary: EdgeTrimSummary = {
      leadingTrimmed: edge.leadingTrimmed,
      trailingTrimmed: edge.trailingTrimmed,
      originalDuration: edge.duration,
      trimmedDuration: Math.max(0, edge.duration - removed),
      allSilent: edge.allSilent,
    };
    onPhase('finishing');
    onProgress(0);
    if (!edge.allSilent && edge.ranges.length > 0) {
      const trimmedMp3 = await removeSilenceToMp3(source, baseName, edge.ranges, edge.duration, { signal, onProgress });
      return { activeFile: trimmedMp3, rawSource: source, trimmedMp3, trimSummary };
    }
    const rawMp3 = await convertToMp3(source, baseName, { signal, onProgress });
    return { activeFile: rawMp3, rawSource: source, rawMp3, trimSummary };
  }
  onPhase('finishing');
  onProgress(0);
  const rawMp3 = await convertToMp3(source, baseName, { signal, onProgress });
  return { activeFile: rawMp3, rawSource: source, rawMp3 };
}

export default function AudioCapture({ onCapture, onActiveChange }: {
  onCapture: (file: File | undefined) => void;
  onActiveChange: (active: boolean) => void;
}) {
  const [phase, setPhase] = useState<ActivePhase>('idle');
  const [switching, setSwitching] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [quotaNotice, setQuotaNotice] = useState('');
  const [capture, setCapture] = useState<CaptureState | null>(null);
  const [trimEdges, setTrimEdges] = useState(true);
  const [customName, setCustomName] = useState('');
  const [downloadUrl, setDownloadUrl] = useState('');
  const [progress, setProgress] = useState(0);
  const [restored, setRestored] = useState(false);
  const [unfinished, setUnfinished] = useState(false);
  const [savedMessage, setSavedMessage] = useState('');
  const [silenceSeconds, setSilenceSeconds] = useState<SilenceTimeoutSeconds | null>(null);
  const [timerSeconds, setTimerSeconds] = useState<number | null>(null);
  const [timerRemaining, setTimerRemaining] = useState<number | null>(null);
  const [autoStopMessage, setAutoStopMessage] = useState('');
  const [monitorNotice, setMonitorNotice] = useState('');
  const current = useRef<AudioRecording | null>(null);
  const journal = useRef<CaptureJournal | null>(null);
  const recoveryId = useRef<string | null>(null);
  const cancelledAttempts = useRef(new Set<number>());
  const conversion = useRef<AbortController | null>(null);
  const switchController = useRef<AbortController | null>(null);
  const autoStopRef = useRef<AutoStopController | null>(null);
  const silenceMonitorRef = useRef<LiveSilenceMonitorHandle | null>(null);
  const prewarmedAudioCtxRef = useRef<AudioContext | null>(null);
  const timerCheckIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timerDeadlineTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopOriginRef = useRef<StopOrigin>('ended');
  const stopReasonLabelRef = useRef('');
  const monitorUnavailableRef = useRef(false);
  const mounted = useRef(true);
  const generation = useRef(0);
  const trimEdgesRef = useRef(true);
  const customNameRef = useRef('');
  const silenceSecondsRef = useRef<SilenceTimeoutSeconds | null>(null);
  const timerSecondsRef = useRef<number | null>(null);
  const onCaptureRef = useRef(onCapture);
  trimEdgesRef.current = trimEdges;
  customNameRef.current = customName;
  silenceSecondsRef.current = silenceSeconds;
  timerSecondsRef.current = timerSeconds;
  onCaptureRef.current = onCapture;

  const active = phase !== 'idle';
  const captureTime = formatDuration(seconds);
  const targetDownloadName = capture ? buildDownloadName(customName, capture.activeFile) : '';
  const isWebmActive = Boolean(capture && capture.activeFile.type !== 'audio/mpeg');

  useEffect(() => {
    mounted.current = true;
    let live = true;
    const loadGeneration = generation.current;
    Promise.allSettled([loadCaptureJournal(), loadCaptureRecord()]).then(([pending, last]) => {
      if (!live || !mounted.current || generation.current !== loadGeneration) return;
      if (pending.status === 'fulfilled' && pending.value) {
        const recovered = pending.value;
        setCapture({ activeFile: recovered.file, rawSource: recovered.file });
        setSeconds(recovered.elapsedMs / 1000);
        setRestored(true);
        setUnfinished(true);
        recoveryId.current = recovered.sessionId;
        onCaptureRef.current(recovered.file);
      } else if (last.status === 'fulfilled' && last.value) {
        const record: CaptureRecord = last.value;
        setTrimEdges(record.trimEdges);
        trimEdgesRef.current = record.trimEdges;
        if (record.customName) {
          setCustomName(record.customName);
          customNameRef.current = record.customName;
        }
        setCapture({
          activeFile: record.activeFile,
          rawSource: record.rawSource,
          rawMp3: record.rawMp3,
          trimmedMp3: record.trimmedMp3,
          trimSummary: record.trimSummary,
        });
        setRestored(true);
        onCaptureRef.current(withDownloadName(record.activeFile, buildDownloadName(record.customName ?? '', record.activeFile)));
      }
      if (pending.status === 'rejected' || last.status === 'rejected') {
        setError('Не удалось восстановить часть записей из браузера. Сохраните доступный файл вручную.');
      }
    });
    const flush = (): void => { current.current?.flush(); };
    const hidden = (): void => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', flush);
    window.addEventListener('blur', flush);
    return () => {
      live = false; mounted.current = false; generation.current++;
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('blur', flush);
      // Размонтирование и перезагрузка сохраняют журнал; удаление разрешено только явной отменой.
      cleanupAutoStop();
      current.current?.flush(); current.current?.stop(); conversion.current?.abort(); switchController.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!capture?.activeFile) { setDownloadUrl(''); return; }
    const objectUrl = URL.createObjectURL(capture.activeFile);
    setDownloadUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [capture?.activeFile]);

  useEffect(() => {
    if (!active && !switching) return;
    const preventClose = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', preventClose);
    return () => window.removeEventListener('beforeunload', preventClose);
  }, [active, switching]);

  function clearTimerSchedule(): void {
    if (timerCheckIntervalRef.current !== null) {
      clearInterval(timerCheckIntervalRef.current);
      timerCheckIntervalRef.current = null;
    }
    if (timerDeadlineTimeoutRef.current !== null) {
      clearTimeout(timerDeadlineTimeoutRef.current);
      timerDeadlineTimeoutRef.current = null;
    }
  }

  function cleanupAutoStop(): void {
    clearTimerSchedule();
    autoStopRef.current?.disarm();
    autoStopRef.current = null;
    silenceMonitorRef.current?.dispose();
    silenceMonitorRef.current = null;
    const prewarmed = prewarmedAudioCtxRef.current;
    prewarmedAudioCtxRef.current = null;
    if (prewarmed && prewarmed.state !== 'closed') {
      void prewarmed.close().catch(() => undefined);
    }
    setTimerRemaining(null);
  }

  function syncTimerSchedule(controller: AutoStopController | null): void {
    clearTimerSchedule();
    if (!controller || controller.isDisarmed()) {
      setTimerRemaining(null);
      return;
    }
    const remaining = controller.getRemainingTimerSeconds(performance.now());
    setTimerRemaining(remaining);
    if (remaining === null) return;
    timerCheckIntervalRef.current = setInterval(() => {
      const currentController = autoStopRef.current;
      if (!currentController || currentController.isDisarmed()) {
        clearTimerSchedule();
        return;
      }
      const now = performance.now();
      if (currentController.tick(now)) return;
      setTimerRemaining(currentController.getRemainingTimerSeconds(now));
    }, 1000);
    timerDeadlineTimeoutRef.current = setTimeout(() => {
      autoStopRef.current?.tick(performance.now());
    }, Math.max(0, remaining * 1000));
  }

  function changeSilence(next: SilenceTimeoutSeconds | null): void {
    setSilenceSeconds(next);
    silenceSecondsRef.current = next;
    if (next === null) {
      setMonitorNotice('');
    } else if (monitorUnavailableRef.current) {
      setMonitorNotice('Автоостановка по тишине недоступна в этом браузере. Запись продолжается.');
    }
    if (phase === 'recording' && autoStopRef.current) {
      autoStopRef.current.setSilenceSeconds(next, performance.now());
    }
  }

  function changeTimer(next: number | null): void {
    setTimerSeconds(next);
    timerSecondsRef.current = next;
    if (phase === 'recording' && autoStopRef.current) {
      autoStopRef.current.setTimerSeconds(next, performance.now());
      syncTimerSchedule(autoStopRef.current);
    }
  }

  async function persistRecord(next: CaptureState, nextTrimEdges: boolean, nextCustomName: string): Promise<{ fallbackOnly: boolean; state: CaptureState }> {
    const result = await saveCaptureRecord({
      activeFile: next.activeFile,
      rawSource: next.rawSource,
      rawMp3: next.rawMp3,
      trimmedMp3: next.trimmedMp3,
      trimEdges: nextTrimEdges,
      trimSummary: next.trimSummary,
      customName: nextCustomName,
    });
    return {
      fallbackOnly: result.fallbackOnly,
      state: {
        activeFile: result.record.activeFile,
        rawSource: result.record.rawSource,
        rawMp3: result.record.rawMp3,
        trimmedMp3: result.record.trimmedMp3,
        trimSummary: result.record.trimSummary,
      },
    };
  }

  async function start(): Promise<void> {
    cleanupAutoStop();
    switchController.current?.abort();
    switchController.current = null;
    setSwitching(false);
    const attempt = ++generation.current;
    let sourceAttached = false;
    monitorUnavailableRef.current = false;
    stopOriginRef.current = 'ended';
    stopReasonLabelRef.current = '';
    setError(''); setQuotaNotice(''); setSavedMessage(''); setAutoStopMessage(''); setMonitorNotice(''); setSeconds(0); setPhase('requesting'); onActiveChange(true);
    prewarmedAudioCtxRef.current = createPrewarmedAudioContext() ?? null;
    try {
      const activeJournal = createCaptureJournal();
      journal.current = activeJournal;
      let journalCleared = false;
      const clearJournalAfterSave = async (): Promise<void> => {
        if (journalCleared) return;
        await activeJournal.clear();
        journalCleared = true;
        recoveryId.current = null;
      };
      const recording = await captureTabAudio(
        value => { if (mounted.current && attempt === generation.current) setSeconds(value); },
        async (chunk, elapsedMs) => {
          try { await activeJournal.append(chunk, elapsedMs); }
          catch (cause) {
            if (mounted.current && attempt === generation.current) {
              setError('Не удалось сохранить промежуточную запись в хранилище браузера. Запись продолжается; после остановки скачайте файл вручную.');
            }
            throw cause;
          }
        },
        { assembleRaw: activeJournal.assembleRaw },
      );
      if (!mounted.current || attempt !== generation.current) {
        cleanupAutoStop();
        if (cancelledAttempts.current.has(attempt)) recording.cancel(); else recording.stop();
        await recording.result.catch(() => undefined);
        if (cancelledAttempts.current.has(attempt)) await activeJournal.clear().catch(() => undefined);
        return;
      }
      current.current = recording; setPhase('recording');
      const autoStopController = createAutoStopController({
        silenceSeconds: silenceSecondsRef.current,
        timerSeconds: timerSecondsRef.current,
        nowMs: performance.now(),
        onTrigger: (reason: AutoStopReason) => {
          if (!mounted.current || attempt !== generation.current) return;
          stopOriginRef.current = reason;
          stopReasonLabelRef.current = reason === 'silence'
            ? formatSilenceLabel(silenceSecondsRef.current)
            : formatTimerLabel(timerSecondsRef.current);
          if (reason === 'timer') {
            setTimerSeconds(null);
            timerSecondsRef.current = null;
          }
          cleanupAutoStop();
          setPhase('saving');
          current.current?.stop();
        },
      });
      autoStopRef.current = autoStopController;
      syncTimerSchedule(autoStopController);
      const audioContext = prewarmedAudioCtxRef.current ?? undefined;
      prewarmedAudioCtxRef.current = null;
      silenceMonitorRef.current = attachLiveSilenceMonitor(recording.stream, {
        audioContext,
        onSample: (rms, windowMs, nowMs) => {
          autoStopController.pushRms(rms, windowMs, nowMs);
        },
        onUnavailable: () => {
          monitorUnavailableRef.current = true;
          if (mounted.current && attempt === generation.current && silenceSecondsRef.current !== null) {
            setMonitorNotice('Автоостановка по тишине недоступна в этом браузере. Запись продолжается.');
          }
        },
      });
      const captured = await recording.result;
      cleanupAutoStop();
      if (!mounted.current || attempt !== generation.current) return;
      current.current = null;
      setMonitorNotice('');
      const finalStopOrigin: StopOrigin = ((): StopOrigin => stopOriginRef.current)();
      if (finalStopOrigin === 'silence') {
        setAutoStopMessage(`Запись остановлена автоматически: обнаружена тишина (${stopReasonLabelRef.current}).`);
      } else if (finalStopOrigin === 'timer') {
        setAutoStopMessage(`Запись остановлена автоматически по таймеру (${stopReasonLabelRef.current}).`);
      }
      setRestored(false); setUnfinished(false);
      if (captured.warning) setError(captured.warning);
      if (captured.partial) {
        setCapture({ activeFile: captured.file, rawSource: captured.file });
        setRestored(true); setUnfinished(true); recoveryId.current = activeJournal.sessionId;
        onCaptureRef.current(withDownloadName(captured.file, buildDownloadName(customNameRef.current, captured.file)));
        return;
      }
      let durableSource = captured.file;
      const initialState: CaptureState = { activeFile: captured.file, rawSource: captured.file };
      setCapture(initialState);
      setPhase('saving');
      try {
        const savedInitial = await persistRecord(initialState, trimEdgesRef.current, customNameRef.current);
        durableSource = savedInitial.state.rawSource ?? savedInitial.state.activeFile;
        setCapture(savedInitial.state);
        await clearJournalAfterSave();
      } catch {
        if (mounted.current && attempt === generation.current) setError('Не удалось сохранить исходник в браузере. Скачайте запись вручную.');
      }
      if (!mounted.current || attempt !== generation.current) return;
      onCaptureRef.current(withDownloadName(durableSource, buildDownloadName(customNameRef.current, durableSource)));
      sourceAttached = true;

      const controller = new AbortController();
      conversion.current = controller;
      const shouldTrim = trimEdgesRef.current;
      const baseName = sanitizeCustomBaseName(customNameRef.current) || durableSource.name;
      const nextState = await encodeCaptureToMp3(
        durableSource,
        baseName,
        shouldTrim,
        controller.signal,
        nextPhase => { if (mounted.current && attempt === generation.current) setPhase(nextPhase); },
        value => { if (mounted.current && attempt === generation.current) setProgress(Math.round(value * 100)); },
      );

      if (!mounted.current || attempt !== generation.current) return;
      setPhase('saving');
      setCapture(nextState);
      const finalName = buildDownloadName(customNameRef.current, nextState.activeFile);
      onCaptureRef.current(withDownloadName(nextState.activeFile, finalName));
      try {
        const savedFinal = await persistRecord(nextState, trimEdgesRef.current, customNameRef.current);
        setCapture(savedFinal.state);
        await clearJournalAfterSave();
        if (mounted.current && attempt === generation.current) {
          setError('');
          setQuotaNotice(savedFinal.fallbackOnly ? 'Место в браузере ограничено: сохранена только текущая версия записи без резервного исходника.' : '');
          setSavedMessage(formatTrimSummary(savedFinal.state.trimSummary, trimEdgesRef.current));
        }
      } catch {
        if (mounted.current && attempt === generation.current) setError('Не удалось сохранить MP3 в браузере. Скачайте файл кнопкой ниже.');
      }
      if (mounted.current && attempt === generation.current) {
        downloadFile(nextState.activeFile, finalName);
      }
    } catch (cause) {
      if (!mounted.current || attempt !== generation.current) return;
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setError(cause instanceof DOMException && cause.name === 'NotAllowedError'
        ? 'Доступ к вкладке не предоставлен. Можно выбрать её повторно.'
        : `${cause instanceof Error ? cause.message : 'Не удалось записать звук вкладки.'}${sourceAttached ? ' Исходная запись WebM доступна для скачивания.' : ''}`);
    } finally {
      cancelledAttempts.current.delete(attempt);
      if (attempt === generation.current) cleanupAutoStop();
      if (mounted.current && attempt === generation.current) {
        current.current = null; conversion.current = null; setPhase('idle'); onActiveChange(false);
      }
    }
  }

  async function prepareMp3(): Promise<void> {
    if (!capture || active || switching) return;
    const source = capture.rawSource ?? capture.activeFile;
    if (source.type === 'audio/mpeg') return;
    const attempt = ++generation.current;
    const controller = new AbortController();
    conversion.current = controller;
    setError(''); setQuotaNotice(''); onActiveChange(true);
    try {
      const shouldTrim = trimEdgesRef.current;
      const baseName = sanitizeCustomBaseName(customNameRef.current) || source.name;
      const nextState = await encodeCaptureToMp3(
        source,
        baseName,
        shouldTrim,
        controller.signal,
        nextPhase => { if (mounted.current && attempt === generation.current) setPhase(nextPhase); },
        value => { if (mounted.current && attempt === generation.current) setProgress(Math.round(value * 100)); },
      );
      if (!mounted.current || attempt !== generation.current) return;
      setPhase('saving');
      setCapture(nextState);
      setRestored(false);
      setUnfinished(false);
      const finalName = buildDownloadName(customNameRef.current, nextState.activeFile);
      onCaptureRef.current(withDownloadName(nextState.activeFile, finalName));
      try {
        const savedFinal = await persistRecord(nextState, shouldTrim, customNameRef.current);
        setCapture(savedFinal.state);
        if (recoveryId.current) {
          const recoveredSession = recoveryId.current;
          recoveryId.current = null;
          await clearCaptureJournal(recoveredSession).catch(() => undefined);
        }
        if (mounted.current && attempt === generation.current) {
          setError('');
          setQuotaNotice(savedFinal.fallbackOnly ? 'Место в браузере ограничено: сохранена только текущая версия записи без резервного исходника.' : '');
          setSavedMessage(formatTrimSummary(savedFinal.state.trimSummary, shouldTrim));
        }
      } catch {
        if (mounted.current && attempt === generation.current) setError('Не удалось сохранить MP3 в браузере. Скачайте файл кнопкой ниже.');
      }
      if (mounted.current && attempt === generation.current) {
        downloadFile(nextState.activeFile, finalName);
      }
    } catch (cause) {
      if (!mounted.current || attempt !== generation.current) return;
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setError(`${cause instanceof Error ? cause.message : 'Не удалось подготовить MP3.'} Исходная запись WebM доступна для скачивания.`);
    } finally {
      if (mounted.current && attempt === generation.current) {
        conversion.current = null;
        setPhase('idle');
        onActiveChange(false);
      }
    }
  }

  function cancel(): void {
    if (phase === 'analyzing' || phase === 'finishing') {
      conversion.current?.abort();
      setError('Подготовка MP3 отменена. Исходная запись WebM доступна для скачивания и повторной конвертации.');
      return;
    }
    stopOriginRef.current = 'manual';
    cleanupAutoStop();
    cancelledAttempts.current.add(generation.current);
    generation.current++;
    const recording = current.current, activeJournal = journal.current;
    recording?.cancel(); current.current = null; conversion.current?.abort(); conversion.current = null;
    if (recording && activeJournal) {
      void recording.result.catch(() => undefined).then(() => activeJournal.clear()).catch(() => {
        if (mounted.current) setError('Не удалось удалить отменённую запись из браузера.');
      });
    }
    setPhase('idle'); onActiveChange(false);
  }

  async function toggleTrimEdges(next: boolean): Promise<void> {
    setTrimEdges(next);
    trimEdgesRef.current = next;
    if (!capture || active) return;
    if (capture.activeFile.type !== 'audio/mpeg' && !capture.rawMp3 && !capture.trimmedMp3) {
      if (!unfinished) void persistRecord(capture, next, customNameRef.current).catch(() => undefined);
      return;
    }
    if (!capture.rawSource && !capture.rawMp3 && !capture.trimmedMp3) return;
    switchController.current?.abort();
    const controller = new AbortController();
    switchController.current = controller;
    setError('');
    const currentSnapshot = capture;
    const baseName = sanitizeCustomBaseName(customNameRef.current) || currentSnapshot.activeFile.name;
    try {
      let nextState: CaptureState | undefined;
      if (!next) {
        if (currentSnapshot.rawMp3) {
          nextState = { ...currentSnapshot, activeFile: currentSnapshot.rawMp3 };
        } else if (currentSnapshot.rawSource) {
          setSwitching(true); setProgress(0);
          const rawMp3 = await convertToMp3(currentSnapshot.rawSource, baseName, {
            signal: controller.signal,
            onProgress: value => { if (mounted.current && switchController.current === controller) setProgress(Math.round(value * 100)); },
          });
          nextState = { ...currentSnapshot, activeFile: rawMp3, rawMp3 };
        }
      } else {
        if (currentSnapshot.trimmedMp3) {
          nextState = { ...currentSnapshot, activeFile: currentSnapshot.trimmedMp3 };
        } else if (currentSnapshot.trimSummary && !currentSnapshot.trimSummary.leadingTrimmed && !currentSnapshot.trimSummary.trailingTrimmed && currentSnapshot.rawMp3) {
          nextState = { ...currentSnapshot, activeFile: currentSnapshot.rawMp3 };
        } else {
          const source = currentSnapshot.rawSource ?? currentSnapshot.rawMp3;
          if (source) {
            setSwitching(true); setProgress(0);
            const edge = await detectEdgeSilences(source, {
              signal: controller.signal,
              onProgress: value => { if (mounted.current && switchController.current === controller) setProgress(Math.round(value * 50)); },
            });
            const removed = edge.leadingTrimmed + edge.trailingTrimmed;
            const trimSummary: EdgeTrimSummary = {
              leadingTrimmed: edge.leadingTrimmed,
              trailingTrimmed: edge.trailingTrimmed,
              originalDuration: edge.duration,
              trimmedDuration: Math.max(0, edge.duration - removed),
              allSilent: edge.allSilent,
            };
            if (!edge.allSilent && edge.ranges.length > 0) {
              const trimmedMp3 = await removeSilenceToMp3(source, baseName, edge.ranges, edge.duration, {
                signal: controller.signal,
                onProgress: value => { if (mounted.current && switchController.current === controller) setProgress(50 + Math.round(value * 50)); },
              });
              nextState = { ...currentSnapshot, activeFile: trimmedMp3, trimmedMp3, trimSummary };
            } else if (currentSnapshot.rawMp3) {
              nextState = { ...currentSnapshot, activeFile: currentSnapshot.rawMp3, trimSummary };
            } else {
              const rawMp3 = await convertToMp3(source, baseName, {
                signal: controller.signal,
                onProgress: value => { if (mounted.current && switchController.current === controller) setProgress(50 + Math.round(value * 50)); },
              });
              nextState = { ...currentSnapshot, activeFile: rawMp3, rawMp3, trimSummary };
            }
          }
        }
      }
      if (!nextState || !mounted.current || switchController.current !== controller) return;
      setCapture(nextState);
      setSavedMessage(formatTrimSummary(nextState.trimSummary, next));
      onCaptureRef.current(withDownloadName(nextState.activeFile, buildDownloadName(customNameRef.current, nextState.activeFile)));
      const savedSwitch = await persistRecord(nextState, next, customNameRef.current).catch(() => undefined);
      if (savedSwitch && mounted.current && switchController.current === controller) {
        setCapture(savedSwitch.state);
        if (savedSwitch.fallbackOnly) {
          setQuotaNotice('Место в браузере ограничено: сохранена только текущая версия записи без резервного исходника.');
        }
      }
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Не удалось переключить режим обрезки.');
    } finally {
      if (mounted.current && switchController.current === controller) {
        switchController.current = null;
        setSwitching(false);
      }
    }
  }

  function handleNameChange(value: string): void {
    setCustomName(value);
    customNameRef.current = value;
    if (capture) {
      onCaptureRef.current(withDownloadName(capture.activeFile, buildDownloadName(value, capture.activeFile)));
      if (!unfinished) void persistRecord(capture, trimEdgesRef.current, value).catch(() => undefined);
    }
  }

  async function discardUnfinished(): Promise<void> {
    const recoveredSession = recoveryId.current;
    recoveryId.current = null;
    setUnfinished(false);
    setRestored(false);
    setQuotaNotice('');
    setCapture(null);
    onCaptureRef.current(undefined);
    if (recoveredSession) await clearCaptureJournal(recoveredSession).catch(() => undefined);
  }

  const canRecord = !active && !switching;
  const isAutoStopEditable = phase === 'idle' || phase === 'requesting' || phase === 'recording';
  const autoStopSummaryText = formatAutoStopSummary({
    silenceSeconds,
    timerSeconds,
    remainingTimerSeconds: timerRemaining,
    isRecording: phase === 'recording',
    formatRemaining: formatDuration,
  });

  return <div className="capture-workspace">
    <section className="capture-card" aria-label="Запись звука вкладки">
      <div className="capture-card-header">
        <span className="step-badge" aria-hidden="true">1</span>
        <div>
          <h2>Запись звука вкладки</h2>
          <p className="small-note">Chrome или Edge на компьютере. Выберите вкладку с озвучкой, включите передачу звука и запустите воспроизведение.</p>
        </div>
      </div>

      <div className="capture-controls-row">
        {!active ? (
          <button type="button" className="primary-button record-start-button" disabled={!canRecord} onClick={() => void start()}>
            <Icon name="record" size={18}/><span>Записать звук вкладки</span>
          </button>
        ) : (
          <>
            <div className="capture-live-group">
              <span role="status" className="capture-status-pill">
                {phase === 'recording' && <span className="recording-dot" aria-hidden="true"/>}
                {phase === 'requesting'
                  ? 'Выберите вкладку в окне браузера…'
                  : phase === 'saving'
                  ? 'Сохраняем запись…'
                  : phase === 'analyzing'
                  ? `Ищем тишину по краям · ${progress}%`
                  : phase === 'finishing'
                  ? `${trimEdges ? 'Обрезаем тишину и готовим MP3' : 'Готовим MP3'} · ${progress}%`
                  : `Идёт запись · ${captureTime}`}
              </span>
              {phase === 'recording' && (
                <button
                  type="button"
                  className="primary-button stop-record-button"
                  onClick={() => {
                    stopOriginRef.current = 'manual';
                    cleanupAutoStop();
                    setPhase('saving');
                    current.current?.stop();
                  }}
                >
                  Остановить и сохранить
                </button>
              )}
            </div>
            {phase !== 'saving' && (
              <button type="button" className="capture-cancel-button" onClick={cancel}>
                {phase === 'analyzing' || phase === 'finishing' ? 'Отменить подготовку MP3' : 'Отменить запись'}
              </button>
            )}
          </>
        )}
      </div>

      <details className="autostop-disclosure">
        <summary className="autostop-summary">{autoStopSummaryText}</summary>
        <div className="autostop-panel">
          <div className="autostop-row">
            <span className="autostop-label">При тишине после звука</span>
            <div className="autostop-presets" role="group" aria-label="Порог тишины для автоостановки">
              {SILENCE_PRESETS.map(preset => (
                <button
                  key={preset.label}
                  type="button"
                  className={`autostop-chip${silenceSeconds === preset.value ? ' is-selected' : ''}`}
                  aria-pressed={silenceSeconds === preset.value}
                  disabled={!isAutoStopEditable}
                  onClick={() => changeSilence(preset.value)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <label className="autostop-timer-row">
            <span className="autostop-label">Остановить через</span>
            <select
              className="autostop-select"
              aria-label="Таймер автоостановки"
              value={timerSeconds === null ? '' : String(timerSeconds)}
              disabled={!isAutoStopEditable}
              onChange={event => {
                const raw = event.target.value;
                changeTimer(raw ? Number(raw) : null);
              }}
            >
              {TIMER_PRESETS.map(preset => (
                <option key={preset.label} value={preset.value === null ? '' : String(preset.value)}>
                  {preset.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </details>

      {monitorNotice && <p className="small-note autostop-warning" role="status">{monitorNotice}</p>}

      {unfinished && capture && (
        <div className="capture-recovery-note" role="status">
          <p>Найдена незавершённая запись прошлой сессии. Её можно прослушать, скачать WebM или перевести в MP3 ниже, либо сбросить.</p>
          <button type="button" className="text-action" onClick={() => void discardUnfinished()}>Сбросить фрагмент</button>
        </div>
      )}
    </section>

    <section className="capture-card" aria-label="Сохранение и обрезка MP3">
      <div className="capture-card-header">
        <span className="step-badge" aria-hidden="true">2</span>
        <div>
          <h2>Сохранение и обрезка MP3</h2>
          <p className="small-note">После остановки записи готовый файл сразу скачивается на устройство и остаётся здесь для проверки.</p>
        </div>
      </div>

      <div className="capture-options-grid">
        <label className="auto-sync-option trim-option">
          <input
            type="checkbox"
            checked={trimEdges}
            disabled={active || switching}
            onChange={event => void toggleTrimEdges(event.target.checked)}
          />
          <span>
            Обрезать тишину в начале и в конце
            <small className="option-hint">Удаляет паузу до начала речи и после её завершения. Паузы внутри речи не трогаются.</small>
          </span>
        </label>

        <label className="filename-field">
          Название файла (необязательно)
          <div className="filename-input-wrap">
            <input
              type="text"
              value={customName}
              maxLength={140}
              disabled={active}
              onChange={event => handleNameChange(event.target.value)}
              placeholder="По умолчанию: запись-дата"
            />
            <span className="filename-ext">{isWebmActive ? '.webm' : '.mp3'}</span>
          </div>
        </label>
      </div>

      {switching && (
        <p className="publication-status" role="status">
          {trimEdges ? `Обрезаем тишину по краям · ${progress}%` : `Готовим полную версию без обрезки · ${progress}%`}
        </p>
      )}

      {capture && downloadUrl ? (
        <div className="capture-result-box">
          {autoStopMessage && <p className="capture-autostop-reason" role="status">{autoStopMessage}</p>}
          <p className="capture-result-summary" role="status">
            {unfinished
              ? 'Доступен восстановленный фрагмент (WebM).'
              : restored && isWebmActive
              ? 'Восстановлен исходник записи (WebM). Нажмите «Подготовить MP3» или скачайте WebM.'
              : restored
              ? `Восстановлена последняя запись. ${formatTrimSummary(capture.trimSummary, trimEdges)}`
              : savedMessage || formatTrimSummary(capture.trimSummary, trimEdges)}
          </p>
          <audio controls src={downloadUrl} preload="metadata" aria-label="Прослушать записанный звук"/>
          <div className="capture-download-row">
            <a
              className="primary-button download-mp3-button"
              href={downloadUrl}
              download={targetDownloadName || mp3FileName('запись')}
            >
              <Icon name="arrow" size={18}/>
              <span>{isWebmActive ? 'Скачать исходник WebM' : 'Скачать MP3'}</span>
            </a>
            {isWebmActive && (
              <button
                type="button"
                className="upload-button prepare-mp3-button"
                disabled={active || switching}
                onClick={() => void prepareMp3()}
              >
                Подготовить MP3
              </button>
            )}
            <span className="small-note download-filename-hint">{targetDownloadName}</span>
          </div>
          {quotaNotice && <p className="small-note" role="status">{quotaNotice}</p>}
        </div>
      ) : (
        <div className="capture-empty-state">
          <p className="small-note">Запись ещё не выполнена. Нажмите «Записать звук вкладки» выше — готовый MP3 появится здесь автоматически.</p>
        </div>
      )}

      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  </div>;
}
