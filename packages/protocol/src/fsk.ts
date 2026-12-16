import { crc16CcittFalse, PACKET_LENGTH } from "./packet.js";

export const FSK_PREAMBLE = new Uint8Array([0xaa, 0x55, 0x5d]);
export const FSK_FREQ_ZERO = 1200;
export const FSK_FREQ_ONE = 1800;
export const FSK_BAUD_RATE = 150;
export const FSK_DEFAULT_SAMPLE_RATE = 44100;

export interface FskOptions {
  sampleRate?: number;
  baudRate?: number;
  freqZero?: number;
  freqOne?: number;
  amplitude?: number;
  leadInBytes?: number;
}

export interface FskDemodulateResult {
  packet: Uint8Array;
  startSample: number;
  snrDb: number;
}

function bytesToBitsMsb(bytes: Uint8Array): Uint8Array {
  const bits = new Uint8Array(bytes.length * 8);
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      bits[i * 8 + bit] = (b >>> (7 - bit)) & 1;
    }
  }
  return bits;
}

/**
 * Modulates a 93-byte Chirplet packet into a continuous-phase PCM Float32Array FSK waveform.
 * Frame format: [lead-in 0xAA bytes] + [0xAA, 0x55, 0x5D] + [93-byte packet] + [1 trailing byte].
 * Applies a 10ms fade-in/fade-out ramp to prevent speaker pop transients.
 */
export function modulateFsk(packet: Uint8Array, options: FskOptions = {}): Float32Array {
  if (packet.length !== PACKET_LENGTH) {
    throw new Error(`FSK payload must be ${PACKET_LENGTH} bytes, got ${packet.length}`);
  }

  const sampleRate = options.sampleRate ?? FSK_DEFAULT_SAMPLE_RATE;
  const baudRate = options.baudRate ?? FSK_BAUD_RATE;
  const freqZero = options.freqZero ?? FSK_FREQ_ZERO;
  const freqOne = options.freqOne ?? FSK_FREQ_ONE;
  const amplitude = options.amplitude ?? 0.85;
  const leadInBytes = options.leadInBytes ?? 4; // ~213ms alternating tone lets speaker/mic AGC settle

  const frame = new Uint8Array(leadInBytes + FSK_PREAMBLE.length + packet.length + 1);
  for (let i = 0; i < leadInBytes; i++) {
    frame[i] = 0xaa;
  }
  frame.set(FSK_PREAMBLE, leadInBytes);
  frame.set(packet, leadInBytes + FSK_PREAMBLE.length);
  frame[frame.length - 1] = 0x55;

  const bits = bytesToBitsMsb(frame);
  const samplesPerBit = sampleRate / baudRate;
  const totalSamples = Math.ceil(bits.length * samplesPerBit);
  const pcm = new Float32Array(totalSamples);

  let phase = 0;
  for (let bitIdx = 0; bitIdx < bits.length; bitIdx++) {
    const start = Math.round(bitIdx * samplesPerBit);
    const end = Math.min(totalSamples, Math.round((bitIdx + 1) * samplesPerBit));
    const freq = bits[bitIdx] === 1 ? freqOne : freqZero;
    const phaseStep = (2 * Math.PI * freq) / sampleRate;

    for (let s = start; s < end; s++) {
      pcm[s] = amplitude * Math.sin(phase);
      phase += phaseStep;
      if (phase > 2 * Math.PI) {
        phase -= 2 * Math.PI;
      }
    }
  }

  // Soft 10ms fade-in / fade-out to avoid speaker click transients
  const rampSamples = Math.min(Math.floor(sampleRate * 0.01), Math.floor(totalSamples / 10));
  for (let i = 0; i < rampSamples; i++) {
    const gain = i / rampSamples;
    pcm[i] *= gain;
    pcm[totalSamples - 1 - i] *= gain;
  }

  return pcm;
}

