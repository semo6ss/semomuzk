export type ScaleId =
  | 'hijaz'
  | 'bayati'
  | 'rast'
  | 'kurd'
  | 'saba'
  | 'minor'
  | 'major';

export type RhythmId = 'maqsum' | 'baladi' | 'sheila' | 'lofi' | 'cinematic' | 'pop';

export type InstrumentId = 'oud' | 'qanun' | 'nay' | 'strings' | 'piano' | 'synth';

export type MoodId = 'sad' | 'jurooh' | 'romantic' | 'energetic' | 'sheilat' | 'airy';

export type DialectId = 'fusha' | 'gulf' | 'saudi' | 'egyptian' | 'yemeni' | 'en';

export interface AiMusicArrangement {
  title?: string;
  summary?: string;
  chordDegrees?: number[];
  melodyPattern?: number[];
}

export interface MusicParams {
  prompt: string;
  scale: ScaleId;
  rhythm: RhythmId;
  instrument: InstrumentId;
  mood: MoodId;
  dialect: DialectId;
  bpm: number;
  echoAmount: number; // 0 to 1
  emotionDepth: number; // 0 to 1 ("إحساس قوي صافي")
  durationSec: number;
  aiArrangement?: AiMusicArrangement;
}

export interface GeneratedMusicResult {
  wavBlob: Blob;
  wavUrl: string;
  scale: ScaleId;
  rhythm: RhythmId;
  instrument: InstrumentId;
  mood: MoodId;
  dialect: DialectId;
  bpm: number;
  echoAmount: number;
  emotionDepth: number;
  durationSec: number;
}

// Semitone offsets from root (approximating microtonal Arabic maqamat)
const SCALE_INTERVALS: Record<ScaleId, number[]> = {
  hijaz: [0, 1, 4, 5, 7, 8, 10, 12],
  bayati: [0, 1.5, 3, 5, 7, 8, 10, 12],
  rast: [0, 2, 3.5, 5, 7, 9, 10.5, 12],
  kurd: [0, 1, 3, 5, 7, 8, 10, 12],
  saba: [0, 1.5, 3, 4, 7, 8, 10, 12], // Iconic Arabic maqam for deep sadness & jurooh
  minor: [0, 2, 3, 5, 7, 8, 10, 12],
  major: [0, 2, 4, 5, 7, 9, 11, 12],
};

const SCALE_ROOTS: Record<ScaleId, number> = {
  hijaz: 146.83, // D3
  bayati: 146.83, // D3
  rast: 130.81, // C3
  kurd: 164.81, // E3
  saba: 146.83, // D3
  minor: 110.0, // A2
  major: 130.81, // C3
};

export const MOOD_PRESETS: Record<
  MoodId,
  {
    scale: ScaleId;
    rhythm: RhythmId;
    instrument: InstrumentId;
    bpm: number;
    echoAmount: number;
    emotionDepth: number;
  }
> = {
  sad: { scale: 'kurd', rhythm: 'lofi', instrument: 'oud', bpm: 72, echoAmount: 0.72, emotionDepth: 0.92 },
  jurooh: { scale: 'saba', rhythm: 'baladi', instrument: 'oud', bpm: 66, echoAmount: 0.84, emotionDepth: 1.0 },
  romantic: { scale: 'bayati', rhythm: 'lofi', instrument: 'strings', bpm: 82, echoAmount: 0.65, emotionDepth: 0.88 },
  energetic: { scale: 'rast', rhythm: 'maqsum', instrument: 'qanun', bpm: 120, echoAmount: 0.36, emotionDepth: 0.78 },
  sheilat: { scale: 'hijaz', rhythm: 'sheila', instrument: 'oud', bpm: 110, echoAmount: 0.74, emotionDepth: 0.9 },
  airy: { scale: 'bayati', rhythm: 'lofi', instrument: 'nay', bpm: 68, echoAmount: 0.9, emotionDepth: 0.95 },
};

export const DIALECT_PRESETS: Record<
  DialectId,
  {
    scale: ScaleId;
    rhythm: RhythmId;
    instrument: InstrumentId;
    mood: MoodId;
    bpm: number;
    echoAmount: number;
    emotionDepth: number;
  }
> = {
  fusha: { scale: 'hijaz', rhythm: 'cinematic', instrument: 'strings', mood: 'romantic', bpm: 78, echoAmount: 0.72, emotionDepth: 0.9 },
  gulf: { scale: 'bayati', rhythm: 'sheila', instrument: 'oud', mood: 'sheilat', bpm: 100, echoAmount: 0.72, emotionDepth: 0.9 },
  saudi: { scale: 'saba', rhythm: 'sheila', instrument: 'oud', mood: 'jurooh', bpm: 104, echoAmount: 0.78, emotionDepth: 0.95 },
  egyptian: { scale: 'rast', rhythm: 'maqsum', instrument: 'oud', mood: 'romantic', bpm: 94, echoAmount: 0.56, emotionDepth: 0.86 },
  yemeni: { scale: 'bayati', rhythm: 'baladi', instrument: 'oud', mood: 'sad', bpm: 86, echoAmount: 0.76, emotionDepth: 0.95 },
  en: { scale: 'minor', rhythm: 'pop', instrument: 'piano', mood: 'romantic', bpm: 92, echoAmount: 0.52, emotionDepth: 0.82 },
};

