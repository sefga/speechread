import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVE_SILENCE_RMS,
  SILENCE_PRESETS,
  TIMER_PRESETS,
  attachLiveSilenceMonitor,
  createAutoStopController,
  createSilenceTracker,
  formatAutoStopSummary,
  formatSilenceLabel,
  formatTimerLabel,
} from '../src/lib/auto-stop.ts';

test('Пресеты автостопа и форматирование заголовка спойлера соответствуют спецификации', () => {
  assert.deepEqual(SILENCE_PRESETS.map(p => p.label), ['Выкл', '10 сек', '1 мин', '3 мин']);
  assert.deepEqual(SILENCE_PRESETS.map(p => p.value), [null, 10, 60, 180]);
  assert.equal(TIMER_PRESETS[0]?.value, null);
  assert.equal(TIMER_PRESETS[1]?.label, '15 мин');
  assert.equal(TIMER_PRESETS.at(-1)?.label, '12 ч');
  assert.equal(formatSilenceLabel(10), '10 сек');
  assert.equal(formatSilenceLabel(180), '3 мин');
  assert.equal(formatTimerLabel(5400), '1 ч 30 мин');

  assert.equal(
    formatAutoStopSummary({
      silenceSeconds: null,
      timerSeconds: null,
      remainingTimerSeconds: null,
      isRecording: false,
      formatRemaining: s => `${s}с`,
    }),
    'Автоостановка',
  );

  assert.equal(
    formatAutoStopSummary({
      silenceSeconds: 10,
      timerSeconds: 7200,
      remainingTimerSeconds: 6446,
      isRecording: true,
      formatRemaining: () => '1:47:26',
    }),
    'Автоостановка (тишина 10 сек · осталось 1:47:26)',
  );
});

test('SilenceTracker не срабатывает до появления первого звука и игнорирует короткие импульсы', () => {
  const tracker = createSilenceTracker(60, 0);

  // Долгое ожидание до старта озвучки во вкладке — остановки быть не должно.
  for (let t = 0; t <= 180_000; t += 200) {
    assert.equal(tracker.pushRms(0, 200, t), false);
  }
  assert.equal(tracker.getSnapshot(180_000).hasHeardAudio, false);

  // Короткий щелчок 200 мс (< 300 мс) не должен активировать отслеживание.
  assert.equal(tracker.pushRms(0.2, 200, 180_200), false);
  assert.equal(tracker.pushRms(0, 200, 180_400), false);
  assert.equal(tracker.getSnapshot(180_400).hasHeardAudio, false);

  // Продолжительный слышимый звук (>= 300 мс) активирует защиту.
  assert.equal(tracker.pushRms(LIVE_SILENCE_RMS * 4, 200, 181_000), false);
  assert.equal(tracker.pushRms(LIVE_SILENCE_RMS * 4, 200, 181_200), false);
  assert.equal(tracker.getSnapshot(181_200).hasHeardAudio, true);
});

test('SilenceTracker сбрасывает тишину при возобновлении речи, но не от одиночного щелчка, и срабатывает один раз', () => {
  const tracker = createSilenceTracker(60, 0);
  // Активируем звук.
  tracker.pushRms(0.1, 200, 1000);
  tracker.pushRms(0.1, 200, 1200);

  // Тишина 30 с.
  assert.equal(tracker.pushRms(0, 200, 1400), false);
  assert.equal(tracker.pushRms(0, 200, 31_400), false);
  assert.equal(tracker.getSnapshot(31_400).silentElapsedMs, 30_000);

  // Единичный короткий щелчок (100 мс) не сбрасывает 30 с тишины.
  assert.equal(tracker.pushRms(0.3, 100, 31_500), false);
  assert.equal(tracker.pushRms(0, 200, 31_700), false);
  assert.ok(tracker.getSnapshot(31_700).silentElapsedMs >= 30_000);

  // Возобновление речи (>= 300 мс) полностью обнуляет отсчёт.
  assert.equal(tracker.pushRms(0.1, 200, 40_000), false);
  assert.equal(tracker.pushRms(0.1, 200, 40_200), false);
  assert.equal(tracker.getSnapshot(40_200).silentElapsedMs, 0);

  // Новая тишина доходит до порога ровно при elapsed >= 60_000 мс (устойчиво к редким фоновым тикам).
  assert.equal(tracker.pushRms(0, 200, 50_000), false);
  assert.equal(tracker.pushRms(0, 200, 109_999), false);
  assert.equal(tracker.pushRms(0, 200, 110_000), true);
  // Повторное срабатывание заблокировано.
  assert.equal(tracker.pushRms(0, 200, 120_000), false);
});