// Cache Hann windows by length so Goertzel avoids per-call trig allocations
const hannCache = new Map<number, Float32Array>();
function getHannWindow(length: number): Float32Array {
  let win = hannCache.get(length);
  if (!win) {
    win = new Float32Array(length);
    const denom = Math.max(1, length - 1);
    for (let i = 0; i < length; i++) {
      win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
    }
    hannCache.set(length, win);
  }
  return win;
}

/**
 * Hann-windowed Goertzel single-frequency power estimator over a PCM slice.
 * Windowing drops spectral sidelobes from -13 dB to -31 dB, greatly reducing
 * 1200 Hz <-> 1800 Hz bleed under room reverberation and speaker distortion.
 */
export function goertzelPower(
  samples: Float32Array,
  start: number,
  length: number,
  targetFreq: number,
  sampleRate: number
): number {
  const actualLen = Math.min(length, samples.length - start);
  if (actualLen <= 0) return 0;

  const win = getHannWindow(actualLen);
  const omega = (2 * Math.PI * targetFreq) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let q1 = 0;
  let q2 = 0;
  for (let i = 0; i < actualLen; i++) {
    const q0 = coeff * q1 - q2 + samples[start + i] * win[i];
    q2 = q1;
    q1 = q0;
  }
  return Math.max(0, q1 * q1 + q2 * q2 - coeff * q1 * q2);
}

const PREAMBLE_BITS = bytesToBitsMsb(FSK_PREAMBLE); // 24 bits: 0xAA, 0x55, 0x5D

/**
 * Real-world acoustic FSK demodulator with:
 * - Hann-windowed Goertzel dual-tone detection
 * - Automatic per-tone EQ gain calibration (cancels phone/laptop speaker tilt)
 * - Early-late symbol timing PLL + clock-drift tolerance (+/- 0.2%)
 * - Strict CRC-16/CCITT-FALSE verification gate
 */