function noteFreq(root: number, semitones: number): number {
  return root * Math.pow(2, semitones / 12);
}

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRng(seed: number): () => number {
  let s = seed || 123456789;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function inferMusicParamsFromPrompt(params: MusicParams): MusicParams {
  const lower = params.prompt.toLowerCase();
  let { scale, rhythm, instrument, mood, dialect, bpm, echoAmount, emotionDepth } = params;

  // Dialect detection
  if (/يمني|صنعاني|حضرمي|يماني|yemeni|sanaa/.test(lower)) {
    dialect = 'yemeni';
  } else if (/سعودي|نجدي|حجازي|saudi/.test(lower)) {
    dialect = 'saudi';
  } else if (/خليجي|gulf|khaleeji/.test(lower)) {
    dialect = 'gulf';
  } else if (/مصري|صعيدي|egyptian/.test(lower)) {
    dialect = 'egyptian';
  } else if (/فصيح|فصحى|classical|fusha/.test(lower)) {
    dialect = 'fusha';
  } else if (/english|انقليزي|انجليزي/.test(lower)) {
    dialect = 'en';
  }

  // Mood detection
  if (/جروح|مجروح|الم|ألم|فراق|جرح|heartbreak|wound/.test(lower)) {
    mood = 'jurooh';
    const p = MOOD_PRESETS.jurooh;
    scale = p.scale;
    rhythm = p.rhythm;
    bpm = p.bpm;
    echoAmount = Math.max(echoAmount, p.echoAmount);
    emotionDepth = Math.max(emotionDepth, p.emotionDepth);
  } else if (/شيلات|شيله|شيلة|sheilat|sheila/.test(lower)) {
    mood = 'sheilat';
    const p = MOOD_PRESETS.sheilat;
    scale = p.scale;
    rhythm = p.rhythm;
    bpm = p.bpm;
    echoAmount = Math.max(echoAmount, p.echoAmount);
    emotionDepth = Math.max(emotionDepth, p.emotionDepth);
  } else if (/حزين|حزن|دموع|بكاء|sad|melanchol/.test(lower)) {
    mood = 'sad';
    const p = MOOD_PRESETS.sad;
    scale = p.scale;
    rhythm = p.rhythm;
    bpm = p.bpm;
    echoAmount = Math.max(echoAmount, p.echoAmount);
    emotionDepth = Math.max(emotionDepth, p.emotionDepth);
  } else if (/رومانسي|حب|عشق|romantic|love/.test(lower)) {
    mood = 'romantic';
    const p = MOOD_PRESETS.romantic;
    scale = p.scale;
    rhythm = p.rhythm;
    bpm = p.bpm;
    echoAmount = Math.max(echoAmount, p.echoAmount);
  } else if (/حماسي|حماس|طرب|دبكة|energetic|hype|upbeat/.test(lower)) {
    mood = 'energetic';
    const p = MOOD_PRESETS.energetic;
    scale = p.scale;
    rhythm = p.rhythm;
    bpm = p.bpm;
  } else if (/هفا|هفو|هادئ|نسيم|ناعم|airy|ambient|soft|chill/.test(lower)) {
    mood = 'airy';
    const p = MOOD_PRESETS.airy;
    scale = p.scale;
    rhythm = p.rhythm;
    bpm = p.bpm;
    echoAmount = Math.max(echoAmount, p.echoAmount);
    emotionDepth = Math.max(emotionDepth, p.emotionDepth);
  }

  // Strong pure emotion detection ("إحساس قوي صافي")
  if (/احساس|إحساس|صافي|قوي|شجي|روح|عميق|soul|emotional|pure|deep/.test(lower)) {
    emotionDepth = Math.max(emotionDepth, 0.96);
    echoAmount = Math.max(echoAmount, 0.72);
  }

  // Instrument detection
  if (/عود|oud/.test(lower)) instrument = 'oud';
  else if (/قانون|qanun/.test(lower)) instrument = 'qanun';
  else if (/ناي|فلوت|nay|flute/.test(lower)) instrument = 'nay';
  else if (/كمان|وتريات|violin|strings/.test(lower)) instrument = 'strings';
  else if (/بيانو|piano/.test(lower)) instrument = 'piano';
  else if (/سينث|synth|electronic/.test(lower)) instrument = 'synth';

  // Scale overrides
  if (/صبا|saba/.test(lower)) scale = 'saba';
  else if (/حجاز|hijaz/.test(lower)) scale = 'hijaz';
  else if (/بيات|bayati/.test(lower)) scale = 'bayati';
  else if (/راست|rast/.test(lower)) scale = 'rast';
  else if (/كورد|kurd/.test(lower)) scale = 'kurd';

  if (/صدى|echo|reverb|ارتداد/.test(lower)) {
    echoAmount = Math.max(echoAmount, 0.85);
  }

  return {
    ...params,
    scale,
    rhythm,
    instrument,
    mood,
    dialect,
    bpm,
    echoAmount,
    emotionDepth,
  };
}

function encodeAudioBufferToWav(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i] ?? 0));
      view.setInt16(
        offset,
        sample < 0 ? sample * 0x8000 : sample * 0x7fff,
        true,
      );
      offset += 2;
    }
  }
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

