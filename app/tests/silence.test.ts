import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BlobSource, Input, MP3 } from 'mediabunny';
import { detectEdgeSilences, detectSilences, remapCuesAfterSilence, validateSilences } from '../src/lib/silence.ts';
import { removeSilenceToMp3 } from '../src/lib/mp3.ts';

function sampleAudio(): File {
  const rate = 16_000, duration = 6, frames = rate * duration;
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF',0);bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);
  bytes.write('data',36);bytes.writeUInt32LE(frames*2,40);
  for (let index=0;index<frames;index++) {
    const time=index/rate;
    const sound=(time>=0.5&&time<1.5)||(time>=4&&time<5);
    bytes.writeInt16LE(sound ? Math.round(Math.sin(index*440*Math.PI*2/rate)*9000) : 0,44+index*2);
  }
  return new File([bytes],'проверка.wav',{type:'audio/wav'});
}

function edgeSilenceAudio(): File {
  // 0..1.5 с тишина, 1.5..2.5 с речь, 2.5..4.5 с внутренняя пауза (должна сохраниться!), 4.5..5.5 с речь, 5.5..7.5 с тишина.
  const rate = 16_000, duration = 7.5, frames = rate * duration;
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  for (let index = 0; index < frames; index++) {
    const time = index / rate;
    const sound = (time >= 1.5 && time < 2.5) || (time >= 4.5 && time < 5.5);
    bytes.writeInt16LE(sound ? Math.round(Math.sin(index * 440 * Math.PI * 2 / rate) * 9000) : 0, 44 + index * 2);
  }
  return new File([bytes], 'края.wav', { type: 'audio/wav' });
}

function silentAudio(duration = 2): File {
  const rate = 16_000, frames = rate * duration;
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  return new File([bytes], 'тишина.wav', { type: 'audio/wav' });
}

test('Длинная тишина находится по аудио, короткие паузы сохраняются',async()=>{
  const ranges=await detectSilences(sampleAudio(),6);
  assert.equal(ranges.length,1);
  assert.ok(Math.abs(ranges[0].start-1.62)<0.08);
  assert.ok(Math.abs(ranges[0].end-3.88)<0.08);
  const mapped=remapCuesAfterSilence([{word:'первое',start:.5,end:1.5},{word:'второе',start:4,end:5}],ranges,6);
  assert.equal(mapped.cues[0].start,.5);
  assert.ok(Math.abs(mapped.cues[1].start-(4-(ranges[0].end-ranges[0].start)))<0.001);
  assert.ok(mapped.duration<4);
});

test('Удаление пауз создаёт MP3 с сокращённой длительностью',async()=>{
  const source=sampleAudio();
  const ranges=await detectSilences(source,6);
  const file=await removeSilenceToMp3(source,source.name,ranges,6);
  assert.equal(file.type,'audio/mpeg');assert.ok(file.size>0);
  const input=new Input({source:new BlobSource(file),formats:[MP3]});
  try {assert.ok(Math.abs(await input.computeDuration()-(6-(ranges[0].end-ranges[0].start)))<0.12);}
  finally {input.dispose();}
});

test('Обрезка краёв удаляет тишину в начале и конце, но сохраняет внутренние паузы', async () => {
  const source = edgeSilenceAudio();
  const edge = await detectEdgeSilences(source);
  assert.equal(edge.allSilent, false);
  assert.equal(edge.ranges.length, 2);
  assert.equal(edge.ranges[0].start, 0);
  assert.ok(Math.abs(edge.leadingTrimmed - 1.42) < 0.08);
  assert.ok(Math.abs(edge.trailingTrimmed - 1.92) < 0.08);
  const file = await removeSilenceToMp3(source, source.name, edge.ranges, edge.duration);
  assert.equal(file.type, 'audio/mpeg');
  const input = new Input({ source: new BlobSource(file), formats: [MP3] });
  try {
    // Из 7.5 с вырезаны ~1.42 с в начале и ~1.92 с в конце → остаётся ~4.16 с (включая внутреннюю паузу 2 с).
    const outDuration = await input.computeDuration();
    assert.ok(Math.abs(outDuration - (7.5 - edge.leadingTrimmed - edge.trailingTrimmed)) < 0.15);
    assert.ok(outDuration > 3.8);
  } finally { input.dispose(); }
});

test('Полностью тихий файл не вырезается до нуля и помечается allSilent', async () => {
  const edge = await detectEdgeSilences(silentAudio());
  assert.equal(edge.allSilent, true);
  assert.deepEqual(edge.ranges, []);
  assert.equal(edge.leadingTrimmed, 0);
  assert.equal(edge.trailingTrimmed, 0);
});

test('Нельзя удалить целое слово или использовать повреждённые интервалы',()=>{
  assert.throws(()=>remapCuesAfterSilence([{word:'слово',start:2,end:3}],[{start:1,end:4}],6),/синхронизацию/u);
  assert.throws(()=>validateSilences([{start:2,end:3},{start:2.5,end:4}],6),/паузы|пауз/u);
});

test('Длинная запись (>25 с) точно обрезает тишину только по краям, сохраняя длинную внутреннюю паузу', async () => {
  const rate = 16_000, duration = 40, frames = rate * duration;
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  for (let index = 0; index < frames; index++) {
    const time = index / rate;
    // 0..2 с тишина, 2..12 с речь, 12..25 с длинная внутренняя пауза, 25..37 с речь, 37..40 с тишина.
    const sound = (time >= 2 && time < 12) || (time >= 25 && time < 37);
    bytes.writeInt16LE(sound ? Math.round(Math.sin(index * 440 * Math.PI * 2 / rate) * 9000) : 0, 44 + index * 2);
  }
  const source = new File([bytes], 'длинная.wav', { type: 'audio/wav' });
  const edge = await detectEdgeSilences(source);
  assert.equal(edge.allSilent, false);
  assert.equal(edge.ranges.length, 2);
  assert.ok(Math.abs(edge.leadingTrimmed - 1.92) < 0.08);
  assert.ok(Math.abs(edge.trailingTrimmed - 2.92) < 0.08);
  const file = await removeSilenceToMp3(source, source.name, edge.ranges, edge.duration);
  const input = new Input({ source: new BlobSource(file), formats: [MP3] });
  try {
    const outDuration = await input.computeDuration();
    assert.ok(Math.abs(outDuration - (40 - edge.leadingTrimmed - edge.trailingTrimmed)) < 0.2);
    assert.ok(outDuration > 34.5);
  } finally { input.dispose(); }
});