export function demodulateFsk(
  samples: Float32Array,
  options: FskOptions = {}
): FskDemodulateResult | null {
  const sampleRate = options.sampleRate ?? FSK_DEFAULT_SAMPLE_RATE;
  const baudRate = options.baudRate ?? FSK_BAUD_RATE;
  const freqZero = options.freqZero ?? FSK_FREQ_ZERO;
  const freqOne = options.freqOne ?? FSK_FREQ_ONE;

  const baseSamplesPerBit = sampleRate / baudRate;
  const totalFrameBits = PREAMBLE_BITS.length + PACKET_LENGTH * 8; // 24 + 744 = 768 bits
  const minSamplesNeeded = Math.ceil(totalFrameBits * baseSamplesPerBit * 0.995);

  if (samples.length < minSamplesNeeded) {
    return null;
  }

  // Decode a 93-byte payload starting at `startSample` with optional EQ ratio & clock-rate factor,
  // plus closed-loop transition timing tracking (early-late PLL) for crystal drift resilience.
  const tryDecodeAt = (
    startSample: number,
    spb: number,
    eqRatio: number
  ): FskDemodulateResult | null => {
    const winOffset = Math.floor(spb * 0.08);
    const winLen = Math.max(8, Math.floor(spb * 0.84));
    const nudgeDelta = Math.max(1, Math.round(spb * 0.12));

    // Re-estimate per-tone EQ gain directly from the 24-bit preamble (12 zeros, 12 ones)
    let preSum0 = 0;
    let preCnt0 = 0;
    let preSum1 = 0;
    let preCnt1 = 0;
    for (let k = 0; k < PREAMBLE_BITS.length; k++) {
      const pos = Math.round(startSample + k * spb) + winOffset;
      if (pos < 0 || pos + winLen > samples.length) return null;
      if (PREAMBLE_BITS[k] === 0) {
        preSum0 += Math.sqrt(goertzelPower(samples, pos, winLen, freqZero, sampleRate));
        preCnt0++;
      } else {
        preSum1 += Math.sqrt(goertzelPower(samples, pos, winLen, freqOne, sampleRate));
        preCnt1++;
      }
    }
    const localEq =
      preCnt0 > 0 && preCnt1 > 0 && preSum1 > 1e-9
        ? Math.pow(preSum0 / preCnt0 / (preSum1 / preCnt1), 2)
        : eqRatio;
    // Clamp EQ gain to a safe physical range (-18 dB to +18 dB)
    const clampedEq = Math.max(0.015, Math.min(64, localEq));

    let cursor = startSample + PREAMBLE_BITS.length * spb;
    const packet = new Uint8Array(PACKET_LENGTH);
    let signalSum = 0;
    let noiseSum = 0;
    let prevBit = PREAMBLE_BITS[PREAMBLE_BITS.length - 1];

    for (let byteIdx = 0; byteIdx < PACKET_LENGTH; byteIdx++) {
      let byteVal = 0;
      for (let bit = 0; bit < 8; bit++) {
        const pos = Math.round(cursor) + winOffset;
        if (pos < 0 || pos + winLen > samples.length) {
          return null;
        }
        const p0 = goertzelPower(samples, pos, winLen, freqZero, sampleRate);
        const p1 = goertzelPower(samples, pos, winLen, freqOne, sampleRate) * clampedEq;
        const isOne = p1 > p0 ? 1 : 0;
        byteVal = (byteVal << 1) | isOne;
        signalSum += Math.max(p0, p1);
        noiseSum += Math.min(p0, p1) + 1e-12;

        // Early-late timing nudge on bit transitions to lock onto drifted device clocks
        if (isOne !== prevBit && pos - nudgeDelta >= 0 && pos + nudgeDelta + winLen <= samples.length) {
          const targetFreq = isOne === 1 ? freqOne : freqZero;
          const early = goertzelPower(samples, pos - nudgeDelta, winLen, targetFreq, sampleRate);
          const late = goertzelPower(samples, pos + nudgeDelta, winLen, targetFreq, sampleRate);
          if (late > early * 1.08) {
            cursor += spb * 0.04;
          } else if (early > late * 1.08) {
            cursor -= spb * 0.04;
          }
        }
        prevBit = isOne;
        cursor += spb;
      }
      packet[byteIdx] = byteVal;
    }

    const expectedCrc = (packet[91] << 8) | packet[92];
    const actualCrc = crc16CcittFalse(packet.subarray(0, 91));
    if (expectedCrc !== actualCrc) {
      return null;
    }

    const snrDb = 10 * Math.log10(signalSum / noiseSum);
    return {
      packet,
      startSample,
      snrDb: Number.isFinite(snrDb) ? snrDb : 60,
    };
  };

  // Coarse + fine phase scan with automatic global per-tone power equalization
  const winOffset = Math.floor(baseSamplesPerBit * 0.08);
  const winLen = Math.max(8, Math.floor(baseSamplesPerBit * 0.84));
  const phases = 8;
  const phaseStep = baseSamplesPerBit / phases;

  for (let p = 0; p < phases; p++) {
    const phaseOffset = Math.round(p * phaseStep);
    const numSymbols = Math.floor(
      (samples.length - phaseOffset - winOffset - winLen) / baseSamplesPerBit
    );
    if (numSymbols < totalFrameBits) {
      continue;
    }

    // Measure raw p0 & p1 arrays once per phase and compute global tone EQ ratio
    const p0Arr = new Float32Array(numSymbols);
    const p1Arr = new Float32Array(numSymbols);
    let total0 = 0;
    let total1 = 0;

    for (let i = 0; i < numSymbols; i++) {
      const pos = phaseOffset + Math.round(i * baseSamplesPerBit) + winOffset;
      const e0 = goertzelPower(samples, pos, winLen, freqZero, sampleRate);
      const e1 = goertzelPower(samples, pos, winLen, freqOne, sampleRate);
      p0Arr[i] = e0;
      p1Arr[i] = e1;
      total0 += Math.sqrt(e0);
      total1 += Math.sqrt(e1);
    }

    const globalEq = total1 > 1e-9 ? Math.pow(total0 / total1, 2) : 1;
    const clampedGlobalEq = Math.max(0.015, Math.min(64, globalEq));

    const bitStream = new Uint8Array(numSymbols);
    for (let i = 0; i < numSymbols; i++) {
      bitStream[i] = p1Arr[i] * clampedGlobalEq > p0Arr[i] ? 1 : 0;
    }

    // Search for the 24-bit preamble 0xAA 0x55 0x5D (allow up to 2 bit errors on noisy preamble)
    const maxStartSym = numSymbols - totalFrameBits;
    for (let sym = 0; sym <= maxStartSym; sym++) {
      let mismatches = 0;
      for (let k = 0; k < PREAMBLE_BITS.length; k++) {
        if (bitStream[sym + k] !== PREAMBLE_BITS[k]) {
          mismatches++;
          if (mismatches > 2) break;
        }
      }
      if (mismatches <= 2) {
        const candidateStart = phaseOffset + Math.round(sym * baseSamplesPerBit);
        // Try nominal clock rate first, then small fine offsets & +/-0.15% drift if needed
        const offsets = [0, -Math.round(baseSamplesPerBit * 0.1), Math.round(baseSamplesPerBit * 0.1)];
        const rateFactors = [1.0, 0.999, 1.001, 0.9985, 1.0015];
        for (const rate of rateFactors) {
          for (const off of offsets) {
            const decoded = tryDecodeAt(
              candidateStart + off,
              baseSamplesPerBit * rate,
              clampedGlobalEq
            );
            if (decoded) {
              return decoded;
            }
          }
        }
      }
    }
  }

  return null;
}