// Smooth, crystal-clear hall/desert reverb impulse with subtle pre-delay and filtered tail
function createReverbImpulse(
  ctx: OfflineAudioContext,
  durationSec: number,
  decay: number,
): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  const preDelaySamples = Math.floor(ctx.sampleRate * 0.022);

  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let lpState = 0;
    for (let i = preDelaySamples; i < length; i++) {
      const norm = (i - preDelaySamples) / Math.max(1, length - preDelaySamples);
      const env = Math.pow(1 - norm, decay) * Math.min(1, (i - preDelaySamples) / (ctx.sampleRate * 0.03));
      const white = Math.random() * 2 - 1;
      // Gentle one-pole lowpass smooths noise into a warm, pure acoustic tail
      lpState = lpState * 0.72 + white * 0.28;
      data[i] = lpState * env;
    }
  }
  return impulse;
}

function scheduleInstrumentNote(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  noiseBuffer: AudioBuffer,
  instrument: InstrumentId,
  freq: number,
  time: number,
  duration: number,
  volume: number,
  arabicOrnament: boolean,
  emotionDepth: number,
): void {
  const vibratoStrength = 0.004 + emotionDepth * 0.014;

  if (instrument === 'nay') {
    // Pure, breathy Arabic Ney flute with delayed emotional vibrato
    const osc = ctx.createOscillator();
    const harm = ctx.createOscillator();
    const harmGain = ctx.createGain();
    osc.type = 'sine';
    harm.type = 'triangle';
    osc.frequency.setValueAtTime(freq, time);
    harm.frequency.setValueAtTime(freq * 2, time);
    harmGain.gain.value = 0.1;

    if (arabicOrnament) {
      const slideStart = freq * (emotionDepth > 0.75 ? 0.945 : 0.965);
      osc.frequency.setValueAtTime(slideStart, time);
      osc.frequency.exponentialRampToValueAtTime(freq, time + 0.11);
      harm.frequency.setValueAtTime(slideStart * 2, time);
      harm.frequency.exponentialRampToValueAtTime(freq * 2, time + 0.11);
    }

    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = 5.0;
    lfoGain.gain.setValueAtTime(0, time);
    lfoGain.gain.linearRampToValueAtTime(freq * vibratoStrength, time + Math.min(0.28, duration * 0.4));
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    const breath = ctx.createBufferSource();
    breath.buffer = noiseBuffer;
    const breathFilter = ctx.createBiquadFilter();
    breathFilter.type = 'bandpass';
    breathFilter.frequency.setValueAtTime(Math.min(3200, freq * 1.9), time);
    breathFilter.Q.value = 6.5;
    const breathGain = ctx.createGain();
    breathGain.gain.setValueAtTime(0.0001, time);
    breathGain.gain.linearRampToValueAtTime(volume * 0.18, time + 0.12);
    breathGain.gain.exponentialRampToValueAtTime(0.0001, time + duration + 0.18);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(volume * 0.95, time + 0.12);
    gain.gain.setValueAtTime(volume * 0.86, Math.max(time + 0.16, time + duration * 0.72));
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration + 0.22);

    osc.connect(gain);
    harm.connect(harmGain);
    harmGain.connect(gain);
    breath.connect(breathFilter);
    breathFilter.connect(breathGain);
    breathGain.connect(dest);
    gain.connect(dest);

    osc.start(time);
    harm.start(time);
    lfo.start(time);
    breath.start(time);
    osc.stop(time + duration + 0.24);
    harm.stop(time + duration + 0.24);
    lfo.stop(time + duration + 0.24);
    breath.stop(time + duration + 0.24);
    return;
  }

  if (instrument === 'strings') {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(2600, freq * 3.6), time);
    filter.frequency.linearRampToValueAtTime(Math.min(3200, freq * 4.4), time + duration * 0.45);
    filter.frequency.linearRampToValueAtTime(Math.max(450, freq * 2.1), time + duration + 0.35);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(volume * 0.52, time + 0.22);
    gain.gain.setValueAtTime(volume * 0.48, Math.max(time + 0.25, time + duration * 0.75));
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration + 0.42);

    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = 5.4;
    lfoGain.gain.setValueAtTime(0, time);
    lfoGain.gain.linearRampToValueAtTime(freq * vibratoStrength * 0.65, time + 0.22);
    lfo.connect(lfoGain);

    filter.connect(gain);
    gain.connect(dest);

    for (const detune of [-6, 0, 6]) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, time);
      osc.detune.value = detune;
      lfoGain.connect(osc.frequency);
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + duration + 0.46);
    }
    lfo.start(time);
    lfo.stop(time + duration + 0.46);
    return;
  }

  if (instrument === 'qanun') {
    // Shimmering double-course plucked zither with silky decay
    for (const detune of [-3.5, 3.5]) {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const lp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, time);
      osc.detune.value = detune;

      filter.type = 'highpass';
      filter.frequency.value = Math.max(200, freq * 0.65);

      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(Math.min(4800, freq * 7), time);
      lp.frequency.exponentialRampToValueAtTime(Math.max(600, freq * 1.8), time + Math.min(duration * 1.1, 0.9));

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(volume * 0.52, time + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0004, time + Math.min(duration * 1.25, 1.05));
      osc.connect(filter);
      filter.connect(lp);
      lp.connect(gain);
      gain.connect(dest);
      osc.start(time);
      osc.stop(time + Math.min(duration * 1.3, 1.1));
    }
    return;
  }

  if (instrument === 'piano') {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(freq, time);
    osc2.frequency.setValueAtTime(freq * 2, time);
    const o2Gain = ctx.createGain();
    o2Gain.gain.value = 0.22;

    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(4200, freq * 6), time);
    lp.frequency.exponentialRampToValueAtTime(Math.max(380, freq * 1.4), time + duration * 1.3);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(volume * 0.88, time + 0.009);
    gain.gain.exponentialRampToValueAtTime(0.0004, time + duration * 1.55);

    osc1.connect(lp);
    osc2.connect(o2Gain);
    o2Gain.connect(lp);
    lp.connect(gain);
    gain.connect(dest);
    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + duration * 1.6);
    osc2.stop(time + duration * 1.6);
    return;
  }

  if (instrument === 'synth') {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, time);
    osc2.frequency.setValueAtTime(freq * 0.5, time);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(3600, freq * 5.2), time);
    filter.frequency.exponentialRampToValueAtTime(Math.max(280, freq * 1.25), time + duration);
    filter.Q.value = 2.4;

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(volume * 0.48, time + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0004, time + duration * 1.25);

    osc1.connect(filter);
    const g2 = ctx.createGain();
    g2.gain.value = 0.24;
    osc2.connect(g2);
    g2.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + duration * 1.3);
    osc2.stop(time + duration * 1.3);
    return;
  }

  // Default: Pure Soulful Oud (العود) — warm wooden body resonance + double course + sympathetic shimmer + emotional slide & vibrato
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const oscSymp = ctx.createOscillator();
  const bodyFilter = ctx.createBiquadFilter();
  const warmTilt = ctx.createBiquadFilter();
  const lpFilter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc1.type = 'sawtooth';
  osc2.type = 'triangle';
  oscSymp.type = 'sine';
  osc1.frequency.setValueAtTime(freq, time);
  osc2.frequency.setValueAtTime(freq * 1.0028, time);
  oscSymp.frequency.setValueAtTime(freq * 0.5, time);

  if (arabicOrnament) {
    const startRatio = emotionDepth > 0.72 ? 0.942 : 0.96;
    osc1.frequency.setValueAtTime(freq * startRatio, time);
    osc1.frequency.exponentialRampToValueAtTime(freq, time + 0.075);
    osc2.frequency.setValueAtTime(freq * (startRatio + 0.003), time);
    osc2.frequency.exponentialRampToValueAtTime(freq * 1.0028, time + 0.075);
  }

  // Expressive emotional vibrato on sustained Oud phrases
  const lfo = ctx.createOscillator();
  const lfoGain = ctx.createGain();
  lfo.frequency.value = 4.9;
  lfoGain.gain.setValueAtTime(0, time);
  lfoGain.gain.linearRampToValueAtTime(
    freq * vibratoStrength * 0.55,
    time + Math.min(0.24, duration * 0.45),
  );
  lfo.connect(lfoGain);
  lfoGain.connect(osc1.frequency);
  lfoGain.connect(osc2.frequency);

  // Resonant wooden belly of the Oud
  bodyFilter.type = 'peaking';
  bodyFilter.frequency.value = 300;
  bodyFilter.Q.value = 1.5;
  bodyFilter.gain.value = 5.5;

  // Trim brittle high-mid buzz for pure warm tone ("صافي")
  warmTilt.type = 'peaking';
  warmTilt.frequency.value = 2600;
  warmTilt.Q.value = 1.6;
  warmTilt.gain.value = -3.0;

  lpFilter.type = 'lowpass';
  lpFilter.Q.value = 1.4;
  lpFilter.frequency.setValueAtTime(Math.min(3200, freq * 4.8), time);
  lpFilter.frequency.exponentialRampToValueAtTime(Math.max(240, freq * 1.25), time + duration * 0.85);

  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.linearRampToValueAtTime(volume, time + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0005, time + duration * 1.32);

  osc1.connect(bodyFilter);
  const o2Gain = ctx.createGain();
  o2Gain.gain.value = 0.5;
  osc2.connect(o2Gain);
  o2Gain.connect(bodyFilter);

  const sympGain = ctx.createGain();
  sympGain.gain.value = 0.12 + emotionDepth * 0.08;
  oscSymp.connect(sympGain);
  sympGain.connect(gain);

  bodyFilter.connect(warmTilt);
  warmTilt.connect(lpFilter);
  lpFilter.connect(gain);
  gain.connect(dest);

  osc1.start(time);
  osc2.start(time);
  oscSymp.start(time);
  lfo.start(time);
  const stopAt = time + duration * 1.38 + 0.05;
  osc1.stop(stopAt);
  osc2.stop(stopAt);
  oscSymp.stop(stopAt);
  lfo.stop(stopAt);
}

