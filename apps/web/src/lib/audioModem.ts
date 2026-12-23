"use client";

import {
  FSK_BAUD_RATE,
  FSK_DEFAULT_SAMPLE_RATE,
  FSK_FREQ_ONE,
  FSK_FREQ_ZERO,
  bytesToHex,
  decodeWavPcm16,
  demodulateAckFsk,
  demodulateFsk,
  encodeWavPcm16,
  goertzelPower,
  modulateAckFsk,
  modulateFsk,
  type AckDemodulateResult,
  type FskDemodulateResult,
} from "@chirplet/protocol";

export interface ChirpPlaybackHandle {
  pcm: Float32Array;
  sampleRate: number;
  durationSec: number;
  stop: () => void;
}

export interface MicTelemetry {
  rms: number;
  power1200: number;
  power1800: number;
  dominantTone: "0" | "1" | "idle";
  waveform: Float32Array;
}

/**
 * Generates and downloads a portable 16-bit mono .wav file containing the FSK chirp.
 * Defaults to RS(109,93) FEC when `fec` is true (or packet is already 109 bytes).
 */
export function downloadPacketWav(
  packet: Uint8Array,
  filename: string,
  options: { fec?: boolean } = { fec: true }
): void {
  const pcm = modulateFsk(packet, {
    sampleRate: FSK_DEFAULT_SAMPLE_RATE,
    baudRate: FSK_BAUD_RATE,
    freqZero: FSK_FREQ_ZERO,
    freqOne: FSK_FREQ_ONE,
    amplitude: 0.85,
    fec: options.fec,
  });
  const wavBytes = encodeWavPcm16(pcm, FSK_DEFAULT_SAMPLE_RATE);
  const blob = new Blob([new Uint8Array(wavBytes)], { type: "audio/wav" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Decodes an uploaded .wav file and runs the Goertzel FSK demodulator (auto-detecting 93B raw vs 109B RS-FEC).
 */
export async function demodulateWavFile(file: File): Promise<FskDemodulateResult> {
  const buf = await file.arrayBuffer();
  const { pcm, sampleRate } = decodeWavPcm16(new Uint8Array(buf));
  const result = demodulateFsk(pcm, {
    sampleRate,
    baudRate: FSK_BAUD_RATE,
    freqZero: FSK_FREQ_ZERO,
    freqOne: FSK_FREQ_ONE,
  });
  if (!result) {
    throw new Error(
      "No valid Chirplet FSK frame found in this WAV file (preamble 0xAA555D/0xAA556D or CRC-16 failed)."
    );
  }
  return result;
}

/**
 * Plays a 93-byte (raw) or 109-byte (RS-FEC) Chirplet packet over the device speakers.
 */
export function playFskChirp(
  packet: Uint8Array,
  onVisualizerFrame?: (freqBins: Uint8Array, progress: number) => void,
  onEnded?: () => void,
  options: { fec?: boolean } = { fec: true }
): ChirpPlaybackHandle {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  if (ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }
  const sampleRate = ctx.sampleRate;

  const pcm = modulateFsk(packet, {
    sampleRate,
    baudRate: FSK_BAUD_RATE,
    freqZero: FSK_FREQ_ZERO,
    freqOne: FSK_FREQ_ONE,
    amplitude: 0.82,
    fec: options.fec,
  });

  const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
  buffer.copyToChannel(new Float32Array(pcm), 0);

  const source = ctx.createBufferSource();
  source.buffer = buffer;

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  const freqData = new Uint8Array(analyser.frequencyBinCount);

  source.connect(analyser);
  analyser.connect(ctx.destination);

  const durationSec = pcm.length / sampleRate;
  const startedAt = ctx.currentTime;
  let rafId = 0;
  let stopped = false;

  const tick = () => {
    if (stopped) return;
    analyser.getByteFrequencyData(freqData);
    const progress = Math.min(1, Math.max(0, (ctx.currentTime - startedAt) / durationSec));
    onVisualizerFrame?.(freqData, progress);
    rafId = requestAnimationFrame(tick);
  };

  source.onended = () => {
    stopped = true;
    cancelAnimationFrame(rafId);
    ctx.close().catch(() => {});
    onEnded?.();
  };

  source.start();
  tick();

  return {
    pcm,
    sampleRate,
    durationSec,
    stop: () => {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(rafId);
      try {
        source.stop();
      } catch {
        // already stopped
      }
      ctx.close().catch(() => {});
      onEnded?.();
    },
  };
}

/**
 * Plays a compact 14-byte Two-Way Acoustic ACK chirp (~1.0s @ 150 bps) after settlement.
 */
export function playAckChirp(
  ackBytes: Uint8Array,
  onEnded?: () => void
): ChirpPlaybackHandle {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  if (ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }
  const sampleRate = ctx.sampleRate;

  const pcm = modulateAckFsk(ackBytes, {
    sampleRate,
    baudRate: FSK_BAUD_RATE,
    freqZero: FSK_FREQ_ZERO,
    freqOne: FSK_FREQ_ONE,
    amplitude: 0.82,
  });

  const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
  buffer.copyToChannel(new Float32Array(pcm), 0);

  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);

  const durationSec = pcm.length / sampleRate;
  let stopped = false;

  source.onended = () => {
    if (stopped) return;
    stopped = true;
    ctx.close().catch(() => {});
    onEnded?.();
  };

  source.start();

  return {
    pcm,
    sampleRate,
    durationSec,
    stop: () => {
      if (stopped) return;
      stopped = true;
      try {
        source.stop();
      } catch {
        // ignore
      }
      ctx.close().catch(() => {});
      onEnded?.();
    },
  };
}

export interface MicListenerHandle {
  stop: () => void;
}

/**
 * Real-world over-the-air microphone FSK listener for payment packets (auto-detects 93B raw & 109B RS-FEC).
 */
export async function startMicFskListener(
  onPacketDecoded: (result: FskDemodulateResult) => void,
  onTelemetry?: (t: MicTelemetry) => void,
  onError?: (err: string) => void
): Promise<MicListenerHandle> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  });

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  if (ctx.state === "suspended") {
    await ctx.resume();
  }
  const sampleRate = ctx.sampleRate;
  const source = ctx.createMediaStreamSource(stream);

  const highpass = ctx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = 850;
  highpass.Q.value = 0.7;

  const lowpass = ctx.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.frequency.value = 2300;
  lowpass.Q.value = 0.7;

  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const muteGain = ctx.createGain();
  muteGain.gain.value = 0;

  // Fixed-size 11-second circular ring buffer (fits full 109B RS-FEC chirp + slack)
  const ringCapacity = Math.ceil(sampleRate * 11);
  const ringBuf = new Float32Array(ringCapacity);
  let writePos = 0;
  let totalWritten = 0;
  let recentPeakToneEnergy = 0;
  let lastDecodedHex = "";
  let lastDecodedAt = 0;
  let active = true;

  processor.onaudioprocess = (ev) => {
    if (!active) return;
    const chunk = ev.inputBuffer.getChannelData(0);

    let sumSq = 0;
    for (let i = 0; i < chunk.length; i++) {
      const sample = chunk[i];
      sumSq += sample * sample;
      ringBuf[writePos] = sample;
      writePos++;
      if (writePos >= ringCapacity) writePos = 0;
    }
    totalWritten = Math.min(ringCapacity, totalWritten + chunk.length);

    const rms = Math.sqrt(sumSq / chunk.length);
    const winLen = Math.min(512, chunk.length);
    const p0 = goertzelPower(chunk, 0, winLen, FSK_FREQ_ZERO, sampleRate);
    const p1 = goertzelPower(chunk, 0, winLen, FSK_FREQ_ONE, sampleRate);
    const tonePeak = Math.max(p0, p1);
    recentPeakToneEnergy = Math.max(recentPeakToneEnergy * 0.92, tonePeak);

    const dominantTone =
      rms < 0.005 ? "idle" : p1 > p0 * 1.15 ? "1" : p0 > p1 * 1.15 ? "0" : "idle";

    onTelemetry?.({
      rms,
      power1200: p0,
      power1800: p1,
      dominantTone,
      waveform: chunk.slice(0, 128),
    });
  };

  source.connect(highpass);
  highpass.connect(lowpass);
  lowpass.connect(processor);
  processor.connect(muteGain);
  muteGain.connect(ctx.destination);

  const linearizeRing = (): Float32Array => {
    const out = new Float32Array(totalWritten);
    if (totalWritten < ringCapacity) {
      out.set(ringBuf.subarray(0, totalWritten), 0);
    } else {
      const tailLen = ringCapacity - writePos;
      out.set(ringBuf.subarray(writePos), 0);
      out.set(ringBuf.subarray(0, writePos), tailLen);
    }
    return out;
  };

  const interval = window.setInterval(() => {
    if (!active || totalWritten < sampleRate * 5.2 || recentPeakToneEnergy < 0.01) return;
    try {
      const linear = linearizeRing();
      const decoded = demodulateFsk(linear, {
        sampleRate,
        baudRate: FSK_BAUD_RATE,
        freqZero: FSK_FREQ_ZERO,
        freqOne: FSK_FREQ_ONE,
      });
      if (decoded) {
        const hex = bytesToHex(decoded.packet);
        const now = Date.now();
        totalWritten = 0;
        writePos = 0;
        recentPeakToneEnergy = 0;
        if (hex === lastDecodedHex && now - lastDecodedAt < 8000) {
          return;
        }
        lastDecodedHex = hex;
        lastDecodedAt = now;
        onPacketDecoded(decoded);
      }
    } catch (e) {
      onError?.(e instanceof Error ? e.message : String(e));
    }
  }, 900);

  return {
    stop: () => {
      active = false;
      window.clearInterval(interval);
      muteGain.disconnect();
      processor.disconnect();
      lowpass.disconnect();
      highpass.disconnect();
      source.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => {});
    },
  };
}

