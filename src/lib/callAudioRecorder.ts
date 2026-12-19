export interface RecordedCallArtifact {
  wavBlob: Blob;
  wavBase64: string;
  durationSec: number;
  waveformPeaks: number[];
  callerPeaks: number[];
  agentPeaks: number[];
}

const TARGET_SAMPLE_RATE = 16000;
const PEAK_BIN_COUNT = 72;

interface TimedChunk {
  speaker: 'caller' | 'agent';
  startSample: number;
  samples: Float32Array;
}

function resampleFloat32(
  input: Float32Array,
  sourceRate: number,
  targetRate: number
): Float32Array {
  if (sourceRate === targetRate || input.length === 0) return input;
  const ratio = sourceRate / targetRate;
  const outputLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = srcIdx - i0;
    output[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return output;
}

function computePeaks(samples: Float32Array, bins: number): number[] {
  if (samples.length === 0) return Array(bins).fill(0.06);
  const blockSize = Math.max(1, Math.floor(samples.length / bins));
  const peaks: number[] = [];
  let maxPeak = 0.001;

  for (let b = 0; b < bins; b++) {
    const start = b * blockSize;
    const end = b === bins - 1 ? samples.length : Math.min(samples.length, start + blockSize);
    let peak = 0;
    for (let i = start; i < end; i++) {
      const abs = Math.abs(samples[i]);
      if (abs > peak) peak = abs;
    }
    if (peak > maxPeak) maxPeak = peak;
    peaks.push(peak);
  }

  return peaks.map((p) => Number(Math.max(0.05, Math.min(1, p / maxPeak)).toFixed(3)));
}

function encodeMonoWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // Audio format: PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeString(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return buffer;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export class CallAudioRecorder {
  private startedAtMs = 0;
  private chunks: TimedChunk[] = [];
  private maxSampleEnd = 0;
  private agentCursorSample = 0;
  private active = false;

  start() {
    this.startedAtMs = performance.now();
    this.chunks = [];
    this.maxSampleEnd = 0;
    this.agentCursorSample = 0;
    this.active = true;
  }

  isActive() {
    return this.active;
  }

  appendCallerPcm(float32: Float32Array, sourceRate: number) {
    if (!this.active || float32.length === 0) return;
    const resampled = resampleFloat32(float32, sourceRate, TARGET_SAMPLE_RATE);
    const copy = new Float32Array(resampled.length);
    copy.set(resampled);

    const elapsedSec = Math.max(0, (performance.now() - this.startedAtMs) / 1000);
    const endSample = Math.round(elapsedSec * TARGET_SAMPLE_RATE);
    const startSample = Math.max(0, endSample - copy.length);
    this.chunks.push({ speaker: 'caller', startSample, samples: copy });
    this.maxSampleEnd = Math.max(this.maxSampleEnd, startSample + copy.length);
  }

  appendAgentPcm(float32: Float32Array, sourceRate: number) {
    if (!this.active || float32.length === 0) return;
    const resampled = resampleFloat32(float32, sourceRate, TARGET_SAMPLE_RATE);
    const copy = new Float32Array(resampled.length);
    copy.set(resampled);

    const elapsedSec = Math.max(0, (performance.now() - this.startedAtMs) / 1000);
    const nowSample = Math.round(elapsedSec * TARGET_SAMPLE_RATE);
    // Keep sequential agent chunks contiguous if arriving faster than playback clock
    const startSample =
      this.agentCursorSample > nowSample && this.agentCursorSample - nowSample < TARGET_SAMPLE_RATE * 6
        ? this.agentCursorSample
        : nowSample;

    this.chunks.push({ speaker: 'agent', startSample, samples: copy });
    this.agentCursorSample = startSample + copy.length;
    this.maxSampleEnd = Math.max(this.maxSampleEnd, this.agentCursorSample);
  }

  finalize(): RecordedCallArtifact | null {
    if (!this.active || this.chunks.length === 0 || this.maxSampleEnd < TARGET_SAMPLE_RATE * 0.4) {
      this.active = false;
      this.chunks = [];
      return null;
    }

    this.active = false;
    const maxSamples = Math.min(this.maxSampleEnd, TARGET_SAMPLE_RATE * 600); // cap at 10 min
    const callerMix = new Float32Array(maxSamples);
    const agentMix = new Float32Array(maxSamples);

    for (const chunk of this.chunks) {
      const target = chunk.speaker === 'caller' ? callerMix : agentMix;
      const limit = Math.min(chunk.samples.length, maxSamples - chunk.startSample);
      if (limit <= 0) continue;
      for (let i = 0; i < limit; i++) {
        target[chunk.startSample + i] += chunk.samples[i];
      }
    }

    const combined = new Float32Array(maxSamples);
    let globalPeak = 0.001;
    for (let i = 0; i < maxSamples; i++) {
      const m = callerMix[i] + agentMix[i];
      combined[i] = m;
      const abs = Math.abs(m);
      if (abs > globalPeak) globalPeak = abs;
    }

    // Gentle normalization so quiet laptop mics stay audible alongside Gemini output
    if (globalPeak > 0.02 && globalPeak < 0.85) {
      const gain = Math.min(2.6, 0.85 / globalPeak);
      for (let i = 0; i < maxSamples; i++) {
        combined[i] = Math.max(-0.98, Math.min(0.98, combined[i] * gain));
      }
    }

    const wavBuffer = encodeMonoWav(combined, TARGET_SAMPLE_RATE);
    const wavBlob = new Blob([wavBuffer], { type: 'audio/wav' });
    const wavBase64 = arrayBufferToBase64(wavBuffer);
    const durationSec = Math.max(1, Math.round(maxSamples / TARGET_SAMPLE_RATE));

    const waveformPeaks = computePeaks(combined, PEAK_BIN_COUNT);
    const callerPeaks = computePeaks(callerMix, PEAK_BIN_COUNT);
    const agentPeaks = computePeaks(agentMix, PEAK_BIN_COUNT);

    this.chunks = [];
    return {
      wavBlob,
      wavBase64,
      durationSec,
      waveformPeaks,
      callerPeaks,
      agentPeaks,
    };
  }
}