test('Включение порога тишины во время замолчавшей записи отсчитывает время от момента включения', () => {
  const tracker = createSilenceTracker(null, 0);
  tracker.pushRms(0.1, 200, 1000);
  tracker.pushRms(0.1, 200, 1200);
  // Тишина идёт 5 минут при выключенной опции.
  assert.equal(tracker.pushRms(0, 200, 301_200), false);

  // Пользователь включает 1 мин на отметке 301_200 — мгновенного стопа нет.
  tracker.setThreshold(60, 301_200);
  assert.equal(tracker.pushRms(0, 200, 301_400), false);
  assert.equal(tracker.pushRms(0, 200, 361_199), false);
  assert.equal(tracker.pushRms(0, 200, 361_200), true);
});

test('SilenceTracker поддерживает быстрый порог 10 секунд после звука', () => {
  const tracker = createSilenceTracker(10, 0);
  tracker.pushRms(0.1, 200, 1000);
  tracker.pushRms(0.1, 200, 1200);

  assert.equal(tracker.pushRms(0, 200, 1400), false);
  assert.equal(tracker.pushRms(0, 200, 11_399), false);
  assert.equal(tracker.pushRms(0, 200, 11_400), true);
});

test('AutoStopController поддерживает изменение таймера на лету, отмену и гонку с тишиной без двойного вызова', () => {
  const reasons: string[] = [];
  const controller = createAutoStopController({
    silenceSeconds: 60,
    timerSeconds: 900,
    nowMs: 1000,
    onTrigger: reason => { reasons.push(reason); },
  });

  assert.equal(controller.getRemainingTimerSeconds(1000), 900);
  assert.equal(controller.tick(451_000), null);
  assert.equal(controller.getRemainingTimerSeconds(451_000), 450);

  // Переносим таймер на 30 мин от текущего момента (451_000 + 1800_000).
  controller.setTimerSeconds(1800, 451_000);
  assert.equal(controller.getRemainingTimerSeconds(451_000), 1800);
  assert.equal(controller.tick(901_000), null);

  // Отменяем таймер, затем включаем 15 мин от 1_000_000.
  controller.setTimerSeconds(null, 950_000);
  assert.equal(controller.getRemainingTimerSeconds(960_000), null);
  controller.setTimerSeconds(900, 1_000_000);

  // Останавливаем по таймеру на 1_900_000 и проверяем, что тишина больше не вызывает повторный onTrigger.
  assert.equal(controller.tick(1_900_000), 'timer');
  assert.equal(controller.tick(2_000_000), null);
  assert.equal(controller.pushRms(0, 200, 2_100_000), null);
  assert.deepEqual(reasons, ['timer']);
});

test('disarm() полностью блокирует последующее срабатывание таймера и тишины', () => {
  const reasons: string[] = [];
  const controller = createAutoStopController({
    silenceSeconds: 60,
    timerSeconds: 900,
    nowMs: 0,
    onTrigger: reason => { reasons.push(reason); },
  });
  controller.pushRms(0.2, 200, 100);
  controller.pushRms(0.2, 200, 300);
  controller.pushRms(0, 200, 500);
  controller.disarm();

  assert.equal(controller.isDisarmed(), true);
  assert.equal(controller.pushRms(0, 200, 120_000), null);
  assert.equal(controller.tick(1_200_000), null);
  assert.deepEqual(reasons, []);
});

test('attachLiveSilenceMonitor безопасно деградирует при отсутствии AudioContext', () => {
  const originalAudioContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  const originalWebkit = Object.getOwnPropertyDescriptor(globalThis, 'webkitAudioContext');
  Reflect.deleteProperty(globalThis, 'AudioContext');
  Reflect.deleteProperty(globalThis, 'webkitAudioContext');

  let unavailable = 0;
  try {
    const handle = attachLiveSilenceMonitor({} as MediaStream, {
      onSample: () => undefined,
      onUnavailable: () => { unavailable++; },
    });
    assert.equal(unavailable, 1);
    assert.doesNotThrow(() => handle.dispose());
  } finally {
    if (originalAudioContext) Object.defineProperty(globalThis, 'AudioContext', originalAudioContext);
    if (originalWebkit) Object.defineProperty(globalThis, 'webkitAudioContext', originalWebkit);
  }
});