/**
 * Listens via the phone microphone for a 14-byte Two-Way Acoustic ACK (0xAA 0x55 0x0E)
 * for up to `timeoutMs` (default 12 seconds), auto-closing once matched or timed out.
 */
export async function startAckMicListener(
  onAckDecoded: (result: AckDemodulateResult) => void,
  options: { timeoutMs?: number; onTimeout?: () => void } = {}
): Promise<MicListenerHandle> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  });

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  if (ctx.state === "suspended") {
    await ctx.resume();
  }
  const sampleRate = ctx.sampleRate;
  const source = ctx.createMediaStreamSource(stream);

  const highpass = ctx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = 850;

  const lowpass = ctx.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.frequency.value = 2300;

  const processor = ctx.createScriptProcessor(2048, 1, 1);
  const muteGain = ctx.createGain();
  muteGain.gain.value = 0;

  const ringCapacity = Math.ceil(sampleRate * 4);
  const ringBuf = new Float32Array(ringCapacity);
  let writePos = 0;
  let totalWritten = 0;
  let active = true;

  processor.onaudioprocess = (ev) => {
    if (!active) return;
    const chunk = ev.inputBuffer.getChannelData(0);
    for (let i = 0; i < chunk.length; i++) {
      ringBuf[writePos] = chunk[i];
      writePos++;
      if (writePos >= ringCapacity) writePos = 0;
    }
    totalWritten = Math.min(ringCapacity, totalWritten + chunk.length);
  };

  source.connect(highpass);
  highpass.connect(lowpass);
  lowpass.connect(processor);
  processor.connect(muteGain);
  muteGain.connect(ctx.destination);

  const cleanup = () => {
    if (!active) return;
    active = false;
    window.clearInterval(interval);
    window.clearTimeout(timer);
    muteGain.disconnect();
    processor.disconnect();
    lowpass.disconnect();
    highpass.disconnect();
    source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
  };

  const interval = window.setInterval(() => {
    if (!active || totalWritten < sampleRate * 0.95) return;
    const linear = new Float32Array(totalWritten);
    if (totalWritten < ringCapacity) {
      linear.set(ringBuf.subarray(0, totalWritten), 0);
    } else {
      const tailLen = ringCapacity - writePos;
      linear.set(ringBuf.subarray(writePos), 0);
      linear.set(ringBuf.subarray(0, writePos), tailLen);
    }
    const decoded = demodulateAckFsk(linear, {
      sampleRate,
      baudRate: FSK_BAUD_RATE,
      freqZero: FSK_FREQ_ZERO,
      freqOne: FSK_FREQ_ONE,
    });
    if (decoded) {
      cleanup();
      onAckDecoded(decoded);
    }
  }, 450);

  const timer = window.setTimeout(() => {
    if (!active) return;
    cleanup();
    options.onTimeout?.();
  }, timeoutMs);

  return { stop: cleanup };
}