/**
 * Encodes a mono Float32Array PCM signal into a standard 16-bit PCM RIFF/WAVE (.wav) file.
 */
export function encodeWavPcm16(
  pcm: Float32Array,
  sampleRate = FSK_DEFAULT_SAMPLE_RATE
): Uint8Array {
  const numSamples = pcm.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(
      offset,
      clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767),
      true
    );
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/**
 * Decodes a RIFF/WAVE (.wav) file (16-bit PCM or 32-bit IEEE float, mono or multi-channel downmixed)
 * into a normalized mono Float32Array PCM buffer.
 */
export function decodeWavPcm16(wavBytes: Uint8Array): { pcm: Float32Array; sampleRate: number } {
  if (wavBytes.length < 44) {
    throw new Error("WAV file too small");
  }
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const readTag = (off: number) =>
    String.fromCharCode(
      view.getUint8(off),
      view.getUint8(off + 1),
      view.getUint8(off + 2),
      view.getUint8(off + 3)
    );

  if (readTag(0) !== "RIFF" || readTag(8) !== "WAVE") {
    throw new Error("Invalid WAV header (expected RIFF/WAVE)");
  }

  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = FSK_DEFAULT_SAMPLE_RATE;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= wavBytes.length) {
    const chunkId = readTag(offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;

    if (chunkId === "fmt ") {
      audioFormat = view.getUint16(chunkStart, true);
      numChannels = view.getUint16(chunkStart + 2, true);
      sampleRate = view.getUint32(chunkStart + 4, true);
      bitsPerSample = view.getUint16(chunkStart + 14, true);
    } else if (chunkId === "data") {
      dataOffset = chunkStart;
      dataSize = Math.min(chunkSize, wavBytes.length - chunkStart);
      break;
    }

    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataSize <= 0) {
    throw new Error("WAV file missing data chunk");
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameSize = bytesPerSample * numChannels;
  const numFrames = Math.floor(dataSize / frameSize);
  const pcm = new Float32Array(numFrames);

  for (let i = 0; i < numFrames; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const samplePos = dataOffset + i * frameSize + ch * bytesPerSample;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sum += view.getFloat32(samplePos, true);
      } else if (audioFormat === 1 && bitsPerSample === 16) {
        sum += view.getInt16(samplePos, true) / 32768;
      } else {
        throw new Error(`Unsupported WAV format=${audioFormat}, bits=${bitsPerSample}`);
      }
    }
    pcm[i] = sum / numChannels;
  }

  return { pcm, sampleRate };
}