function schedulePadChord(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  freqs: number[],
  time: number,
  duration: number,
  volume: number,
): void {
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(520, time);
  filter.frequency.linearRampToValueAtTime(860, time + duration * 0.5);
  filter.frequency.linearRampToValueAtTime(460, time + duration);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.linearRampToValueAtTime(volume, time + 0.55);
  gain.gain.setValueAtTime(volume * 0.88, Math.max(time + 0.6, time + duration - 0.7));
  gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

  filter.connect(gain);
  gain.connect(dest);

  for (const f of freqs) {
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(f, time);
    osc.detune.setValueAtTime(-4, time);
    osc.connect(filter);
    osc.start(time);
    osc.stop(time + duration + 0.12);
  }
}

function scheduleBass(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  freq: number,
  time: number,
  duration: number,
  volume: number,
): void {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, time);
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(190, time);

  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.linearRampToValueAtTime(volume, time + 0.035);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(dest);

  osc.start(time);
  osc.stop(time + duration + 0.06);
}

function scheduleDum(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  time: number,
  volume: number,
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(132, time);
  osc.frequency.exponentialRampToValueAtTime(46, time + 0.17);
  gain.gain.setValueAtTime(volume, time);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.3);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(time);
  osc.stop(time + 0.32);
}

function scheduleClapOrTek(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  noiseBuffer: AudioBuffer,
  time: number,
  volume: number,
  isClap: boolean,
): void {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(isClap ? 1380 : 2300, time);
  filter.Q.setValueAtTime(isClap ? 1.1 : 2.2, time);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(volume, time);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + (isClap ? 0.12 : 0.06));
  src.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  src.start(time);
  src.stop(time + (isClap ? 0.14 : 0.075));
}

