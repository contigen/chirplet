import { crc16CcittFalse, PACKET_LENGTH } from "./packet.js";
import { RS_CODEWORD_LEN, rsDecode, rsEncode } from "./rs.js";
import { ACK_LENGTH, type AcousticAck, unpackAck } from "./ack.js";

export const FSK_PREAMBLE = new Uint8Array([0xaa, 0x55, 0x5d]);
export const FSK_PREAMBLE_RAW = new Uint8Array([0xaa, 0x55, 0x5d]); // 93B legacy raw
export const FSK_PREAMBLE_RS = new Uint8Array([0xaa, 0x55, 0x6d]); // 109B RS(109,93) FEC
export const FSK_PREAMBLE_ACK = new Uint8Array([0xaa, 0x55, 0x0e]); // 14B Acoustic ACK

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
  /** When true, wraps a 93-byte packet in RS(109,93) FEC (preamble 0xAA 0x55 0x6D). */
  fec?: boolean;
}

export interface FskDemodulateResult {
  packet: Uint8Array;
  startSample: number;
  snrDb: number;
  fecProtected: boolean;
  correctedBytes: number;
  errorPositions: number[];
  codeword?: Uint8Array;
}

export interface AckDemodulateResult {
  ack: AcousticAck;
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

function modulateFrame(
  preamble: Uint8Array,
  payload: Uint8Array,
  options: FskOptions = {}
): Float32Array {
  const sampleRate = options.sampleRate ?? FSK_DEFAULT_SAMPLE_RATE;
  const baudRate = options.baudRate ?? FSK_BAUD_RATE;
  const freqZero = options.freqZero ?? FSK_FREQ_ZERO;
  const freqOne = options.freqOne ?? FSK_FREQ_ONE;
  const amplitude = options.amplitude ?? 0.85;
  const leadInBytes = options.leadInBytes ?? 4;

  const frame = new Uint8Array(leadInBytes + preamble.length + payload.length + 1);
  for (let i = 0; i < leadInBytes; i++) {
    frame[i] = 0xaa;
  }
  frame.set(preamble, leadInBytes);
  frame.set(payload, leadInBytes + preamble.length);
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

/**
 * Modulates a 93-byte (raw) or 109-byte (RS-FEC) Chirplet payment packet into a continuous-phase
 * PCM Float32Array FSK waveform. Pass `{ fec: true }` with a 93-byte packet to RS-encode automatically.
 */
export function modulateFsk(packet: Uint8Array, options: FskOptions = {}): Float32Array {
  if (packet.length === RS_CODEWORD_LEN) {
    return modulateFrame(FSK_PREAMBLE_RS, packet, options);
  }
  if (packet.length !== PACKET_LENGTH) {
    throw new Error(
      `FSK payload must be ${PACKET_LENGTH} (raw) or ${RS_CODEWORD_LEN} (RS-FEC) bytes, got ${packet.length}`
    );
  }
  if (options.fec) {
    const codeword = rsEncode(packet);
    return modulateFrame(FSK_PREAMBLE_RS, codeword, options);
  }
  return modulateFrame(FSK_PREAMBLE_RAW, packet, options);
}

/**
 * Modulates a 14-byte Two-Way Acoustic ACK frame (preamble 0xAA 0x55 0x0E, ~1.0s @ 150 bps).
 */
export function modulateAckFsk(ackBytes: Uint8Array, options: FskOptions = {}): Float32Array {
  if (ackBytes.length !== ACK_LENGTH) {
    throw new Error(`ACK payload must be ${ACK_LENGTH} bytes, got ${ackBytes.length}`);
  }
  return modulateFrame(FSK_PREAMBLE_ACK, ackBytes, {
    leadInBytes: 2,
    ...options,
  });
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

const PREAMBLE_BITS_RAW = bytesToBitsMsb(FSK_PREAMBLE_RAW);
const PREAMBLE_BITS_RS = bytesToBitsMsb(FSK_PREAMBLE_RS);
const PREAMBLE_BITS_ACK = bytesToBitsMsb(FSK_PREAMBLE_ACK);

function extractBytesWithPll(
  samples: Float32Array,
  startSample: number,
  preambleBits: Uint8Array,
  payloadByteLen: number,
  spb: number,
  eqRatio: number,
  freqZero: number,
  freqOne: number,
  sampleRate: number
): { bytes: Uint8Array; snrDb: number } | null {
  const winOffset = Math.floor(spb * 0.08);
  const winLen = Math.max(8, Math.floor(spb * 0.84));
  const nudgeDelta = Math.max(1, Math.round(spb * 0.12));

  // Per-tone EQ gain calibration directly from the 24-bit preamble
  let preSum0 = 0;
  let preCnt0 = 0;
  let preSum1 = 0;
  let preCnt1 = 0;
  for (let k = 0; k < preambleBits.length; k++) {
    const pos = Math.round(startSample + k * spb) + winOffset;
    if (pos < 0 || pos + winLen > samples.length) return null;
    if (preambleBits[k] === 0) {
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
  // Wide physical EQ range (-24 dB to +24 dB) to handle extreme +/-18 dB speaker tilt
  const clampedEq = Math.max(0.004, Math.min(256, localEq));

  let cursor = startSample + preambleBits.length * spb;
  const bytes = new Uint8Array(payloadByteLen);
  let signalSum = 0;
  let noiseSum = 0;
  let prevBit = preambleBits[preambleBits.length - 1];

  for (let byteIdx = 0; byteIdx < payloadByteLen; byteIdx++) {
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

      if (
        isOne !== prevBit &&
        pos - nudgeDelta >= 0 &&
        pos + nudgeDelta + winLen <= samples.length
      ) {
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
    bytes[byteIdx] = byteVal;
  }

  const snrDb = 10 * Math.log10(signalSum / noiseSum);
  return { bytes, snrDb: Number.isFinite(snrDb) ? snrDb : 60 };
}

/**
 * Demodulates a PCM Float32Array FSK waveform using Hann-windowed Goertzel detection,
 * automatic speaker EQ calibration, and early-late symbol timing PLL.
 * Auto-detects both 109-byte RS(109,93) FEC frames (0xAA 0x55 0x6D) and 93-byte legacy
 * raw frames (0xAA 0x55 0x5D).
 */
export function demodulateFsk(
  samples: Float32Array,
  options: FskOptions = {}
): FskDemodulateResult | null {
  const sampleRate = options.sampleRate ?? FSK_DEFAULT_SAMPLE_RATE;
  const baudRate = options.baudRate ?? FSK_BAUD_RATE;
  const freqZero = options.freqZero ?? FSK_FREQ_ZERO;
  const freqOne = options.freqOne ?? FSK_FREQ_ONE;

  const baseSpb = sampleRate / baudRate;
  const rawFrameBits = PREAMBLE_BITS_RAW.length + PACKET_LENGTH * 8; // 768
  const rsFrameBits = PREAMBLE_BITS_RS.length + RS_CODEWORD_LEN * 8; // 896
  const minSamplesNeeded = Math.ceil(rawFrameBits * baseSpb * 0.99);

  if (samples.length < minSamplesNeeded) {
    return null;
  }

  const tryDecodeCandidate = (
    startSample: number,
    isRs: boolean,
    spb: number,
    globalEq: number
  ): FskDemodulateResult | null => {
    const preambleBits = isRs ? PREAMBLE_BITS_RS : PREAMBLE_BITS_RAW;
    const payloadLen = isRs ? RS_CODEWORD_LEN : PACKET_LENGTH;
    const extracted = extractBytesWithPll(
      samples,
      startSample,
      preambleBits,
      payloadLen,
      spb,
      globalEq,
      freqZero,
      freqOne,
      sampleRate
    );
    if (!extracted) return null;

    if (isRs) {
      try {
        const healed = rsDecode(extracted.bytes);
        const pkt = healed.data;
        const expectedCrc = (pkt[91] << 8) | pkt[92];
        const actualCrc = crc16CcittFalse(pkt.subarray(0, 91));
        if (expectedCrc !== actualCrc) return null;
        return {
          packet: pkt,
          codeword: extracted.bytes,
          startSample,
          snrDb: extracted.snrDb,
          fecProtected: true,
          correctedBytes: healed.correctedBytes,
          errorPositions: healed.errorPositions,
        };
      } catch {
        return null;
      }
    } else {
      const pkt = extracted.bytes;
      const expectedCrc = (pkt[91] << 8) | pkt[92];
      const actualCrc = crc16CcittFalse(pkt.subarray(0, 91));
      if (expectedCrc !== actualCrc) return null;
      return {
        packet: pkt,
        startSample,
        snrDb: extracted.snrDb,
        fecProtected: false,
        correctedBytes: 0,
        errorPositions: [],
      };
    }
  };

  const winOffset = Math.floor(baseSpb * 0.08);
  const winLen = Math.max(8, Math.floor(baseSpb * 0.84));
  const phases = 8;
  const phaseStep = baseSpb / phases;
  const rateFactors = [1.0, 0.9975, 1.0025, 0.995, 1.005, 0.996, 1.004, 0.999, 1.001];

  for (let p = 0; p < phases; p++) {
    const phaseOffset = Math.round(p * phaseStep);
    const numSymbols = Math.floor((samples.length - phaseOffset - winOffset - winLen) / baseSpb);
    if (numSymbols < rawFrameBits) continue;

    const p0Arr = new Float32Array(numSymbols);
    const p1Arr = new Float32Array(numSymbols);
    let total0 = 0;
    let total1 = 0;

    for (let i = 0; i < numSymbols; i++) {
      const pos = phaseOffset + Math.round(i * baseSpb) + winOffset;
      const e0 = goertzelPower(samples, pos, winLen, freqZero, sampleRate);
      const e1 = goertzelPower(samples, pos, winLen, freqOne, sampleRate);
      p0Arr[i] = e0;
      p1Arr[i] = e1;
      total0 += Math.sqrt(e0);
      total1 += Math.sqrt(e1);
    }

    const globalEq = total1 > 1e-9 ? Math.pow(total0 / total1, 2) : 1;
    const clampedGlobalEq = Math.max(0.004, Math.min(256, globalEq));

    const bitStream = new Uint8Array(numSymbols);
    for (let i = 0; i < numSymbols; i++) {
      bitStream[i] = p1Arr[i] * clampedGlobalEq > p0Arr[i] ? 1 : 0;
    }

    const maxStartSym = numSymbols - rawFrameBits;
    for (let sym = 0; sym <= maxStartSym; sym++) {
      let misRs = 0;
      let misRaw = 0;
      for (let k = 0; k < 24; k++) {
        const bit = bitStream[sym + k];
        if (bit !== PREAMBLE_BITS_RS[k]) misRs++;
        if (bit !== PREAMBLE_BITS_RAW[k]) misRaw++;
        if (misRs > 2 && misRaw > 2) break;
      }

      const candidateStart = phaseOffset + Math.round(sym * baseSpb);

      if (misRs <= 2 && sym + rsFrameBits <= numSymbols + 6) {
        const offsets = [0, -Math.round(baseSpb * 0.12), Math.round(baseSpb * 0.12)];
        for (const rate of rateFactors) {
          for (const off of offsets) {
            const decoded = tryDecodeCandidate(
              candidateStart + off,
              true,
              baseSpb * rate,
              clampedGlobalEq
            );
            if (decoded) return decoded;
          }
        }
      }

      if (misRaw <= 2) {
        const offsets = [0, -Math.round(baseSpb * 0.1), Math.round(baseSpb * 0.1)];
        for (const rate of rateFactors) {
          for (const off of offsets) {
            const decoded = tryDecodeCandidate(
              candidateStart + off,
              false,
              baseSpb * rate,
              clampedGlobalEq
            );
            if (decoded) return decoded;
          }
        }
      }
    }
  }

  return null;
}

/**
 * Demodulates a 14-byte Two-Way Acoustic ACK frame (preamble 0xAA 0x55 0x0E).
 */
export function demodulateAckFsk(
  samples: Float32Array,
  options: FskOptions = {}
): AckDemodulateResult | null {
  const sampleRate = options.sampleRate ?? FSK_DEFAULT_SAMPLE_RATE;
  const baudRate = options.baudRate ?? FSK_BAUD_RATE;
  const freqZero = options.freqZero ?? FSK_FREQ_ZERO;
  const freqOne = options.freqOne ?? FSK_FREQ_ONE;

  const baseSpb = sampleRate / baudRate;
  const ackFrameBits = PREAMBLE_BITS_ACK.length + ACK_LENGTH * 8; // 24 + 112 = 136 bits (~0.91s)
  if (samples.length < Math.ceil(ackFrameBits * baseSpb * 0.98)) {
    return null;
  }

  const winOffset = Math.floor(baseSpb * 0.08);
  const winLen = Math.max(8, Math.floor(baseSpb * 0.84));
  const phases = 8;
  const phaseStep = baseSpb / phases;

  for (let p = 0; p < phases; p++) {
    const phaseOffset = Math.round(p * phaseStep);
    const numSymbols = Math.floor((samples.length - phaseOffset - winOffset - winLen) / baseSpb);
    if (numSymbols < ackFrameBits) continue;

    const p0Arr = new Float32Array(numSymbols);
    const p1Arr = new Float32Array(numSymbols);
    let total0 = 0;
    let total1 = 0;
    for (let i = 0; i < numSymbols; i++) {
      const pos = phaseOffset + Math.round(i * baseSpb) + winOffset;
      const e0 = goertzelPower(samples, pos, winLen, freqZero, sampleRate);
      const e1 = goertzelPower(samples, pos, winLen, freqOne, sampleRate);
      p0Arr[i] = e0;
      p1Arr[i] = e1;
      total0 += Math.sqrt(e0);
      total1 += Math.sqrt(e1);
    }

    const globalEq = total1 > 1e-9 ? Math.pow(total0 / total1, 2) : 1;
    const clampedGlobalEq = Math.max(0.004, Math.min(256, globalEq));

    const bitStream = new Uint8Array(numSymbols);
    for (let i = 0; i < numSymbols; i++) {
      bitStream[i] = p1Arr[i] * clampedGlobalEq > p0Arr[i] ? 1 : 0;
    }

    const maxStartSym = numSymbols - ackFrameBits;
    for (let sym = 0; sym <= maxStartSym; sym++) {
      let mismatches = 0;
      for (let k = 0; k < 24; k++) {
        if (bitStream[sym + k] !== PREAMBLE_BITS_ACK[k]) {
          mismatches++;
          if (mismatches > 1) break;
        }
      }
      if (mismatches <= 1) {
        const candidateStart = phaseOffset + Math.round(sym * baseSpb);
        const extracted = extractBytesWithPll(
          samples,
          candidateStart,
          PREAMBLE_BITS_ACK,
          ACK_LENGTH,
          baseSpb,
          clampedGlobalEq,
          freqZero,
          freqOne,
          sampleRate
        );
        if (!extracted) continue;
        try {
          const ack = unpackAck(extracted.bytes);
          return {
            ack,
            startSample: candidateStart,
            snrDb: extracted.snrDb,
          };
        } catch {
          // keep scanning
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