const RHYTHM_PATTERNS: Record<RhythmId, { dum: number[]; tek: number[]; clap?: boolean }> = {
  maqsum: { dum: [0, 3, 4], tek: [1, 2, 6, 7] },
  baladi: { dum: [0, 1, 4], tek: [3, 6, 7] },
  sheila: { dum: [0, 2, 4, 5], tek: [2, 6], clap: true },
  lofi: { dum: [0, 5], tek: [2, 6] },
  cinematic: { dum: [0, 4, 6], tek: [3, 7] },
  pop: { dum: [0, 2, 4, 6], tek: [2, 6, 7], clap: true },
};

export async function generateFreeMusicWav(
  rawParams: MusicParams,
): Promise<GeneratedMusicResult> {
  const params = inferMusicParamsFromPrompt(rawParams);
  const echo = Math.max(0, Math.min(1, params.echoAmount));
  const emotion = Math.max(0, Math.min(1, params.emotionDepth));
  const sampleRate = 44100;
  const durationSec = Math.max(8, Math.min(60, params.durationSec));
  const length = Math.ceil(sampleRate * durationSec);
  const ctx = new OfflineAudioContext(2, length, sampleRate);

  const scaleNotes = SCALE_INTERVALS[params.scale];
  const root = SCALE_ROOTS[params.scale];
  const rng = makeRng(
    hashSeed(
      `${params.prompt}:${params.dialect}:${params.scale}:${params.instrument}:${params.mood}:${params.bpm}`,
    ),
  );

  // Crystal-clear mastering chain ("صافي"): HPF -> Warm Body -> De-harsh -> Air Shelf -> Smooth Compressor
  const masterGain = ctx.createGain();
  masterGain.gain.setValueAtTime(0.001, 0);
  masterGain.gain.linearRampToValueAtTime(0.78, 0.35);
  masterGain.gain.setValueAtTime(0.78, Math.max(0.7, durationSec - 1.8));
  masterGain.gain.linearRampToValueAtTime(0.001, durationSec);

  const masterHpf = ctx.createBiquadFilter();
  masterHpf.type = 'highpass';
  masterHpf.frequency.value = 55;

  const masterWarmth = ctx.createBiquadFilter();
  masterWarmth.type = 'peaking';
  masterWarmth.frequency.value = 230;
  masterWarmth.Q.value = 1.0;
  masterWarmth.gain.value = 2.4;

  const masterDeHarsh = ctx.createBiquadFilter();
  masterDeHarsh.type = 'peaking';
  masterDeHarsh.frequency.value = 3200;
  masterDeHarsh.Q.value = 1.8;
  masterDeHarsh.gain.value = -2.2;

  const masterAir = ctx.createBiquadFilter();
  masterAir.type = 'highshelf';
  masterAir.frequency.value = 6500;
  masterAir.gain.value = 2.2;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.knee.value = 12;
  compressor.ratio.value = 2.8;
  compressor.attack.value = 0.015;
  compressor.release.value = 0.22;

  masterGain.connect(masterHpf);
  masterHpf.connect(masterWarmth);
  masterWarmth.connect(masterDeHarsh);
  masterDeHarsh.connect(masterAir);
  masterAir.connect(compressor);
  compressor.connect(ctx.destination);

  // Noise buffer shared by Nay breath + percussion
  const noiseBuffer = ctx.createBuffer(1, sampleRate * 0.6, sampleRate);
  const noiseData = noiseBuffer.getChannelData(0);
  for (let i = 0; i < noiseData.length; i++) {
    noiseData[i] = Math.random() * 2 - 1;
  }

  // Melody bus -> clean dry + wide ping-pong stereo echo + filtered lush reverb
  const melodyBus = ctx.createGain();
  melodyBus.gain.value = 0.94;
  melodyBus.connect(masterGain);

  const beatDur = 60 / params.bpm;
  if (echo > 0.02) {
    // Stereo wide dual-tap feedback delay with clean HPF/LPF filtering
    const delayL = ctx.createDelay(1.5);
    const delayR = ctx.createDelay(1.5);
    const baseDelay = Math.min(
      0.82,
      beatDur * (params.mood === 'jurooh' || params.mood === 'sheilat' ? 0.75 : 0.5),
    );
    delayL.delayTime.value = baseDelay;
    delayR.delayTime.value = Math.min(0.95, baseDelay * 1.18);

    const delayHpf = ctx.createBiquadFilter();
    delayHpf.type = 'highpass';
    delayHpf.frequency.value = 280;

    const delayTone = ctx.createBiquadFilter();
    delayTone.type = 'lowpass';
    delayTone.frequency.value = 2800;

    const feedback = ctx.createGain();
    feedback.gain.value = Math.min(0.64, 0.2 + echo * 0.4);

    const merger = ctx.createChannelMerger(2);
    const delayWet = ctx.createGain();
    delayWet.gain.value = echo * 0.42;

    melodyBus.connect(delayHpf);
    delayHpf.connect(delayTone);
    delayTone.connect(delayL);
    delayTone.connect(delayR);
    delayL.connect(feedback);
    feedback.connect(delayR);
    delayL.connect(merger, 0, 0);
    delayR.connect(merger, 0, 1);
    merger.connect(delayWet);
    delayWet.connect(masterGain);

    // Clean high-passed hall/desert reverb so low frequencies never get muddy
    const reverbHpf = ctx.createBiquadFilter();
    reverbHpf.type = 'highpass';
    reverbHpf.frequency.value = 260;

    const convolver = ctx.createConvolver();
    convolver.buffer = createReverbImpulse(ctx, 1.6 + echo * 2.4, 2.3);
    const reverbWet = ctx.createGain();
    reverbWet.gain.value = echo * 0.58;

    melodyBus.connect(reverbHpf);
    reverbHpf.connect(convolver);
    convolver.connect(reverbWet);
    reverbWet.connect(masterGain);
  }

  const eighth = beatDur / 2;
  const barDur = beatDur * 4;
  const totalBars = Math.ceil(durationSec / barDur);
  const pattern = RHYTHM_PATTERNS[params.rhythm];
  const isArabicScale =
    params.scale === 'hijaz' ||
    params.scale === 'bayati' ||
    params.scale === 'rast' ||
    params.scale === 'kurd' ||
    params.scale === 'saba';

  const aiChords = params.aiArrangement?.chordDegrees;
  const chordDegrees =
    Array.isArray(aiChords) && aiChords.length >= 4
      ? aiChords.slice(0, 4).map((d) => Math.max(0, Math.min(scaleNotes.length - 1, d)))
      : params.mood === 'sad' || params.mood === 'jurooh'
        ? [0, 0, 3, 2]
        : params.dialect === 'yemeni'
          ? [0, 2, 3, 0]
          : params.mood === 'sheilat' || params.dialect === 'saudi'
            ? [0, 4, 3, 0]
            : [0, 3, 4, 0];

  // Expressive call-and-response melody arcs (uses Gemini AI melody motif when supplied)
  const riseArc = [0, 2, 3, 4, 5, 4, 3, 2];
  const fallArc = [4, 3, 2, 3, 1, 2, 0, 0];
  const aiMelody = params.aiArrangement?.melodyPattern;
  const motifBase =
    Array.isArray(aiMelody) && aiMelody.length >= 8
      ? aiMelody.slice(0, 8).map((n) => Math.max(0, Math.min(scaleNotes.length - 1, n)))
      : params.mood === 'jurooh' || params.mood === 'sad'
        ? [3, 4, 2, 3, 1, 2, 0, 0]
        : riseArc;

  const noteDensity =
    params.mood === 'airy' || params.mood === 'jurooh'
      ? 0.58
      : params.mood === 'sad'
        ? 0.66
        : 0.8;

  for (let bar = 0; bar < totalBars; bar++) {
    const barStart = bar * barDur;
    if (barStart >= durationSec - 0.1) break;

    const deg = chordDegrees[bar % chordDegrees.length];
    const chordRootSemi = scaleNotes[deg] ?? 0;
    const thirdSemi = scaleNotes[(deg + 2) % scaleNotes.length] ?? 4;
    const fifthSemi = scaleNotes[(deg + 4) % scaleNotes.length] ?? 7;

    // Silky harmonic drone/pad
    schedulePadChord(
      ctx,
      params.mood === 'airy' || params.mood === 'sheilat' ? melodyBus : masterGain,
      [
        noteFreq(root, chordRootSemi),
        noteFreq(root, thirdSemi),
        noteFreq(root, fifthSemi),
      ],
      barStart,
      Math.min(barDur, durationSec - barStart),
      params.mood === 'jurooh' ? 0.12 : 0.095,
    );

    // Pure warm bass foundation
    if (params.mood !== 'airy') {
      scheduleBass(ctx, masterGain, noteFreq(root * 0.5, chordRootSemi), barStart, beatDur * 2.1, 0.25);
      if (barStart + beatDur * 2 < durationSec && params.mood !== 'sad') {
        scheduleBass(
          ctx,
          masterGain,
          noteFreq(root * 0.5, fifthSemi),
          barStart + beatDur * 2,
          beatDur * 1.85,
          0.2,
        );
      }
    }

    // Soft, clean percussion balance
    const percGain =
      params.mood === 'airy'
        ? 0.0
        : params.mood === 'jurooh' || params.mood === 'sad'
          ? 0.48
          : 0.9;

    if (percGain > 0) {
      for (let step = 0; step < 8; step++) {
        const t = barStart + step * eighth;
        if (t >= durationSec - 0.05) break;
        if (pattern.dum.includes(step)) {
          scheduleDum(ctx, masterGain, t, (step === 0 ? 0.3 : 0.2) * percGain);
        }
        if (pattern.tek.includes(step)) {
          scheduleClapOrTek(
            ctx,
            masterGain,
            noiseBuffer,
            t,
            (pattern.clap ? 0.12 : 0.08) * percGain,
            Boolean(pattern.clap),
          );
        }
      }
    }

    // Expressive lead melody with dynamic phrasing swells & call-and-response contour
    const activeArc = bar % 4 === 2 ? riseArc : bar % 4 === 3 ? fallArc : motifBase;
    for (let step = 0; step < 8; step++) {
      const t = barStart + step * eighth;
      if (t >= durationSec - 0.15) break;

      // Phrase peaks always sing out clearly for strong emotion
      const isPeak = step === 0 || step === 4;
      const playChance = isPeak ? 0.92 : step % 2 === 0 ? noteDensity : noteDensity * 0.48;
      if (rng() > playChance) continue;

      let idx = activeArc[step] ?? 0;
      if (bar % 2 === 1 && !isPeak && rng() > 0.55) {
        idx = Math.max(0, Math.min(scaleNotes.length - 1, idx + (rng() > 0.5 ? 1 : -1)));
      }
      const octaveMul =
        params.instrument === 'nay' ? 2 : bar % 4 === 2 && step >= 2 ? 2 : 1;
      const semi = scaleNotes[idx] ?? 0;
      const freq = noteFreq(root * 2 * octaveMul, semi);

      const dur =
        isPeak || params.mood === 'jurooh' || params.mood === 'airy' || params.instrument === 'nay' || params.instrument === 'strings'
          ? eighth * (2.6 + emotion * 0.9)
          : step % 2 === 0
            ? eighth * 2.0
            : eighth * 1.3;

      const swell = isPeak ? 1.15 : 0.9;
      scheduleInstrumentNote(
        ctx,
        melodyBus,
        noiseBuffer,
        params.instrument,
        freq,
        t,
        dur,
        (0.17 + rng() * 0.05) * swell,
        isArabicScale && (isPeak || rng() > 0.3),
        emotion,
      );
    }
  }

  const rendered = await ctx.startRendering();
  const wavBlob = encodeAudioBufferToWav(rendered);
  const wavUrl = URL.createObjectURL(wavBlob);

  return {
    wavBlob,
    wavUrl,
    scale: params.scale,
    rhythm: params.rhythm,
    instrument: params.instrument,
    mood: params.mood,
    dialect: params.dialect,
    bpm: params.bpm,
    echoAmount: echo,
    emotionDepth: emotion,
    durationSec,
  };
}

export interface MediaEchoOptions {
  echoAmount: number; // 0 to 1
  emotionWarmth: number; // 0 to 1
  playbackRate: number; // 0.7 to 1.3
}

/**
 * Extracts audio from an uploaded audio or video file directly in the browser,
 * applies clean studio EQ warmth + stereo echo + filtered hall reverb, and returns a downloadable WAV.
 */
export async function processMediaFileWithEchoWav(
  file: File,
  options: MediaEchoOptions,
): Promise<{ wavBlob: Blob; wavUrl: string; durationSec: number }> {
  const echo = Math.max(0, Math.min(1, options.echoAmount));
  const warmth = Math.max(0, Math.min(1, options.emotionWarmth));
  const rate = Math.max(0.7, Math.min(1.3, options.playbackRate));

  const rawBytes = await file.arrayBuffer();
  const tempCtx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await tempCtx.decodeAudioData(rawBytes.slice(0));
  } finally {
    void tempCtx.close();
  }

  // Cap processing length at 3 minutes so mobile browsers never run out of memory
  const maxInputSec = Math.min(decoded.duration, 180);
  const tailSec = 1.2 + echo * 2.2;
  const outputDuration = maxInputSec / rate + tailSec;
  const sampleRate = 44100;
  const outLength = Math.max(1, Math.ceil(outputDuration * sampleRate));

  const ctx = new OfflineAudioContext(2, outLength, sampleRate);
  const source = ctx.createBufferSource();
  source.buffer = decoded;
  source.playbackRate.value = rate;

  // Clean mastering EQ
  const hpf = ctx.createBiquadFilter();
  hpf.type = 'highpass';
  hpf.frequency.value = 55;

  const body = ctx.createBiquadFilter();
  body.type = 'peaking';
  body.frequency.value = 240;
  body.Q.value = 1.0;
  body.gain.value = warmth * 3.0;

  const deHarsh = ctx.createBiquadFilter();
  deHarsh.type = 'peaking';
  deHarsh.frequency.value = 3400;
  deHarsh.Q.value = 1.6;
  deHarsh.gain.value = -1.6;

  const air = ctx.createBiquadFilter();
  air.type = 'highshelf';
  air.frequency.value = 6500;
  air.gain.value = 1.8;

  const dryGain = ctx.createGain();
  dryGain.gain.value = 0.88;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 10;
  comp.ratio.value = 2.6;

  source.connect(hpf);
  hpf.connect(body);
  body.connect(deHarsh);
  deHarsh.connect(air);

  air.connect(dryGain);
  dryGain.connect(comp);
  comp.connect(ctx.destination);

  if (echo > 0.02) {
    // Stereo delay echo
    const delayL = ctx.createDelay(1.5);
    const delayR = ctx.createDelay(1.5);
    delayL.delayTime.value = 0.28;
    delayR.delayTime.value = 0.36;

    const fxHpf = ctx.createBiquadFilter();
    fxHpf.type = 'highpass';
    fxHpf.frequency.value = 260;

    const fxLpf = ctx.createBiquadFilter();
    fxLpf.type = 'lowpass';
    fxLpf.frequency.value = 2900;

    const fb = ctx.createGain();
    fb.gain.value = Math.min(0.62, 0.2 + echo * 0.38);

    const merger = ctx.createChannelMerger(2);
    const delayWet = ctx.createGain();
    delayWet.gain.value = echo * 0.4;

    air.connect(fxHpf);
    fxHpf.connect(fxLpf);
    fxLpf.connect(delayL);
    fxLpf.connect(delayR);
    delayL.connect(fb);
    fb.connect(delayR);
    delayL.connect(merger, 0, 0);
    delayR.connect(merger, 0, 1);
    merger.connect(delayWet);
    delayWet.connect(comp);

    // Filtered hall reverb
    const convolver = ctx.createConvolver();
    convolver.buffer = createReverbImpulse(ctx, 1.4 + echo * 2.1, 2.3);
    const revWet = ctx.createGain();
    revWet.gain.value = echo * 0.54;
    fxHpf.connect(convolver);
    convolver.connect(revWet);
    revWet.connect(comp);
  }

  source.start(0, 0, maxInputSec);
  const rendered = await ctx.startRendering();
  const wavBlob = encodeAudioBufferToWav(rendered);
  const wavUrl = URL.createObjectURL(wavBlob);
  return { wavBlob, wavUrl, durationSec: outputDuration };
}

